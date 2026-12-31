-- 029: 주소록(연락처) + 기일·기한 아침 알림
-- ---------------------------------------------------------------------
-- 1) 주소록: 직원 전화번호·내선. 본인 것만 고칠 수 있고(관리자는 누구 것이나), 재직 직원끼리만 본다.
-- ---------------------------------------------------------------------
alter table public.profiles add column if not exists phone text;
alter table public.profiles add column if not exists ext   text;

create or replace function public.set_contact(p_user uuid, p_phone text, p_ext text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_phone text := nullif(regexp_replace(coalesce(p_phone, ''), '[^0-9+\-]', '', 'g'), '');
  v_ext   text := nullif(regexp_replace(coalesce(p_ext, ''), '[^0-9\-]', '', 'g'), '');
begin
  if not public.is_member() then raise exception '로그인이 필요합니다'; end if;
  if coalesce(p_user, auth.uid()) <> auth.uid() and not public.is_admin() then raise exception '다른 사람의 연락처는 관리자만 고칠 수 있습니다'; end if;
  if length(v_phone) > 20 or length(v_ext) > 10 then raise exception '번호가 너무 깁니다'; end if;
  update public.profiles set phone = v_phone, ext = v_ext where id = coalesce(p_user, auth.uid());
end $$;
revoke all on function public.set_contact(uuid, text, text) from public, anon;
grant execute on function public.set_contact(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 2) 기일·기한 아침 알림: 평일 아침 8시 30분, 사람마다 한 번에 묶어서 보낸다.
--    · 일정(기일): 오늘·내일 (금요일은 월요일까지)  → 일정을 만든 사람 + 그 사건에 남은 업무가 있는 담당자
--    · 업무 마감: 내일 (금요일은 월요일까지) + 3일 전  → 담당자   (오늘·지난 마감은 기존 알림이 따로 보낸다)
--    · 공문 회신기한: 오늘부터 3일 안, 아직 회신 안 한 것  → 담당자
--    · 상담 후속 연락: 오늘  → 등록한 사람
-- ---------------------------------------------------------------------
create table if not exists public.deadline_sent (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day     date not null,
  primary key (user_id, day)
);
alter table public.deadline_sent enable row level security;
revoke all on public.deadline_sent from anon, authenticated;

create or replace function public.deadline_items(p_day date)
returns table (u uuid, d date, txt text)
language sql stable security definer set search_path = public as $$
  with a as (select p_day d0, p_day + case when extract(isodow from p_day) = 5 then 3 else 1 end d1)
  select distinct x.u, x.d, x.txt from a, lateral (
    select unnest(array[e.created_by] || coalesce((select array_agg(distinct t.assignee_id) from public.tasks t
                    where t.case_id = e.case_id and t.status <> 'done' and t.assignee_id is not null), '{}')) u,
           (e.starts_at at time zone 'Asia/Seoul')::date d,
           case when e.all_day then '' else to_char(e.starts_at at time zone 'Asia/Seoul', 'HH24:MI') || ' ' end || e.title txt
      from public.events e where (e.starts_at at time zone 'Asia/Seoul')::date between a.d0 and a.d1
    union all
    select t.assignee_id, t.due_date, '마감 ' || t.title from public.tasks t
     where t.status <> 'done' and (t.due_date between a.d0 + 1 and a.d1 or t.due_date = a.d0 + 3)
    union all
    select coalesce(l.manager_id, l.created_by), l.reply_due, '회신기한 ' || l.title from public.letters l
     where not coalesce(l.replied, false) and l.reply_due between a.d0 and a.d0 + 3
    union all
    select c.created_by, c.follow_up_date, '상담 연락 ' || c.client_name from public.consultations c
     where c.status in ('new', 'followup') and c.follow_up_date = a.d0
  ) x join public.profiles p on p.id = x.u and p.active;
$$;
revoke all on function public.deadline_items(date) from public, anon, authenticated;

create or replace function public.deadline_reminders(p_force boolean default false)
returns int language plpgsql security definer set search_path = public as $$
declare
  kst  timestamp := now() at time zone 'Asia/Seoul';
  d0   date := kst::date;
  r    record;
  sent int := 0;
begin
  if not p_force and extract(isodow from kst) > 5 then return 0; end if;
  for r in
    select i.u, count(*) n,
           string_agg(case when i.d = d0 then '오늘 ' when i.d = d0 + 1 then '내일 ' else to_char(i.d, 'FMMM/FMDD') || ' ' end || i.txt, ' · ' order by i.d, i.txt) body
      from public.deadline_items(d0) i
     where not exists (select 1 from public.deadline_sent s where s.user_id = i.u and s.day = d0)
     group by i.u
  loop
    insert into public.deadline_sent (user_id, day) values (r.u, d0) on conflict do nothing;
    perform public.send_push(array[r.u], '📅 ' || public.honor(r.u) || ', 챙길 기일·기한 ' || r.n || '건', left(r.body, 300), 'home.html');
    sent := sent + 1;
  end loop;
  delete from public.deadline_sent where day < d0 - 30;
  return sent;
end $$;
revoke all on function public.deadline_reminders(boolean) from public, anon, authenticated;

-- 평일 아침 8시 30분 (한국 시간) = 전날 23시 30분 (UTC), 일~목
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'intranet-deadlines';
  perform cron.schedule('intranet-deadlines', '30 23 * * 0-4', 'select public.deadline_reminders()');
exception when others then
  raise notice '기한 알림 예약(pg_cron)을 켤 수 없어 건너뜁니다: %', sqlerrm;
end $$;
