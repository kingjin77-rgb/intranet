-- =====================================================================
-- v6.7 채팅 2단계 인증 (원하는 사람만 · 무료 OTP 앱 · 채팅에만)
--   OTP 를 켠 사람의 채팅은 'OTP 확인된 로그인(aal2)'일 때만 DB 가 내어 준다
--   SQL Editor 에 통째로 붙여넣고 Run (013 다음, 여러 번 실행해도 안전)
-- =====================================================================

-- OTP 를 켰는지 (확인 완료된 인증 앱이 있는지)
create or replace function public.has_otp(p_user uuid default auth.uid())
returns boolean language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from auth.mfa_factors f where f.user_id = p_user and f.status = 'verified');
$$;
revoke all on function public.has_otp(uuid) from public, anon, authenticated;

-- 채팅을 볼 수 있는 로그인 상태인지: OTP 를 안 켰으면 그대로, 켰으면 OTP 로 확인된 로그인만
create or replace function public.chat_mfa_ok()
returns boolean language sql stable security definer set search_path = public as $$
  select not public.has_otp(auth.uid()) or coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;
revoke all on function public.chat_mfa_ok() from public, anon;
grant execute on function public.chat_mfa_ok() to authenticated;

-- 채팅의 모든 읽기·쓰기 정책이 이 함수를 거친다
create or replace function public.chat_can_access(p_room uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_member() and public.chat_mfa_ok() and exists (
    select 1 from public.chat_rooms r where r.id = p_room
      and (r.kind = 'all' or exists (select 1 from public.chat_members m where m.room_id = r.id and m.user_id = auth.uid())));
$$;

-- 채팅 알림: OTP 를 켠 사람의 잠금화면에는 내용 없이 '새 메시지'만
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
