-- 023: 입사일 (연차 자동 부여 계산용)
--   입사일이 있으면 화면이 근로기준법 제60조 기준으로 연차를 자동 계산한다(입사일 기준).
--   입사일은 본인과 관리자만 본다. 여러 번 실행해도 안전하다.
create table if not exists public.leave_hire (
  user_id   uuid primary key references public.profiles (id) on delete cascade,
  hire_date date not null check (hire_date between date '1970-01-01' and date '2100-12-31')
);
alter table public.leave_hire enable row level security;
drop policy if exists leave_hire_read on public.leave_hire;
create policy leave_hire_read on public.leave_hire for select to authenticated
  using (public.is_member() and (user_id = auth.uid() or public.is_admin()));
revoke all on public.leave_hire from anon, authenticated;
grant select on public.leave_hire to authenticated;

create or replace function public.admin_set_hire_date(p_user uuid, p_date date)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '관리자만 바꿀 수 있습니다'; end if;
  if p_date is null then delete from public.leave_hire where user_id = p_user; return; end if;
  if p_date > current_date + 366 then raise exception '입사일을 확인해 주세요'; end if;
  insert into public.leave_hire (user_id, hire_date) values (p_user, p_date)
  on conflict (user_id) do update set hire_date = excluded.hire_date;
end;
$$;
revoke all on function public.admin_set_hire_date(uuid, date) from public, anon;
grant execute on function public.admin_set_hire_date(uuid, date) to authenticated;
