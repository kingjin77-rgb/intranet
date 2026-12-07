-- =====================================================================
-- v7.0 팀 분리: 집단영업팀 · 조합팀 · 등기팀
--   팀 미지정(team_id null) = 전체 공개 (기존 자료는 그대로 모두에게 보임)
--   팀 지정 = 그 팀원 + 관리자만 (문서는 올린 사람·컨펌자도)
--   SQL Editor 에 통째로 붙여넣고 Run (014 다음, 여러 번 실행해도 안전)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. 팀
-- ---------------------------------------------------------------------
create table if not exists public.teams (
  id   text primary key check (id ~ '^[a-z0-9_-]{2,20}$'),
  name text not null check (length(trim(name)) between 1 and 30),
  sort int  not null default 0
);
insert into public.teams (id, name, sort) values ('sales', '집단영업팀', 1), ('union', '조합팀', 2), ('registry', '등기팀', 3)
on conflict (id) do nothing;
alter table public.teams enable row level security;
drop policy if exists teams_read on public.teams;
create policy teams_read on public.teams for select to authenticated using (public.is_member());
revoke insert, update, delete on public.teams from anon, authenticated;

alter table public.profiles add column if not exists team_id text references public.teams (id) on delete set null;
alter table public.allowed_emails add column if not exists team_id text references public.teams (id) on delete set null;
-- 처음 배정: 부서 이름으로 (관리자·변호사는 팀 없이 전부 봄)
update public.profiles set team_id = 'sales'    where team_id is null and role <> 'admin' and dept ~ '영업';
update public.profiles set team_id = 'union'    where team_id is null and role <> 'admin' and dept ~ '조합';
update public.profiles set team_id = 'registry' where team_id is null and role <> 'admin' and dept ~ '등기';

create or replace function public.my_team()
returns text language sql stable security definer set search_path = public as $$
  select team_id from public.profiles where id = auth.uid();
$$;
-- 이 팀 자료를 볼 수 있나 (null = 전체 공개)
create or replace function public.can_see_team(t text)
returns boolean language sql stable security definer set search_path = public as $$
  select t is null or public.is_admin() or t = public.my_team();
$$;
-- 이 팀으로 지정해도 되나 (전체 공개, 관리자, 내 팀)
create or replace function public.team_ok(t text)
returns boolean language sql stable security definer set search_path = public as $$
  select t is null or public.is_admin() or t = public.my_team();
$$;
-- 알림 받는 사람 거르기용: 그 사람이 이 팀 자료를 볼 수 있나
create or replace function public.team_visible_to(t text, u uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select t is null or exists (select 1 from public.profiles p where p.id = u and p.active and (p.role = 'admin' or p.team_id = t));
$$;
revoke all on function public.team_visible_to(text, uuid) from public, anon, authenticated;

create or replace function public.admin_set_team(p_user uuid, p_team text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '관리자만 팀을 바꿀 수 있습니다'; end if;
  update public.profiles set team_id = nullif(p_team, '') where id = p_user;
end;
$$;
create or replace function public.admin_upsert_team(p_id text, p_name text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception '관리자만 팀을 만들 수 있습니다'; end if;
  insert into public.teams (id, name, sort) values (lower(p_id), trim(p_name), (select coalesce(max(sort), 0) + 1 from public.teams))
  on conflict (id) do update set name = excluded.name;
  -- 팀방도 함께
  insert into public.chat_rooms (kind, name, team_id) select 'team', trim(p_name), lower(p_id)
   where not exists (select 1 from public.chat_rooms where kind = 'team' and team_id = lower(p_id));
  update public.chat_rooms set name = trim(p_name) where kind = 'team' and team_id = lower(p_id);
end;
$$;
revoke all on function public.admin_set_team(uuid, text) from public, anon;
grant execute on function public.admin_set_team(uuid, text) to authenticated;
revoke all on function public.admin_upsert_team(text, text) from public, anon;
grant execute on function public.admin_upsert_team(text, text) to authenticated;

-- 초대할 때 지정한 팀을 가입 시 프로필로
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  a public.allowed_emails;
begin
  select * into a from public.allowed_emails where email = lower(new.email);
  if not found then
    raise exception '초대되지 않은 이메일입니다: %', new.email;
  end if;
  insert into public.profiles (id, email, name, dept, role, team_id)
  values (new.id, lower(new.email), a.name, a.dept, a.role, a.team_id)
  on conflict (id) do nothing;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. 문서 (코멘트·반응·열람·컨펌·첨삭·답글까지)
-- ---------------------------------------------------------------------
alter table public.documents add column if not exists team_id text references public.teams (id) on delete set null;

create or replace function public.doc_visible(p_doc uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.documents d where d.id = p_doc and (
    public.can_see_team(d.team_id) or d.uploader_id = auth.uid()
    or exists (select 1 from public.approval_steps s where s.doc_id = d.id and s.approver_id = auth.uid())));
$$;
create or replace function public.doc_visible_to(p_doc uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.documents d where d.id = p_doc and (
    public.team_visible_to(d.team_id, p_user) or d.uploader_id = p_user
    or exists (select 1 from public.approval_steps s where s.doc_id = d.id and s.approver_id = p_user)));
$$;
revoke all on function public.doc_visible_to(uuid, uuid) from public, anon, authenticated;

drop policy if exists documents_read on public.documents;
create policy documents_read on public.documents for select to authenticated using (public.is_member() and public.doc_visible(id));
drop policy if exists views_read on public.document_views;
create policy views_read on public.document_views for select to authenticated using (public.is_member() and public.doc_visible(doc_id));
drop policy if exists comments_read on public.comments;
create policy comments_read on public.comments for select to authenticated using (public.is_member() and public.doc_visible(doc_id));
drop policy if exists reactions_read on public.comment_reactions;
create policy reactions_read on public.comment_reactions for select to authenticated
  using (public.is_member() and exists (select 1 from public.comments c where c.id = comment_id));
drop policy if exists steps_read on public.approval_steps;
create policy steps_read on public.approval_steps for select to authenticated using (public.is_member() and public.doc_visible(doc_id));
drop policy if exists ann_read on public.doc_annotations;
create policy ann_read on public.doc_annotations for select to authenticated using (public.is_member() and public.doc_visible(doc_id));
drop policy if exists annrep_read on public.annotation_replies;
create policy annrep_read on public.annotation_replies for select to authenticated
  using (public.is_member() and exists (select 1 from public.doc_annotations a where a.id = ann_id));

-- 올리기 v4: v3 + 공개 범위 (수정본은 이전 버전의 팀을 이어받음)
create or replace function public.create_document_v4(
  p_title text, p_description text, p_file_path text, p_file_name text, p_file_type text, p_file_size bigint,
  p_approvers uuid[], p_case_id uuid, p_prev_doc_id uuid, p_extra_files jsonb, p_team text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_doc uuid; v_team text := nullif(p_team, '');
begin
  if not public.team_ok(v_team) then raise exception '내 팀이나 전체 공개만 고를 수 있습니다'; end if;
  v_doc := public.create_document_v3(p_title, p_description, p_file_path, p_file_name, p_file_type, p_file_size,
                                     p_approvers, p_case_id, p_prev_doc_id, p_extra_files);
  update public.documents set team_id = v_team where id = v_doc;
  return v_doc;
end;
$$;
revoke all on function public.create_document_v4(text, text, text, text, text, bigint, uuid[], uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.create_document_v4(text, text, text, text, text, bigint, uuid[], uuid, uuid, jsonb, text) to authenticated;

-- 공개 범위 바꾸기: 올린 사람이나 관리자, 모든 버전에 함께
create or replace function public.set_doc_team(p_doc uuid, p_team text)
returns void language plpgsql security definer set search_path = public as $$
declare d public.documents; v_team text := nullif(p_team, '');
begin
  select * into d from public.documents where id = p_doc;
  if not found or not public.is_member() or (d.uploader_id <> auth.uid() and not public.is_admin()) then
    raise exception '올린 사람이나 관리자만 공개 범위를 바꿀 수 있습니다';
  end if;
  if not public.team_ok(v_team) then raise exception '내 팀이나 전체 공개만 고를 수 있습니다'; end if;
  update public.documents set team_id = v_team where group_id = d.group_id or id = p_doc;
end;
$$;
revoke all on function public.set_doc_team(uuid, text) from public, anon;
grant execute on function public.set_doc_team(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- 3. 자료실 · 사건 · 업무
-- ---------------------------------------------------------------------
alter table public.templates add column if not exists team_id text references public.teams (id) on delete set null;
alter table public.cases     add column if not exists team_id text references public.teams (id) on delete set null;
alter table public.tasks     add column if not exists team_id text references public.teams (id) on delete set null;

drop policy if exists templates_read on public.templates;
create policy templates_read on public.templates for select to authenticated
  using (public.is_member() and (public.can_see_team(team_id) or uploaded_by = auth.uid()));
drop policy if exists templates_insert on public.templates;
create policy templates_insert on public.templates for insert to authenticated
  with check (public.is_member() and uploaded_by = auth.uid() and file_path like auth.uid()::text || '/%' and public.team_ok(team_id));

drop policy if exists cases_read on public.cases;
create policy cases_read on public.cases for select to authenticated
  using (public.is_member() and (public.can_see_team(team_id) or created_by = auth.uid()));
drop policy if exists cases_insert on public.cases;
create policy cases_insert on public.cases for insert to authenticated
  with check (public.is_member() and created_by = auth.uid() and public.team_ok(team_id));
drop policy if exists cases_update on public.cases;
create policy cases_update on public.cases for update to authenticated
  using (public.is_member() and (public.can_see_team(team_id) or created_by = auth.uid()))
  with check (public.is_member() and public.team_ok(team_id));
drop policy if exists payments_read on public.payments;
create policy payments_read on public.payments for select to authenticated
  using (public.is_member() and exists (select 1 from public.cases c where c.id = case_id));

drop policy if exists tasks_read on public.tasks;
create policy tasks_read on public.tasks for select to authenticated
  using (public.is_member() and (public.can_see_team(team_id) or assignee_id = auth.uid() or created_by = auth.uid()));
drop policy if exists tasks_insert on public.tasks;
create policy tasks_insert on public.tasks for insert to authenticated
  with check (public.is_member() and created_by = auth.uid() and public.team_ok(team_id));
drop policy if exists tasks_update on public.tasks;
create policy tasks_update on public.tasks for update to authenticated
  using (public.is_member() and (assignee_id = auth.uid() or created_by = auth.uid() or public.is_admin()))
  with check (public.is_member() and (public.team_ok(team_id) or assignee_id = auth.uid() or created_by = auth.uid()));

-- ---------------------------------------------------------------------
-- 4. 공지: 전체 공지(관리자) · 팀 공지(관리자 또는 그 팀원)
-- ---------------------------------------------------------------------
alter table public.notices add column if not exists team_id text references public.teams (id) on delete set null;
drop policy if exists notices_read on public.notices;
create policy notices_read on public.notices for select to authenticated using (public.is_member() and public.can_see_team(team_id));
drop policy if exists notices_write on public.notices;
drop policy if exists notices_insert on public.notices;
create policy notices_insert on public.notices for insert to authenticated
  with check (public.is_member() and created_by = auth.uid() and (public.is_admin() or (team_id is not null and team_id = public.my_team())));
drop policy if exists notices_update on public.notices;
create policy notices_update on public.notices for update to authenticated
  using (public.is_admin() or created_by = auth.uid())
  with check (public.is_admin() or (created_by = auth.uid() and team_id is not null and team_id = public.my_team()));
drop policy if exists notices_delete on public.notices;
create policy notices_delete on public.notices for delete to authenticated using (public.is_admin() or created_by = auth.uid());
drop policy if exists notice_reads_read on public.notice_reads;
create policy notice_reads_read on public.notice_reads for select to authenticated
  using (public.is_member() and exists (select 1 from public.notices n where n.id = notice_id));

create or replace function public.push_on_notice()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.send_push(
    (select array_agg(id) from public.profiles where active and id <> new.created_by and public.team_visible_to(new.team_id, id)),
    case when new.team_id is null then '📢 공지: ' else '📢 ' || coalesce((select name from public.teams where id = new.team_id), '팀') || ' 공지: ' end || new.title,
    left(coalesce(new.body, ''), 80), 'notices.html#' || new.id);
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. 채팅: 팀방
-- ---------------------------------------------------------------------
alter table public.chat_rooms add column if not exists team_id text references public.teams (id) on delete cascade;
alter table public.chat_rooms drop constraint if exists chat_rooms_kind_check;
alter table public.chat_rooms add constraint chat_rooms_kind_check check (kind in ('dm', 'group', 'all', 'team'));
create unique index if not exists chat_rooms_team_uniq on public.chat_rooms (team_id) where kind = 'team';
insert into public.chat_rooms (kind, name, team_id)
select 'team', t.name, t.id from public.teams t
 where not exists (select 1 from public.chat_rooms r where r.kind = 'team' and r.team_id = t.id);

create or replace function public.chat_can_access(p_room uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_member() and public.chat_mfa_ok() and exists (
    select 1 from public.chat_rooms r where r.id = p_room
      and (r.kind = 'all'
           or (r.kind = 'team' and (public.is_admin() or r.team_id = public.my_team()))
           or exists (select 1 from public.chat_members m where m.room_id = r.id and m.user_id = auth.uid())));
$$;

create or replace function public.chat_unread()
returns table (room_id uuid, unread integer) language sql stable security definer set search_path = public as $$
  select r.id, (select count(*)::int from public.chat_messages m
                 where m.room_id = r.id and m.user_id <> auth.uid() and m.deleted_at is null
                   and m.created_at > coalesce(cm.last_read_at, greatest(r.created_at, pr.created_at)))
  from public.chat_rooms r
  join public.profiles pr on pr.id = auth.uid() and pr.active
  left join public.chat_members cm on cm.room_id = r.id and cm.user_id = auth.uid()
  where r.kind = 'all' or cm.user_id is not null
     or (r.kind = 'team' and (pr.role = 'admin' or r.team_id = pr.team_id));
$$;

create or replace function public.chat_on_message()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  r     public.chat_rooms;
  who   text;
  ids   uuid[];
  plain uuid[];
  locked uuid[];
  title text;
  n     int := jsonb_array_length(coalesce(new.attachments, '[]'::jsonb));
begin
  update public.chat_rooms set last_message_at = new.created_at where id = new.room_id returning * into r;
  -- 보낸 사람은 읽은 것으로
  insert into public.chat_members (room_id, user_id, last_read_at) values (new.room_id, new.user_id, new.created_at)
  on conflict (room_id, user_id) do update set last_read_at = excluded.last_read_at;

  if to_regprocedure('public.send_push(uuid[], text, text, text)') is null then return new; end if;
  select name into who from public.profiles where id = new.user_id;
  if r.kind = 'all' then
    select array_agg(id) into ids from public.profiles where active and id <> new.user_id;
  elsif r.kind = 'team' then
    select array_agg(id) into ids from public.profiles where active and id <> new.user_id and (role = 'admin' or team_id = r.team_id);
  else
    select array_agg(m.user_id) into ids from public.chat_members m
      join public.profiles p on p.id = m.user_id and p.active
     where m.room_id = new.room_id and m.user_id <> new.user_id;
  end if;
  select array_agg(u) filter (where not public.has_otp(u)), array_agg(u) filter (where public.has_otp(u))
    into plain, locked from unnest(coalesce(ids, '{}')) u;
  title := '💬 ' || coalesce(who, '') || case when r.kind = 'dm' then '' else ' (' || coalesce(r.name, '') || ')' end;
  if plain is not null then
    execute 'select public.send_push($1, $2, $3, $4)' using plain, title,
      concat_ws(' ', nullif(left(trim(new.body), 80), ''), case when n > 0 then '📎 첨부 ' || n || '개' end),
      'chat.html#' || new.room_id;
  end if;
  if locked is not null then
    execute 'select public.send_push($1, $2, $3, $4)' using locked, title, '🔐 새 메시지가 있습니다', 'chat.html#' || new.room_id;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. 저장소: 내가 볼 수 없는 문서·자료·코멘트·채팅의 파일은 주소도 못 받게
-- ---------------------------------------------------------------------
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
                      where m.attachments @> jsonb_build_array(jsonb_build_object('path', p_name)) and not public.chat_can_access(m.room_id));
$$;
drop policy if exists docs_read on storage.objects;
create policy docs_read on storage.objects for select to authenticated
  using (bucket_id = 'docs' and public.is_member() and public.storage_path_visible(name));

-- ---------------------------------------------------------------------
-- 7. 알림: 팀 보안 문서의 제목이 다른 팀에게 새지 않게
-- ---------------------------------------------------------------------
create or replace function public.push_on_document()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  who  text;
  cname text;
  ids  uuid[];
begin
  select name into who from public.profiles where id = new.uploader_id;
  select name into cname from public.cases where id = new.case_id;
  select array_agg(p.id) into ids
  from public.profiles p
  where p.active and p.id <> new.uploader_id
    and public.doc_visible_to(new.id, p.id)
    and not exists (select 1 from public.approval_steps s
                     where s.doc_id = new.id and s.approver_id = p.id and s.state = 'current');
  perform public.send_push(ids,
    case when new.version > 1 then '📄 수정본(v' || new.version || '): ' else '📄 새 문서: ' end
      || case when (select team_id from public.documents where id = new.id) is not null then '🔒 ' else '' end || new.title,
    concat_ws(' · ', who, cname),
    'doc.html?id=' || new.id);
  return null;
end;
$$;

create or replace function public.push_on_mention()
returns trigger language plpgsql security definer set search_path = public as $$
declare d public.documents; who text; ids uuid[];
begin
  if position('@' in coalesce(new.body, '')) = 0 then return new; end if;
  select array_agg(p.id) into ids from public.profiles p
   where p.active and p.id <> new.user_id and length(p.name) > 0
     and position('@' || p.name in new.body) > 0
     and public.doc_visible_to(new.doc_id, p.id);
  if ids is null then return new; end if;
  select * into d from public.documents where id = new.doc_id;
  select name into who from public.profiles where id = new.user_id;
  perform public.notify_users(ids, '📣 ' || coalesce(who, '') || '님이 회원님을 언급: ' || coalesce(d.title, ''),
    left(new.body, 80), 'doc.html?id=' || new.doc_id);
  return new;
end;
$$;

create or replace function public.push_on_comment()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  d   public.documents;
  who text;
  ids uuid[];
  n   int := jsonb_array_length(coalesce(new.attachments, '[]'::jsonb));
begin
  select * into d from public.documents where id = new.doc_id;
  select name into who from public.profiles where id = new.user_id;
  select array_agg(distinct u) into ids from (
    select d.uploader_id as u
    -- 수정본(v1·v2…)은 코멘트가 이어지므로, 같은 묶음 문서의 참여자 모두에게
    union select c.user_id from public.comments c join public.documents g on g.id = c.doc_id
           where g.group_id = d.group_id or c.doc_id = new.doc_id
    union select s.approver_id from public.approval_steps s join public.documents g on g.id = s.doc_id
           where g.group_id = d.group_id or s.doc_id = new.doc_id
  ) x
  join public.profiles p on p.id = x.u and p.active
  where x.u <> new.user_id and public.doc_visible_to(new.doc_id, x.u);
  perform public.send_push(ids, '💬 ' || coalesce(who, '') || ': ' || coalesce(d.title, ''),
    concat_ws(' ', nullif(left(trim(new.body), 80), ''), case when n > 0 then '📎 첨부 ' || n || '개' end),
    'doc.html?id=' || new.doc_id);
  return new;
end;
$$;

-- '확인 요청 다시 보내기': 안 본 사람 중 그 문서를 볼 수 있는 사람에게만
do $do$ begin
  if to_regprocedure('public.notify_users(uuid[], text, text, text)') is null then return; end if;
  create or replace function public.nudge_doc(p_doc uuid, p_kind text)
  returns int language plpgsql security definer set search_path = public as $$
  declare
    d   public.documents;
    ids uuid[];
    u   uuid;
  begin
    select * into d from public.documents where id = p_doc for update;
    if not found or (d.uploader_id <> auth.uid() and not public.is_admin()) then
      raise exception '올린 사람이나 관리자만 요청할 수 있습니다';
    end if;
    if d.nudged_at > now() - interval '10 minutes' then
      raise exception '방금 요청했습니다. 10분 뒤에 다시 보낼 수 있습니다';
    end if;
    if p_kind = 'approvers' then
      select array_agg(approver_id) into ids from public.approval_steps where doc_id = p_doc and state = 'current';
      foreach u in array coalesce(ids, '{}') loop
        perform public.notify_users(array[u],
          case when (select title from public.profiles where id = u) = '변호사'
               then '⚖️ ' || public.honor(u) || ', 검토 부탁드립니다' else '⏰ ' || public.honor(u) || ', 컨펌 부탁드립니다' end,
          d.title || ' · ' || coalesce(public.honor(auth.uid()), '') || '이 기다리고 있습니다' || coalesce(' · 기한 ' || to_char(d.due_date, 'MM/DD'), ''),
          'doc.html?id=' || p_doc);
      end loop;
    else
      select array_agg(p.id) into ids from public.profiles p
       where p.active and p.id <> d.uploader_id and public.doc_visible_to(p_doc, p.id)
         and not exists (select 1 from public.document_views v where v.doc_id = p_doc and v.user_id = p.id);
      foreach u in array coalesce(ids, '{}') loop
        perform public.notify_users(array[u], '👀 ' || public.honor(u) || ', 확인 부탁드립니다',
          d.title || ' · ' || coalesce(public.honor(auth.uid()), '') || '의 요청', 'doc.html?id=' || p_doc);
      end loop;
    end if;
    update public.documents set nudged_at = now() where id = p_doc;
    return coalesce(array_length(ids, 1), 0);
  end;
  $$;
end $do$;

-- 목록 뷰(document_summary)는 d.* 라 새 컬럼(team_id)을 담으려면 다시 만든다 (008 정의 그대로)
drop view if exists public.document_summary;
create view public.document_summary with (security_invoker = true) as
select d.*,
       p.name as uploader_name,
       (select count(*) from public.document_views v where v.doc_id = d.id) as view_count,
       (select count(*) from public.comments c where c.doc_id = d.id) as comment_count,
       coalesce(
         (select s.approver_id from public.approval_steps s
           where s.doc_id = d.id and s.state = 'current' and s.approver_id = auth.uid() limit 1),
         (select s.approver_id from public.approval_steps s
           where s.doc_id = d.id and s.state = 'current' order by s.step_order limit 1)) as current_approver_id,
       c.name as case_name,
       not exists (select 1 from public.documents n where n.group_id = d.group_id and n.version > d.version) as is_latest
from public.documents d
join public.profiles p on p.id = d.uploader_id
left join public.cases c on c.id = d.case_id;
grant select on public.document_summary to authenticated;

-- 양식(기안서·지급품의서 등)·파일 1개 올리기에도 공개 범위를 (v2 + 팀). 새 문서 알림은 커밋 때라 팀이 반영된 뒤 나감
create or replace function public.create_document_v2t(
  p_title text, p_description text, p_file_path text, p_file_name text, p_file_type text, p_file_size bigint,
  p_approvers uuid[], p_case_id uuid, p_prev_doc_id uuid, p_kind text, p_form jsonb, p_team text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_doc uuid; v_team text := nullif(p_team, '');
begin
  if not public.team_ok(v_team) then raise exception '내 팀이나 전체 공개만 고를 수 있습니다'; end if;
  v_doc := public.create_document_v2(p_title, p_description, p_file_path, p_file_name, p_file_type, p_file_size,
                                     p_approvers, p_case_id, p_prev_doc_id, p_kind, p_form);
  update public.documents set team_id = v_team where id = v_doc;
  return v_doc;
end;
$$;
revoke all on function public.create_document_v2t(text, text, text, text, text, bigint, uuid[], uuid, uuid, text, jsonb, text) from public, anon;
grant execute on function public.create_document_v2t(text, text, text, text, text, bigint, uuid[], uuid, uuid, text, jsonb, text) to authenticated;
