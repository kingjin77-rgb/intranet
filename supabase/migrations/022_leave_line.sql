-- 022: 휴가·월차 결재선 (팀 담당 → 최종)
--   신청하면 정해진 결재선으로 자동으로 간다. 승인자를 고르지 않는다.
--   · 팀 담당(1차): 팀마다 한 명. 처음 값은 등기팀 = 한현희
--   · 최종: 모든 신청의 마지막 결재자. 처음 값은 박형근
--   · 이름으로 정해 두면, 그 이름의 직원이 가입하는 순간부터 적용된다(가입 전에는 예전처럼 승인자를 직접 고른다)
--   · 여러 번 실행해도 안전하다

-- 1) 종류를 휴가신청서 양식에 맞춘다 (월차·경조사·공가·여름휴가·예비군 추가)
alter table public.leave_requests drop constraint if exists leave_requests_kind_check;
alter table public.leave_requests add constraint leave_requests_kind_check
  check (kind in ('연차', '월차', '오전반차', '오후반차', '병가', '경조', '경조사', '공가', '여름휴가', '예비군', '외근', '출장', '기타'));

-- 2) 2단계 결재 기록: approver_id = 지금 차례인 사람
alter table public.leave_requests add column if not exists first_approver_id uuid references public.profiles (id);
alter table public.leave_requests add column if not exists first_decided_at  timestamptz;
alter table public.leave_requests add column if not exists final_approver_id uuid references public.profiles (id);

drop policy if exists leave_read on public.leave_requests;
create policy leave_read on public.leave_requests for select to authenticated
  using (public.is_member() and (status = 'approved' or user_id = auth.uid() or approver_id = auth.uid()
         or first_approver_id = auth.uid() or final_approver_id = auth.uid() or public.is_admin()));

-- 3) 결재선 설정: scope = 'final'(최종) 또는 팀 코드
create table if not exists public.leave_approvers (
  scope      text primary key,
  name       text,
  user_id    uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now()
);
alter table public.leave_approvers enable row level security;
drop policy if exists leave_approvers_read on public.leave_approvers;
create policy leave_approvers_read on public.leave_approvers for select to authenticated using (public.is_member());
revoke all on public.leave_approvers from anon, authenticated;
grant select on public.leave_approvers to authenticated;

insert into public.leave_approvers (scope, name) values ('final', '박형근'), ('registry', '한현희')
on conflict (scope) do nothing;

-- 설정된 결재자를 찾는다: 지정한 직원이 있으면 그 사람, 없으면 같은 이름의 재직 직원이 딱 한 명일 때 그 사람
create or replace function public.leave_approver(p_scope text)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select p.id from public.leave_approvers a join public.profiles p on p.id = a.user_id and p.active where a.scope = p_scope),
    (select (array_agg(p.id))[1] from public.leave_approvers a join public.profiles p on p.name = a.name and p.active
      where a.scope = p_scope and a.user_id is null having count(*) = 1));
$$;

-- 내 결재선: 화면에 보여 줄 용도. fixed = 정해진 결재선으로 갈 수 있는지
create or replace function public.leave_line()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare me uuid := auth.uid(); t text; fin uuid; fst uuid;
begin
  if not public.is_member() then raise exception '권한이 없습니다'; end if;
  select team_id into t from public.profiles where id = me;
  fin := public.leave_approver('final');
  fst := case when t is null then null else public.leave_approver(t) end;
  if fst = me or fst = fin then fst := null; end if;
  return jsonb_build_object(
    'fixed', fin is not null and fin <> me,
    'first', fst, 'final', fin,
    'first_name', (select name from public.leave_approvers where scope = t),
    'final_name', (select name from public.leave_approvers where scope = 'final'));
end;
$$;

-- 4) 신청: 결재선이 정해져 있으면 그대로, 아니면 예전처럼 고른 승인자에게
create or replace function public.request_leave(p_kind text, p_start date, p_end date, p_reason text, p_approver uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid; who text; line jsonb; fin uuid; fst uuid; ap uuid;
begin
  if not public.is_member() then raise exception '권한이 없습니다'; end if;
  line := public.leave_line();
  if (line->>'fixed')::boolean then
    fin := (line->>'final')::uuid; fst := (line->>'first')::uuid; ap := coalesce(fst, fin);
  else
    ap := p_approver;
    if ap is null then raise exception '승인자를 골라 주세요'; end if;
    if ap = auth.uid() then raise exception '승인자는 다른 사람으로 지정해 주세요'; end if;
    if not exists (select 1 from public.profiles where id = ap and active) then raise exception '승인자를 찾을 수 없습니다'; end if;
  end if;
  insert into public.leave_requests (user_id, kind, start_date, end_date, reason, approver_id, final_approver_id)
  values (auth.uid(), p_kind, p_start, coalesce(p_end, p_start), nullif(trim(p_reason), ''), ap, fin)
  returning id into v;
  select name into who from public.profiles where id = auth.uid();
  perform public.notify_users(array[ap], '🌴 ' || coalesce(who, '') || '님 ' || p_kind || ' 신청',
    to_char(p_start, 'MM/DD') || case when coalesce(p_end, p_start) <> p_start then ' ~ ' || to_char(p_end, 'MM/DD') else '' end
      || coalesce(' · ' || left(p_reason, 40), ''), 'office.html#leave');
  return v;
end;
$$;

-- 5) 결재: 1차가 승인하면 최종 결재자에게 넘어가고, 최종이 승인해야 승인된다. 어느 단계든 반려하면 반려
create or replace function public.decide_leave(p_id uuid, p_decision text, p_comment text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.leave_requests; who text; me_name text;
begin
  select * into r from public.leave_requests where id = p_id for update;
  if not found then raise exception '신청을 찾을 수 없습니다'; end if;
  if p_decision = 'cancelled' then
    if r.user_id <> auth.uid() then raise exception '본인 신청만 취소할 수 있습니다'; end if;
  else
    if p_decision not in ('approved', 'rejected') then raise exception '잘못된 요청입니다'; end if;
    if r.approver_id <> auth.uid() and not public.is_admin() then raise exception '승인자나 관리자만 처리할 수 있습니다'; end if;
    if r.user_id = auth.uid() then raise exception '본인 신청은 직접 결재할 수 없습니다'; end if;
    if r.status <> 'pending' then raise exception '이미 처리된 신청입니다'; end if;
  end if;
  -- 1차 승인 → 최종 결재자 차례로 넘긴다
  if p_decision = 'approved' and r.final_approver_id is not null and r.approver_id <> r.final_approver_id and r.first_decided_at is null then
    update public.leave_requests set first_approver_id = auth.uid(), first_decided_at = now(), approver_id = r.final_approver_id where id = p_id;
    select name into who from public.profiles where id = r.user_id;
    select name into me_name from public.profiles where id = auth.uid();
    perform public.notify_users(array[r.final_approver_id], '🌴 ' || coalesce(who, '') || '님 ' || r.kind || ' 신청 (최종 결재)',
      to_char(r.start_date, 'MM/DD') || case when r.end_date <> r.start_date then ' ~ ' || to_char(r.end_date, 'MM/DD') else '' end
        || ' · ' || coalesce(me_name, '') || ' 1차 승인', 'office.html#leave');
    perform public.notify_users(array[r.user_id], '🌴 ' || r.kind || ' 신청이 1차 승인되었습니다', '최종 결재를 기다리는 중입니다', 'office.html#leave');
    return;
  end if;
  update public.leave_requests set status = p_decision, decided_at = now(), comment = nullif(trim(p_comment), '') where id = p_id;
  if p_decision <> 'cancelled' then
    perform public.notify_users(array[r.user_id],
      case when p_decision = 'approved' then '✅ ' else '↩️ ' end || r.kind || ' 신청이 ' || case when p_decision = 'approved' then '승인' else '반려' end || '되었습니다',
      to_char(r.start_date, 'MM/DD') || coalesce(' · ' || left(p_comment, 40), ''), 'office.html#leave');
  end if;
end;
$$;

-- 6) 관리자: 결재자 바꾸기 (p_user 를 비우면 그 자리를 없앤다)
create or replace function public.admin_set_leave_approver(p_scope text, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare n text;
begin
  if not public.is_admin() then raise exception '관리자만 바꿀 수 있습니다'; end if;
  if p_scope <> 'final' and not exists (select 1 from public.teams where id = p_scope) then raise exception '팀을 찾을 수 없습니다'; end if;
  if p_user is null then delete from public.leave_approvers where scope = p_scope; return; end if;
  select name into n from public.profiles where id = p_user and active;
  if not found then raise exception '직원을 찾을 수 없습니다'; end if;
  insert into public.leave_approvers (scope, name, user_id) values (p_scope, n, p_user)
  on conflict (scope) do update set name = excluded.name, user_id = excluded.user_id, updated_at = now();
end;
$$;

-- 7) 연차 부여일수: 직원·연도별. 사용 현황에서 남은 일수를 계산하는 데 쓴다. 본인과 관리자만 본다
create table if not exists public.leave_quota (
  user_id uuid not null references public.profiles (id) on delete cascade,
  year    int  not null check (year between 2020 and 2100),
  days    numeric(4,1) not null check (days >= 0 and days <= 60),
  primary key (user_id, year)
);
alter table public.leave_quota enable row level security;
drop policy if exists leave_quota_read on public.leave_quota;
create policy leave_quota_read on public.leave_quota for select to authenticated
  using (public.is_member() and (user_id = auth.uid() or public.is_admin()));
revoke all on public.leave_quota from anon, authenticated;
grant select on public.leave_quota to authenticated;

create or replace function public.admin_set_leave_quota(p_user uuid, p_year int, p_days numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '관리자만 바꿀 수 있습니다'; end if;
  if p_days is null then delete from public.leave_quota where user_id = p_user and year = p_year; return; end if;
  insert into public.leave_quota (user_id, year, days) values (p_user, p_year, p_days)
  on conflict (user_id, year) do update set days = excluded.days;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['leave_approver(text)', 'leave_line()', 'request_leave(text,date,date,text,uuid)',
                           'decide_leave(uuid,text,text)', 'admin_set_leave_approver(text,uuid)', 'admin_set_leave_quota(uuid,int,numeric)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
