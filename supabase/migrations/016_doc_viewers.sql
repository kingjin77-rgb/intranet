-- =====================================================================
-- v7.6 문서 "지정한 사람만 보기"
--   documents.viewers 에 사람을 넣으면: 올린 사람 + 지정한 사람 + 그 문서 컨펌자 + 관리자만 볼 수 있다.
--   (팀 공개 범위보다 우선. 비어 있으면(null) 예전처럼 팀/전체 공개 규칙)
--   알림·파일 주소·코멘트·컨펌 기록도 같은 규칙(doc_visible / doc_visible_to)을 따른다.
-- =====================================================================
alter table public.documents add column if not exists viewers uuid[];

create or replace function public.doc_visible(p_doc uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.documents d where d.id = p_doc and (
    d.uploader_id = auth.uid()
    or exists (select 1 from public.approval_steps s where s.doc_id = d.id and s.approver_id = auth.uid())
    or case when coalesce(cardinality(d.viewers), 0) > 0
            then public.is_admin() or auth.uid() = any (d.viewers)
            else public.can_see_team(d.team_id) end));
$$;

create or replace function public.doc_visible_to(p_doc uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.documents d where d.id = p_doc and (
    d.uploader_id = p_user
    or exists (select 1 from public.approval_steps s where s.doc_id = d.id and s.approver_id = p_user)
    or case when coalesce(cardinality(d.viewers), 0) > 0
            then p_user = any (d.viewers) or exists (select 1 from public.profiles p where p.id = p_user and p.active and p.role = 'admin')
            else public.team_visible_to(d.team_id, p_user) end));
$$;
revoke all on function public.doc_visible_to(uuid, uuid) from public, anon, authenticated;

-- 지정한 사람 정리: 중복·빈 값 제거, 활성 직원만. 빈 배열이면 null(= 지정 해제)
create or replace function public.clean_viewers(p uuid[])
returns uuid[] language sql stable security definer set search_path = public as $$
  select nullif(array(select distinct x from unnest(coalesce(p, '{}')) x
                       where x is not null and exists (select 1 from public.profiles pr where pr.id = x and pr.active)), '{}');
$$;

-- 올리기 + 지정한 사람 (같은 트랜잭션: 새 문서 알림이 지정한 사람에게만 나가도록)
create or replace function public.create_document_v4v(
  p_title text, p_description text, p_file_path text, p_file_name text, p_file_type text, p_file_size bigint,
  p_approvers uuid[], p_case_id uuid, p_prev_doc_id uuid, p_extra_files jsonb, p_team text, p_viewers uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare v_doc uuid; v uuid[] := public.clean_viewers(p_viewers);
begin
  v_doc := public.create_document_v4(p_title, p_description, p_file_path, p_file_name, p_file_type, p_file_size,
                                     p_approvers, p_case_id, p_prev_doc_id, p_extra_files, case when v is null then p_team else null end);
  update public.documents set viewers = v where id = v_doc;
  return v_doc;
end;
$$;
revoke all on function public.create_document_v4v(text, text, text, text, text, bigint, uuid[], uuid, uuid, jsonb, text, uuid[]) from public, anon;
grant execute on function public.create_document_v4v(text, text, text, text, text, bigint, uuid[], uuid, uuid, jsonb, text, uuid[]) to authenticated;

create or replace function public.create_document_v2tv(
  p_title text, p_description text, p_file_path text, p_file_name text, p_file_type text, p_file_size bigint,
  p_approvers uuid[], p_case_id uuid, p_prev_doc_id uuid, p_kind text, p_form jsonb, p_team text, p_viewers uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare v_doc uuid; v uuid[] := public.clean_viewers(p_viewers);
begin
  v_doc := public.create_document_v2t(p_title, p_description, p_file_path, p_file_name, p_file_type, p_file_size,
                                      p_approvers, p_case_id, p_prev_doc_id, p_kind, p_form, case when v is null then p_team else null end);
  update public.documents set viewers = v where id = v_doc;
  return v_doc;
end;
$$;
revoke all on function public.create_document_v2tv(text, text, text, text, text, bigint, uuid[], uuid, uuid, text, jsonb, text, uuid[]) from public, anon;
grant execute on function public.create_document_v2tv(text, text, text, text, text, bigint, uuid[], uuid, uuid, text, jsonb, text, uuid[]) to authenticated;

-- 공개 범위 바꾸기 (팀 또는 지정한 사람): 올린 사람이나 관리자, 모든 버전에 함께
create or replace function public.set_doc_access(p_doc uuid, p_team text, p_viewers uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare d public.documents; v uuid[] := public.clean_viewers(p_viewers); v_team text := nullif(p_team, '');
begin
  select * into d from public.documents where id = p_doc;
  if not found or not public.is_member() or (d.uploader_id <> auth.uid() and not public.is_admin()) then
    raise exception '올린 사람이나 관리자만 공개 범위를 바꿀 수 있습니다';
  end if;
  if v is not null then v_team := null; end if;
  if not public.team_ok(v_team) then raise exception '내 팀이나 전체 공개만 고를 수 있습니다'; end if;
  update public.documents set team_id = v_team, viewers = v where group_id = d.group_id or id = p_doc;
end;
$$;
revoke all on function public.set_doc_access(uuid, text, uuid[]) from public, anon;
grant execute on function public.set_doc_access(uuid, text, uuid[]) to authenticated;

-- 새 문서 알림 제목: 팀·지정 문서는 🔒 표시
create or replace function public.push_on_document()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  who  text;
  cname text;
  ids  uuid[];
  locked boolean;
begin
  select name into who from public.profiles where id = new.uploader_id;
  select name into cname from public.cases where id = new.case_id;
  select team_id is not null or coalesce(cardinality(viewers), 0) > 0 into locked from public.documents where id = new.id;
  select array_agg(p.id) into ids
  from public.profiles p
  where p.active and p.id <> new.uploader_id
    and public.doc_visible_to(new.id, p.id)
    and not exists (select 1 from public.approval_steps s
                     where s.doc_id = new.id and s.approver_id = p.id and s.state = 'current');
  perform public.send_push(ids,
    case when new.version > 1 then '📄 수정본(v' || new.version || '): ' else '📄 새 문서: ' end
      || case when locked then '🔒 ' else '' end || new.title,
    concat_ws(' · ', who, cname),
    'doc.html?id=' || new.id);
  return null;
end;
$$;

-- 새 버전은 이전 버전의 지정한 사람을 이어받는다
create or replace function public.inherit_viewers()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.viewers is null and new.version > 1 then
    select viewers into new.viewers from public.documents
     where group_id = new.group_id and id <> new.id and viewers is not null order by version desc limit 1;
  end if;
  return new;
end;
$$;
drop trigger if exists documents_inherit_viewers on public.documents;
create trigger documents_inherit_viewers before insert on public.documents for each row execute function public.inherit_viewers();

-- 문서 목록 뷰에 viewers 칸 추가 (기존 칸 순서는 그대로, 맨 끝에)
create or replace view public.document_summary with (security_invoker = true) as
select d.id, d.title, d.description, d.file_path, d.file_name, d.file_type, d.file_size, d.uploader_id, d.status, d.created_at,
       d.case_id, d.group_id, d.version, d.kind, d.form, d.extra_files, d.due_date, d.nudged_at, d.team_id,
       p.name as uploader_name,
       (select count(*) from public.document_views v where v.doc_id = d.id) as view_count,
       (select count(*) from public.comments c where c.doc_id = d.id) as comment_count,
       coalesce(
         (select s.approver_id from public.approval_steps s
           where s.doc_id = d.id and s.state = 'current' and s.approver_id = auth.uid() limit 1),
         (select s.approver_id from public.approval_steps s
           where s.doc_id = d.id and s.state = 'current' order by s.step_order limit 1)) as current_approver_id,
       c.name as case_name,
       not exists (select 1 from public.documents n where n.group_id = d.group_id and n.version > d.version) as is_latest,
       d.viewers
from public.documents d
join public.profiles p on p.id = d.uploader_id
left join public.cases c on c.id = d.case_id;
grant select on public.document_summary to authenticated;
notify pgrst, 'reload schema';
