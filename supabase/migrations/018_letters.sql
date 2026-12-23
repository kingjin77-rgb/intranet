-- =====================================================================
-- 018 공문대장: 보낸 공문(발신)과 받은 공문(수신)을 번호 붙여 한 장부에 적는다
--   번호는 서버가 자동으로 매긴다 (같은 번호가 두 번 나오지 않게).
--     발신: 제이엘 2026-0001      수신: 접수 2026-0001
--   팀을 지정하면 그 팀과 관리자만 본다 (다른 메뉴와 같은 규칙).
-- =====================================================================

create table if not exists public.letters (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('out', 'in')),          -- out=발신, in=수신
  doc_no      text not null unique,                                  -- 우리 문서번호(자동)
  doc_date    date not null default (now() at time zone 'Asia/Seoul')::date,
  party       text not null check (length(trim(party)) > 0),         -- 발신이면 수신처, 수신이면 보낸 곳
  title       text not null check (length(trim(title)) > 0),
  method      text,                                                  -- 우편·등기·내용증명·이메일·팩스·인편
  ref_no      text,                                                  -- 상대방 문서번호
  manager_id  uuid references public.profiles (id) on delete set null,   -- 담당 변호사·담당자
  case_id     uuid references public.cases (id) on delete set null,
  document_id uuid references public.documents (id) on delete set null,  -- 문서함에 올린 원본
  reply_due   date,                                                  -- 회신 기한
  replied     boolean not null default false,                        -- 회신 받음/회신함
  note        text,
  team_id     text references public.teams (id) on delete set null,
  created_by  uuid not null default auth.uid() references public.profiles (id),
  created_at  timestamptz not null default now()
);
create index if not exists letters_date_idx on public.letters (doc_date desc, created_at desc);
create index if not exists letters_case_idx on public.letters (case_id);

-- 해마다, 발신·수신마다 따로 세는 번호표
create table if not exists public.letter_seq (
  year int not null,
  kind text not null,
  n    int not null default 0,
  primary key (year, kind)
);
alter table public.letter_seq enable row level security;
revoke all on public.letter_seq from anon, authenticated;

alter table public.letters enable row level security;
drop policy if exists letters_read on public.letters;
create policy letters_read on public.letters for select to authenticated
  using (public.is_member() and public.can_see_team(team_id));
drop policy if exists letters_update on public.letters;
create policy letters_update on public.letters for update to authenticated
  using (public.is_member() and public.can_see_team(team_id) and (created_by = auth.uid() or manager_id = auth.uid() or public.is_admin()))
  with check (public.team_ok(team_id));
drop policy if exists letters_delete on public.letters;
create policy letters_delete on public.letters for delete to authenticated
  using (created_by = auth.uid() or public.is_admin());
-- 새로 적는 것은 아래 함수로만 (번호를 서버가 매기려고). 번호·종류·작성자는 못 바꾼다.
revoke insert, update on public.letters from authenticated;
grant update (doc_date, party, title, method, ref_no, manager_id, case_id, document_id, reply_due, replied, note, team_id)
  on public.letters to authenticated;

create or replace function public.letter_create(
  p_kind text, p_date date, p_party text, p_title text,
  p_method text default null, p_ref_no text default null, p_manager uuid default null,
  p_case uuid default null, p_document uuid default null, p_reply_due date default null,
  p_note text default null, p_team text default null
) returns public.letters
language plpgsql security definer set search_path = public as $$
declare
  d date := coalesce(p_date, (now() at time zone 'Asia/Seoul')::date);
  y int := extract(year from d)::int;
  seq int;
  r public.letters;
begin
  if not public.is_member() then raise exception '권한이 없습니다'; end if;
  if p_kind not in ('out', 'in') then raise exception '발신 또는 수신을 골라 주세요'; end if;
  if not public.team_ok(p_team) then raise exception '그 팀으로는 지정할 수 없습니다'; end if;
  insert into public.letter_seq (year, kind, n) values (y, p_kind, 1)
    on conflict (year, kind) do update set n = public.letter_seq.n + 1
    returning n into seq;
  insert into public.letters (kind, doc_no, doc_date, party, title, method, ref_no, manager_id, case_id, document_id, reply_due, note, team_id, created_by)
  values (p_kind, (case when p_kind = 'out' then '제이엘 ' else '접수 ' end) || y || '-' || lpad(seq::text, 4, '0'),
          d, trim(p_party), trim(p_title), nullif(trim(coalesce(p_method, '')), ''), nullif(trim(coalesce(p_ref_no, '')), ''),
          p_manager, p_case, p_document, p_reply_due, nullif(trim(coalesce(p_note, '')), ''), p_team, auth.uid())
  returning * into r;
  return r;
end $$;
revoke all on function public.letter_create(text, date, text, text, text, text, uuid, uuid, uuid, date, text, text) from public, anon;
grant execute on function public.letter_create(text, date, text, text, text, text, uuid, uuid, uuid, date, text, text) to authenticated;
