-- 025: 결재 양식 첨부 (영수증 등)
--   파일은 docs 저장소의 "<내 id>/forms/<무작위>.<확장자>" 에 올린다.
--   그 문서를 볼 수 있는 사람(기안자·결재자·관리자)만 파일을 받는다. 결재가 끝난 문서의 첨부는 지우지 못한다.
--   여러 번 실행해도 안전하다.
alter table public.form_requests add column if not exists files jsonb not null default '[]'::jsonb;
alter table public.form_requests drop constraint if exists form_requests_files_check;
alter table public.form_requests add constraint form_requests_files_check
  check (jsonb_typeof(files) = 'array' and jsonb_array_length(files) <= 10);
create index if not exists form_requests_files_idx on public.form_requests using gin (files jsonb_path_ops);

-- 저장소 읽기: 결재 양식 첨부(…/forms/…)는 올린 본인이거나, 그 문서를 볼 수 있을 때만
create or replace function public.form_file_visible(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select split_part(p_name, '/', 1) = auth.uid()::text
      or exists (select 1 from public.form_requests f
                  where f.files @> jsonb_build_array(jsonb_build_object('path', p_name))
                    and (f.user_id = auth.uid() or f.approver_id = auth.uid() or f.first_approver_id = auth.uid()
                         or f.final_approver_id = auth.uid() or public.is_admin()));
$$;

create or replace function public.storage_path_visible(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.documents d
                      where (d.file_path = p_name or d.extra_files @> jsonb_build_array(jsonb_build_object('path', p_name)))
                        and not public.doc_visible(d.id))
     and not exists (select 1 from public.templates t
                      where t.file_path = p_name and not (public.can_see_team(t.team_id) or t.uploaded_by = auth.uid()))
     and not exists (select 1 from public.comments c
                      where c.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)) and not public.doc_visible(c.doc_id))
     and not exists (select 1 from public.chat_messages m
                      where m.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)) and not public.chat_can_access(m.room_id))
     and (split_part(p_name, '/', 2) <> 'forms' or public.form_file_visible(p_name));
$$;

-- 저장소 지우기: 문서에 붙은 첨부는 그 문서가 대기 중이 아닐 때 지우지 못한다(관리자 제외)
create or replace function public.form_file_locked(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select split_part(p_name, '/', 2) = 'forms' and exists (select 1 from public.form_requests f
    where f.files @> jsonb_build_array(jsonb_build_object('path', p_name)));
$$;
drop policy if exists docs_delete_forms on storage.objects;
create policy docs_delete_forms on storage.objects as restrictive for delete to authenticated
  using (bucket_id <> 'docs' or public.is_admin() or not public.form_file_locked(name));

-- 올리기: 첨부 목록을 함께 받는다. 내 폴더의 forms 아래 파일만, 실제로 올라와 있는 것만 받는다
drop function if exists public.request_form(text, text, jsonb, uuid);
create or replace function public.request_form(p_form text, p_title text, p_data jsonb, p_approver uuid, p_files jsonb default '[]'::jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid; who text; line jsonb; fin uuid; fst uuid; ap uuid; fl jsonb := '[]'::jsonb; x jsonb; pth text;
begin
  if not public.is_member() then raise exception '권한이 없습니다'; end if;
  if nullif(trim(p_title), '') is null then raise exception '제목을 적어 주세요'; end if;
  if (select count(*) from public.form_requests where user_id = auth.uid() and created_at > now() - interval '1 hour') >= 30 then
    raise exception '잠시 뒤에 다시 올려 주세요'; end if;
  if p_files is not null and jsonb_typeof(p_files) = 'array' then
    if jsonb_array_length(p_files) > 10 then raise exception '첨부는 10개까지 올릴 수 있습니다'; end if;
    for x in select * from jsonb_array_elements(p_files) loop
      pth := x->>'path';
      if pth is null or pth !~ ('^' || auth.uid()::text || '/forms/[0-9a-f-]{36}\.[a-z0-9]{1,5}$') then raise exception '첨부 파일 경로가 올바르지 않습니다'; end if;
      if not exists (select 1 from storage.objects o where o.bucket_id = 'docs' and o.name = pth) then raise exception '첨부 파일을 찾을 수 없습니다'; end if;
      if exists (select 1 from public.form_requests f where f.files @> jsonb_build_array(jsonb_build_object('path', pth))) then raise exception '이미 다른 문서에 붙은 파일입니다'; end if;
      fl := fl || jsonb_build_array(jsonb_build_object('path', pth, 'name', left(coalesce(x->>'name', '첨부'), 200),
        'size', case when (x->>'size') ~ '^[0-9]{1,12}$' then (x->>'size')::bigint else 0 end, 'type', left(coalesce(x->>'type', ''), 80)));
    end loop;
  end if;
  line := public.leave_line();
  if (line->>'fixed')::boolean then
    fin := (line->>'final')::uuid; fst := (line->>'first')::uuid; ap := coalesce(fst, fin);
  else
    ap := p_approver;
    if ap is null then raise exception '결재자를 골라 주세요'; end if;
    if ap = auth.uid() then raise exception '결재자는 다른 사람으로 지정해 주세요'; end if;
    if not exists (select 1 from public.profiles where id = ap and active) then raise exception '결재자를 찾을 수 없습니다'; end if;
  end if;
  insert into public.form_requests (user_id, form, title, data, approver_id, final_approver_id, files)
  values (auth.uid(), p_form, left(trim(p_title), 120), coalesce(p_data, '{}'::jsonb), ap, fin, fl)
  returning id into v;
  select name into who from public.profiles where id = auth.uid();
  perform public.notify_users(array[ap], '📝 ' || coalesce(who, '') || '님 결재 요청', left(trim(p_title), 60), 'office.html#forms');
  return v;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['request_form(text,text,jsonb,uuid,jsonb)', 'form_file_visible(text)', 'form_file_locked(text)', 'storage_path_visible(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
