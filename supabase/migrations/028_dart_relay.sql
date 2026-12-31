-- 028: 공시(DART) 호출 중계
--   DART 서버는 서버 함수(Edge Function)의 보안 연결 방식을 받아 주지 않아, DB 가 대신 부른다.
--   인증키는 DB 안(ai_keys)에서만 붙이고, 결과만 돌려준다. 서버 전용(service_role)만 부를 수 있다.
create extension if not exists http with schema extensions;

create or replace function public.dart_relay(p_path text, p_params jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  k text;
  q text := '';
  kv record;
  r record;
begin
  if p_path is null or p_path !~ '^[A-Za-z0-9]{1,40}\.(json|xml)$' then
    return jsonb_build_object('status', 0, 'error', 'BAD_PATH');
  end if;
  select value into k from public.ai_keys where name = 'DART_API_KEY';
  if k is null or k = '' then
    return jsonb_build_object('status', 0, 'error', 'NO_KEY');
  end if;
  for kv in select key, value from jsonb_each_text(coalesce(p_params, '{}'::jsonb)) loop
    if kv.key ~ '^[a-z_]{1,30}$' and kv.key <> 'crtfc_key' and kv.value is not null then
      q := q || '&' || kv.key || '=' || extensions.urlencode(kv.value);
    end if;
  end loop;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '25');
  select status, content_type, content into r
    from extensions.http_get('https://opendart.fss.or.kr/api/' || p_path || '?crtfc_key=' || extensions.urlencode(k) || q);
  return jsonb_build_object('status', r.status, 'type', r.content_type,
    'b64', translate(encode(extensions.text_to_bytea(r.content), 'base64'), E'\n', ''));
exception when others then
  -- 오류 글에는 주소(키 포함)가 들어갈 수 있어 내보내지 않는다
  return jsonb_build_object('status', 0, 'error', 'NETWORK');
end $$;

revoke all on function public.dart_relay(text, jsonb) from public, anon, authenticated;
grant execute on function public.dart_relay(text, jsonb) to service_role;
