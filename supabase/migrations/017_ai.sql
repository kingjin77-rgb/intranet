-- =====================================================================
-- 017_ai.sql  AI 도우미 (법률 실무 도우미 · 문서 분석)
--   ai_keys    : AI·API 키 (서버 전용. 직원 화면에서는 값이 보이지 않는다)
--   ai_chats   : 내 AI 대화 (본인만. '공유'를 켜면 팀 규칙대로 다른 직원도 읽기)
--   ai_answers : 변호사님이 확정한 모범답안 (전 직원 읽기)
--   ai_usage   : 하루 사용 횟수
-- =====================================================================

-- ---------- 키 (서버 전용) ----------
create table if not exists public.ai_keys (
  name text primary key,
  value text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.ai_keys enable row level security;   -- 정책 없음 = 서버 함수(service_role)만 읽는다
revoke all on public.ai_keys from anon, authenticated;

create or replace function public.ai_set_key(p_name text, p_value text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '관리자만 바꿀 수 있습니다'; end if;
  if p_name not in ('ANTHROPIC_API_KEY', 'LAW_OC', 'DATA_GO_KR_KEY', 'DAILY_LIMIT') then raise exception '모르는 항목입니다'; end if;
  if p_name = 'DAILY_LIMIT' and coalesce(trim(p_value), '') <> '' and trim(p_value) !~ '^\d{1,4}$' then raise exception '하루 횟수는 숫자로 넣어 주세요'; end if;
  if coalesce(trim(p_value), '') = '' then
    delete from public.ai_keys where name = p_name;
  else
    insert into public.ai_keys (name, value, updated_by) values (p_name, trim(p_value), auth.uid())
    on conflict (name) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by;
  end if;
end $$;

-- 관리자 화면용: 등록 여부와 끝 4글자만 (값 전체는 돌려주지 않는다)
create or replace function public.ai_key_status()
returns table (name text, hint text, updated_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '관리자만 볼 수 있습니다'; end if;
  return query
    select k.name, case when k.name = 'DAILY_LIMIT' then k.value else '…' || right(k.value, 4) end, k.updated_at
    from public.ai_keys k;
end $$;
revoke all on function public.ai_set_key(text, text), public.ai_key_status() from public, anon;
grant execute on function public.ai_set_key(text, text), public.ai_key_status() to authenticated;

-- ---------- 대화 ----------
create table if not exists public.ai_chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  mode text not null default 'law',
  title text not null default '새 대화',
  turns jsonb not null default '[]'::jsonb,    -- 화면에 보이는 대화 [{role, text, files, at}]
  files jsonb not null default '[]'::jsonb,    -- 붙인 문서 (서버용)
  cfg jsonb not null default '{}'::jsonb,      -- 이 대화에 연결된 도구 (서버용)
  pending jsonb,                               -- 답을 만드는 중인 상태 (서버용)
  shared boolean not null default false,
  team_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_chats_user_idx on public.ai_chats (user_id, updated_at desc);
alter table public.ai_chats enable row level security;

drop policy if exists ai_chats_read on public.ai_chats;
create policy ai_chats_read on public.ai_chats for select to authenticated using (
  exists (select 1 from public.profiles p where p.id = auth.uid() and p.active)
  and (user_id = auth.uid() or (shared and public.can_see_team(team_id)))
);
drop policy if exists ai_chats_edit on public.ai_chats;
create policy ai_chats_edit on public.ai_chats for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
-- 직원 화면에서는 제목·공유만 바꿀 수 있다. 만들기·답 저장·지우기는 서버 함수가 한다
revoke all on public.ai_chats from anon, authenticated;
grant select on public.ai_chats to authenticated;
grant update (title, shared, team_id) on public.ai_chats to authenticated;

-- ---------- 모범답안 ----------
create table if not exists public.ai_answers (
  id uuid primary key default gen_random_uuid(),
  mode text not null default 'law',
  question text not null,
  answer text not null,
  confirmed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.ai_answers enable row level security;
drop policy if exists ai_answers_read on public.ai_answers;
create policy ai_answers_read on public.ai_answers for select to authenticated using (
  exists (select 1 from public.profiles p where p.id = auth.uid() and p.active)
);
revoke all on public.ai_answers from anon, authenticated;
grant select on public.ai_answers to authenticated;

-- 변호사(직함에 '변호사')와 관리자만 확정할 수 있다
create or replace function public.ai_can_confirm() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active
                 and (p.role = 'admin' or coalesce(p.title, '') like '%변호사%'));
$$;
create or replace function public.ai_confirm_answer(p_mode text, p_question text, p_answer text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if not public.ai_can_confirm() then raise exception '변호사님과 관리자만 확정할 수 있습니다'; end if;
  if coalesce(trim(p_question), '') = '' or coalesce(trim(p_answer), '') = '' then raise exception '질문과 답이 필요합니다'; end if;
  insert into public.ai_answers (mode, question, answer, confirmed_by)
  values (coalesce(nullif(trim(p_mode), ''), 'law'), left(trim(p_question), 4000), left(trim(p_answer), 30000), auth.uid())
  returning id into v;
  return v;
end $$;
create or replace function public.ai_remove_answer(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from public.ai_answers a where a.id = p_id and (a.confirmed_by = auth.uid() or public.is_admin());
  if not found then raise exception '지울 수 없습니다'; end if;
end $$;
revoke all on function public.ai_can_confirm(), public.ai_confirm_answer(text, text, text), public.ai_remove_answer(uuid) from public, anon;
grant execute on function public.ai_can_confirm(), public.ai_confirm_answer(text, text, text), public.ai_remove_answer(uuid) to authenticated;

-- ---------- 하루 사용 횟수 (서버 함수만) ----------
create table if not exists public.ai_usage (
  user_id uuid not null references public.profiles(id) on delete cascade,
  day date not null,
  n int not null default 0,
  primary key (user_id, day)
);
alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from anon, authenticated;

-- 한도 안이면 1 늘리고 새 횟수를, 넘으면 -1 을 돌려준다
create or replace function public.ai_use(p_user uuid, p_limit int)
returns int language plpgsql security definer set search_path = public as $$
declare d date := (now() at time zone 'Asia/Seoul')::date; v int;
begin
  insert into public.ai_usage (user_id, day, n) values (p_user, d, 1)
  on conflict (user_id, day) do update set n = public.ai_usage.n + 1 where public.ai_usage.n < p_limit
  returning n into v;
  return coalesce(v, -1);
end $$;
revoke all on function public.ai_use(uuid, int) from public, anon, authenticated;
grant execute on function public.ai_use(uuid, int) to service_role;
