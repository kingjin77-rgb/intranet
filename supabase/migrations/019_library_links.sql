-- =====================================================================
-- 019 자료실 링크: 파일 말고 인터넷 주소도 자료실에 올린다
--   링크는 파일이 없으므로 file_path·file_name 을 비워 둘 수 있게 한다.
--   파일이든 링크든 둘 중 하나는 꼭 있어야 하고, 링크는 http(s) 주소만 받는다.
-- =====================================================================
alter table public.templates add column if not exists link_url   text;
alter table public.templates add column if not exists link_image text;   -- 대표 그림 주소 (https 만)
alter table public.templates add column if not exists link_site  text;   -- 사이트 이름
alter table public.templates alter column file_path drop not null;
alter table public.templates alter column file_name drop not null;

alter table public.templates drop constraint if exists templates_file_or_link;
alter table public.templates add constraint templates_file_or_link check (
  (file_path is not null and file_name is not null and link_url is null)
  or (file_path is null and link_url is not null)
);
alter table public.templates drop constraint if exists templates_link_ok;
alter table public.templates add constraint templates_link_ok check (
  (link_url is null or (link_url ~* '^https?://[^[:space:]]+$' and length(link_url) <= 2000))
  and (link_image is null or (link_image ~* '^https://[^[:space:]]+$' and length(link_image) <= 2000))
  and (link_site is null or length(link_site) <= 100)
);

-- 올리기 규칙: 파일이면 내 폴더 경로, 링크면 경로 없이
drop policy if exists templates_insert on public.templates;
create policy templates_insert on public.templates for insert to authenticated
  with check (
    public.is_member() and uploaded_by = auth.uid() and public.team_ok(team_id)
    and (file_path like auth.uid()::text || '/%' or (file_path is null and link_url is not null))
  );
