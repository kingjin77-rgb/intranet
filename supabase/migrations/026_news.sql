-- 026: 아침 뉴스 브리핑
--   평일 07:30(한국 시간)에 서버 함수 news 가 기사를 골라 news_briefs 에 넣고, 직원들에게 알림을 보낸다.
--   알림은 사람마다 끌 수 있다. 여러 번 실행해도 안전하다.
create table if not exists public.news_briefs (
  day        date primary key,
  items      jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 20),
  created_at timestamptz not null default now()
);
alter table public.news_briefs enable row level security;
drop policy if exists news_briefs_read on public.news_briefs;
create policy news_briefs_read on public.news_briefs for select to authenticated using (public.is_member());
revoke all on public.news_briefs from anon, authenticated;
grant select on public.news_briefs to authenticated;

-- 아침 알림을 끈 사람
create table if not exists public.news_optout (
  user_id uuid primary key references public.profiles (id) on delete cascade
);
alter table public.news_optout enable row level security;
drop policy if exists news_optout_read on public.news_optout;
create policy news_optout_read on public.news_optout for select to authenticated using (user_id = auth.uid());
revoke all on public.news_optout from anon, authenticated;
grant select on public.news_optout to authenticated;

create or replace function public.set_news_alert(p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member() then raise exception '권한이 없습니다'; end if;
  if p_on then delete from public.news_optout where user_id = auth.uid();
  else insert into public.news_optout (user_id) values (auth.uid()) on conflict do nothing; end if;
end;
$$;

-- 서버 함수가 부른다: 브리핑을 넣고, 그날 처음이면 알림을 보낸다
create or replace function public.news_publish(p_day date, p_items jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare fresh boolean; ids uuid[]; head text;
begin
  if p_day is null or p_day < current_date - 2 or p_day > current_date + 1 then raise exception '날짜를 확인해 주세요'; end if;
  fresh := not exists (select 1 from public.news_briefs where day = p_day);
  insert into public.news_briefs (day, items) values (p_day, p_items)
  on conflict (day) do update set items = excluded.items, created_at = now();
  if not fresh then return; end if;
  select array_agg(p.id) into ids from public.profiles p
   where p.active and not exists (select 1 from public.news_optout o where o.user_id = p.id);
  select string_agg(left(x->>'title', 38), ' / ') into head from (select x from jsonb_array_elements(p_items) x limit 2) t;
  perform public.notify_users(ids, '📰 아침 뉴스 브리핑 ' || jsonb_array_length(p_items) || '건', coalesce(head, ''), 'home.html#news');
end;
$$;

-- 서버 함수 news 를 부른다 (예약 작업과 관리자 버튼이 쓴다). 주소는 알림 함수 주소에서 이름만 바꾼다
create or replace function public.news_run(p_force boolean default false)
returns bigint language plpgsql security definer set search_path = public as $$
declare cfg public.push_config; rid bigint;
begin
  select * into cfg from public.push_config where id = 1;
  if not found then return null; end if;
  select net.http_post(
    url := regexp_replace(cfg.url, '[^/]+/?$', 'news'),
    body := jsonb_build_object('force', p_force),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', cfg.secret)
  ) into rid;
  return rid;
end;
$$;

create or replace function public.admin_news_run()
returns bigint language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '관리자만 실행할 수 있습니다'; end if;
  if exists (select 1 from public.news_briefs where created_at > now() - interval '10 minutes') then
    raise exception '방금 만들었습니다. 10분 뒤에 다시 눌러 주세요'; end if;
  return public.news_run(true);
end;
$$;

revoke all on function public.news_publish(date, jsonb) from public, anon, authenticated;
revoke all on function public.news_run(boolean) from public, anon, authenticated;
revoke all on function public.set_news_alert(boolean) from public, anon;
revoke all on function public.admin_news_run() from public, anon;
grant execute on function public.news_publish(date, jsonb) to service_role;
grant execute on function public.set_news_alert(boolean) to authenticated;
grant execute on function public.admin_news_run() to authenticated;

-- 평일 07:30 (한국 시간) = 일~목 22:30 (UTC)
do $$ begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'intranet-news';
  perform cron.schedule('intranet-news', '30 22 * * 0-4', 'select public.news_run(false)');
exception when others then
  raise notice '예약 작업을 걸 수 없습니다(pg_cron 없음): %', sqlerrm;
end $$;
