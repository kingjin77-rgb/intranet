-- 027: 집단등기 영업프로그램 — 지정한 사람만 보는 영업 도구 목록
--   볼 수 있는 사람: 관리자가 지정한 직원 + 변호사(관리자이면서 직함이 변호사).
--   도구 목록(이름·주소)은 이 표에만 두고 공개 저장소에는 적지 않는다. 여러 번 실행해도 안전하다.
create table if not exists public.sales_access (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  added_by   uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create table if not exists public.sales_tools (
  id      text primary key check (id ~ '^[a-z0-9_-]{1,30}$'),
  grp     text not null check (char_length(grp) between 1 and 30),
  name    text not null check (char_length(name) between 1 and 40),
  note    text not null default '' check (char_length(note) <= 80),
  url     text not null check (url ~ '^https://[^\s<>"]+$' and char_length(url) <= 300),
  new_tab boolean not null default false,
  sort    int not null default 0
);

-- 지금 로그인한 사람이 영업프로그램을 볼 수 있는지
create or replace function public.can_see_sales()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active
    and ((p.role = 'admin' and p.title = '변호사') or exists (select 1 from public.sales_access a where a.user_id = p.id)));
$$;
revoke all on function public.can_see_sales() from public, anon;
grant execute on function public.can_see_sales() to authenticated;

alter table public.sales_access enable row level security;
alter table public.sales_tools enable row level security;
drop policy if exists sales_access_read on public.sales_access;
create policy sales_access_read on public.sales_access for select to authenticated using (user_id = auth.uid() or public.is_admin());
drop policy if exists sales_tools_read on public.sales_tools;
create policy sales_tools_read on public.sales_tools for select to authenticated using (public.can_see_sales());
revoke all on public.sales_access, public.sales_tools from anon, authenticated;
grant select on public.sales_access, public.sales_tools to authenticated;

-- 관리자가 볼 수 있는 사람을 넣고 뺀다
create or replace function public.set_sales_access(p_user uuid, p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '관리자만 바꿀 수 있습니다'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception '직원을 찾지 못했습니다'; end if;
  if p_on then insert into public.sales_access (user_id, added_by) values (p_user, auth.uid()) on conflict do nothing;
  else delete from public.sales_access where user_id = p_user; end if;
end;
$$;
revoke all on function public.set_sales_access(uuid, boolean) from public, anon;
grant execute on function public.set_sales_access(uuid, boolean) to authenticated;
