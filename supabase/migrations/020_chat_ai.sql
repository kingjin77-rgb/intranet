-- 020: 채팅방 @AI
-- 채팅방에서 "@AI 질문"이라고 쓰면 서버 함수(ai)가 그 방에 답을 남긴다.
-- 답 메시지는 ai = true 로 표시한다. 이 표시는 서버 함수만 달 수 있다.

alter table public.chat_messages add column if not exists ai boolean not null default false;

-- 일반 사용자는 AI 표시를 단 메시지를 직접 넣을 수 없다
drop policy if exists chat_messages_insert on public.chat_messages;
create policy chat_messages_insert on public.chat_messages for insert to authenticated
  with check (user_id = auth.uid() and deleted_at is null and not ai and public.chat_can_access(room_id));

-- 수정은 '삭제 처리'만. AI 표시는 나중에 바꿀 수 없다.
create or replace function public.chat_messages_check()
returns trigger language plpgsql as $$
declare f jsonb;
begin
  if tg_op = 'UPDATE' then
    if new.deleted_at is null or new.room_id <> old.room_id or new.created_at <> old.created_at or new.ai is distinct from old.ai then
      raise exception '메시지는 삭제만 할 수 있습니다';
    end if;
    new.body := '';
    new.attachments := '[]'::jsonb;
    return new;
  end if;
  if jsonb_typeof(new.attachments) <> 'array' or jsonb_array_length(new.attachments) > 5 then
    raise exception '첨부파일은 5개까지 가능합니다';
  end if;
  for f in select * from jsonb_array_elements(new.attachments) loop
    if coalesce(f ->> 'path', '') not like new.user_id::text || '/%' or coalesce(f ->> 'name', '') = '' then
      raise exception '잘못된 첨부파일입니다';
    end if;
  end loop;
  new.created_at := now();
  return new;
end;
$$;

-- 새 메시지 알림: AI 답은 "AI 도우미" 이름으로, 질문한 사람에게도 알린다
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
  -- 보낸 사람은 읽은 것으로 (AI 답은 질문한 사람도 아직 안 읽은 것)
  if not new.ai then
    insert into public.chat_members (room_id, user_id, last_read_at) values (new.room_id, new.user_id, new.created_at)
    on conflict (room_id, user_id) do update set last_read_at = excluded.last_read_at;
  end if;

  if to_regprocedure('public.send_push(uuid[], text, text, text)') is null then return new; end if;
  if new.ai then who := 'AI 도우미'; else select name into who from public.profiles where id = new.user_id; end if;
  if r.kind = 'all' then
    select array_agg(id) into ids from public.profiles where active and (new.ai or id <> new.user_id);
  elsif r.kind = 'team' then
    select array_agg(id) into ids from public.profiles where active and (new.ai or id <> new.user_id) and (role = 'admin' or team_id = r.team_id);
  else
    select array_agg(m.user_id) into ids from public.chat_members m
      join public.profiles p on p.id = m.user_id and p.active
     where m.room_id = new.room_id and (new.ai or m.user_id <> new.user_id);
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

-- 안 읽은 수: AI 답은 질문한 사람에게도 새 메시지로 센다
create or replace function public.chat_unread()
returns table (room_id uuid, unread integer) language sql stable security definer set search_path = public as $$
  select r.id, (select count(*)::int from public.chat_messages m
                 where m.room_id = r.id and (m.ai or m.user_id <> auth.uid()) and m.deleted_at is null
                   and m.created_at > coalesce(cm.last_read_at, greatest(r.created_at, pr.created_at)))
  from public.chat_rooms r
  join public.profiles pr on pr.id = auth.uid() and pr.active
  left join public.chat_members cm on cm.room_id = r.id and cm.user_id = auth.uid()
  where r.kind = 'all' or cm.user_id is not null
     or (r.kind = 'team' and (pr.role = 'admin' or r.team_id = pr.team_id));
$$;

notify pgrst, 'reload schema';
