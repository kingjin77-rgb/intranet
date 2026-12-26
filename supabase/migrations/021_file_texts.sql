-- =====================================================================
-- 021. 파일 본문 검색
--   올린 PDF·글 파일의 글자를 뽑아 저장해 두고, 본문 낱말로 찾는다.
--   글자는 화면(브라우저)이 뽑아 넣는다. 읽기는 그 파일을 볼 수 있는 사람만 된다.
--   Supabase SQL Editor 에서 한 번 실행한다(여러 번 실행해도 안전).
-- =====================================================================

create table if not exists public.file_texts (
  path       text primary key,                       -- docs 저장소의 파일 경로
  name       text,                                   -- 파일 이름
  pages      int,                                    -- 쪽수 (PDF)
  chars      int not null default 0,                 -- 글자 수 (0 이면 글자가 없는 스캔본)
  body       text not null default '',               -- 뽑은 글자
  created_by uuid not null default auth.uid() references public.profiles (id),
  created_at timestamptz not null default now()
);

-- 이 경로의 파일이 "내가 볼 수 있는 문서나 자료실 자료"에 붙어 있을 때만 참.
-- (지워진 문서의 글자가 남아 있어도 아무에게도 보이지 않는다)
create or replace function public.file_text_visible(p_path text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.storage_path_visible(p_path) and (
    exists (select 1 from public.documents d
             where (d.file_path = p_path or d.extra_files @> jsonb_build_array(jsonb_build_object('path', p_path)))
               and public.doc_visible(d.id))
    or exists (select 1 from public.templates t
                where t.file_path = p_path and (public.can_see_team(t.team_id) or t.uploaded_by = auth.uid())));
$$;
revoke all on function public.file_text_visible(text) from public, anon;
grant execute on function public.file_text_visible(text) to authenticated;

alter table public.file_texts enable row level security;
revoke all on public.file_texts from anon;
grant select, insert, delete on public.file_texts to authenticated;
drop policy if exists file_texts_read on public.file_texts;
create policy file_texts_read on public.file_texts for select to authenticated
  using (public.is_member() and public.file_text_visible(path));
drop policy if exists file_texts_insert on public.file_texts;
create policy file_texts_insert on public.file_texts for insert to authenticated
  with check (public.is_member() and created_by = auth.uid() and public.file_text_visible(path));
drop policy if exists file_texts_delete on public.file_texts;
create policy file_texts_delete on public.file_texts for delete to authenticated
  using (public.is_admin());

-- 아직 글자를 뽑지 않은 파일 (내가 볼 수 있는 것 중에서, 최근 것부터)
create or replace function public.files_to_index(p_limit int default 2)
returns table (path text, name text, size bigint)
language sql stable security invoker set search_path = public as $$
  select f.path, f.name, f.size from (
    select d.file_path as path, d.file_name as name, d.file_size as size, d.created_at from public.documents d where d.kind <> 'form'
    union all
    select x->>'path', x->>'name', case when x->>'size' ~ '^[0-9]+$' then (x->>'size')::bigint end, d.created_at
      from public.documents d, jsonb_array_elements(coalesce(d.extra_files, '[]'::jsonb)) x
    union all
    select t.file_path, t.file_name, t.file_size, t.created_at from public.templates t where t.file_path is not null
  ) f
  where f.path is not null and lower(coalesce(f.name, '')) ~ '\.(pdf|txt|md|csv|html?)$'
    and not exists (select 1 from public.file_texts ft where ft.path = f.path)
  order by f.created_at desc
  limit least(greatest(p_limit, 1), 10);
$$;
grant execute on function public.files_to_index(int) to authenticated;

-- 본문에서 낱말 찾기: 앞뒤 글과 함께, 어느 문서·자료인지 알려 준다
create or replace function public.search_file_texts(p_q text, p_limit int default 8)
returns table (path text, name text, snippet text, doc_id uuid, doc_title text, lib_id uuid, lib_title text, created_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select t.path, t.name,
         substring(t.body from greatest(1, position(lower(p_q) in lower(t.body)) - 100) for 320) as snippet,
         d.id, d.title, l.id, l.title, t.created_at
    from public.file_texts t
    left join lateral (select d.id, d.title from public.documents d
                        where d.file_path = t.path or d.extra_files @> jsonb_build_array(jsonb_build_object('path', t.path))
                        order by d.version desc limit 1) d on true
    left join lateral (select l.id, l.title from public.templates l where l.file_path = t.path limit 1) l on true
   where length(trim(p_q)) >= 2 and position(lower(p_q) in lower(t.body)) > 0
     and (d.id is not null or l.id is not null)
   order by t.created_at desc
   limit least(greatest(p_limit, 1), 20);
$$;
grant execute on function public.search_file_texts(text, int) to authenticated;
