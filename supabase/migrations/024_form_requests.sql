-- 024: 결재 양식 (출장신청서·지출결의서·구매요청서 등)
--   휴가와 같은 결재선(팀 담당 → 최종)으로 간다. 내용은 양식별 항목을 jsonb 로 담는다.
--   기안자·결재자·관리자만 본다(지출 내역이 들어가므로 전체 공개하지 않는다). 여러 번 실행해도 안전하다.
create table if not exists public.form_requests (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  form              text not null check (form in ('trip', 'expense', 'purchase', 'general')),
  title             text not null check (char_length(title) between 1 and 120),
  data              jsonb not null default '{}'::jsonb check (octet_length(data::text) <= 20000),
  approver_id       uuid not null references public.profiles (id),
  first_approver_id uuid references public.profiles (id),
  first_decided_at  timestamptz,
  final_approver_id uuid references public.profiles (id),
  status            text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  decided_at        timestamptz,
  comment           text,
  created_at        timestamptz not null default now()
);
create index if not exists form_requests_user_idx on public.form_requests (user_id, created_at desc);
create index if not exists form_requests_approver_idx on public.form_requests (approver_id) where status = 'pending';
alter table public.form_requests enable row level security;
drop policy if exists form_requests_read on public.form_requests;
create policy form_requests_read on public.form_requests for select to authenticated
  using (public.is_member() and (user_id = auth.uid() or approver_id = auth.uid()
         or first_approver_id = auth.uid() or final_approver_id = auth.uid() or public.is_admin()));
revoke all on public.form_requests from anon, authenticated;
grant select on public.form_requests to authenticated;

create or replace function public.request_form(p_form text, p_title text, p_data jsonb, p_approver uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid; who text; line jsonb; fin uuid; fst uuid; ap uuid;
begin
  if not public.is_member() then raise exception '권한이 없습니다'; end if;
  if nullif(trim(p_title), '') is null then raise exception '제목을 적어 주세요'; end if;
  if (select count(*) from public.form_requests where user_id = auth.uid() and created_at > now() - interval '1 hour') >= 30 then
    raise exception '잠시 뒤에 다시 올려 주세요'; end if;
  line := public.leave_line();
  if (line->>'fixed')::boolean then
    fin := (line->>'final')::uuid; fst := (line->>'first')::uuid; ap := coalesce(fst, fin);
  else
    ap := p_approver;
    if ap is null then raise exception '결재자를 골라 주세요'; end if;
    if ap = auth.uid() then raise exception '결재자는 다른 사람으로 지정해 주세요'; end if;
    if not exists (select 1 from public.profiles where id = ap and active) then raise exception '결재자를 찾을 수 없습니다'; end if;
  end if;
  insert into public.form_requests (user_id, form, title, data, approver_id, final_approver_id)
  values (auth.uid(), p_form, left(trim(p_title), 120), coalesce(p_data, '{}'::jsonb), ap, fin)
  returning id into v;
  select name into who from public.profiles where id = auth.uid();
  perform public.notify_users(array[ap], '📝 ' || coalesce(who, '') || '님 결재 요청', left(trim(p_title), 60), 'office.html#forms');
  return v;
end;
$$;

create or replace function public.decide_form(p_id uuid, p_decision text, p_comment text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r public.form_requests; who text; me_name text;
begin
  select * into r from public.form_requests where id = p_id for update;
  if not found then raise exception '문서를 찾을 수 없습니다'; end if;
  if p_decision = 'cancelled' then
    if r.user_id <> auth.uid() then raise exception '본인 문서만 취소할 수 있습니다'; end if;
    if r.status <> 'pending' then raise exception '이미 처리된 문서입니다'; end if;
  else
    if p_decision not in ('approved', 'rejected') then raise exception '잘못된 요청입니다'; end if;
    if r.approver_id <> auth.uid() and not public.is_admin() then raise exception '결재자나 관리자만 처리할 수 있습니다'; end if;
    if r.user_id = auth.uid() then raise exception '본인 문서는 직접 결재할 수 없습니다'; end if;
    if r.status <> 'pending' then raise exception '이미 처리된 문서입니다'; end if;
  end if;
  if p_decision = 'approved' and r.final_approver_id is not null and r.approver_id <> r.final_approver_id and r.first_decided_at is null then
    update public.form_requests set first_approver_id = auth.uid(), first_decided_at = now(), approver_id = r.final_approver_id where id = p_id;
    select name into who from public.profiles where id = r.user_id;
    select name into me_name from public.profiles where id = auth.uid();
    perform public.notify_users(array[r.final_approver_id], '📝 ' || coalesce(who, '') || '님 결재 요청 (최종)',
      left(r.title, 60) || ' · ' || coalesce(me_name, '') || ' 1차 승인', 'office.html#forms');
    perform public.notify_users(array[r.user_id], '📝 1차 승인되었습니다', left(r.title, 60) || ' · 최종 결재 대기', 'office.html#forms');
    return;
  end if;
  update public.form_requests set status = p_decision, decided_at = now(), comment = nullif(left(trim(p_comment), 300), '') where id = p_id;
  if p_decision <> 'cancelled' then
    perform public.notify_users(array[r.user_id],
      case when p_decision = 'approved' then '✅ 결재 완료: ' else '↩️ 반려: ' end || left(r.title, 50),
      coalesce(left(p_comment, 60), ''), 'office.html#forms');
  end if;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['request_form(text,text,jsonb,uuid)', 'decide_form(uuid,text,text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
