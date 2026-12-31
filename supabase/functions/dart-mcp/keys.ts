/**
 * 키 읽기. 먼저 호스팅 화면의 Secrets 를 보고, 없으면 DB 의 ai_keys 표(서버 전용)에서 읽는다.
 * 인트라넷 관리자가 키를 한 곳(ai_keys)에만 넣어도 이 커넥터가 같이 쓰게 하려는 것.
 */
const ALIAS: Record<string, string> = { BLDG_API_KEY: "DATA_GO_KR_KEY" };
/** DB 에서 읽은 값을 다시 읽기 전까지 두는 시간(밀리초) */
const KEEP_MS = 60_000;
const db = new Map<string, string>();
let loadedAt = 0;
const raw = (name: string): string => (globalThis as any).Deno?.env.get(name) ?? "";

export const env = (name: string): string => raw(name) || db.get(ALIAS[name] ?? name) || "";

/** 요청을 처리하기 전에 한 번 부른다. 실패해도 조용히 넘어간다(Secrets 만으로 동작). */
export async function loadDbKeys(): Promise<void> {
  if (Date.now() - loadedAt < KEEP_MS) return;
  const base = raw("SUPABASE_URL"), role = raw("SUPABASE_SERVICE_ROLE_KEY");
  if (!base || !role) return;
  try {
    const res = await fetch(`${base}/rest/v1/ai_keys?select=name,value`, { headers: { apikey: role, authorization: `Bearer ${role}` }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const rows = (await res.json()) as { name: string; value: string }[];
    db.clear();
    for (const r of rows) if (r?.name && r?.value) db.set(r.name, r.value);
    loadedAt = Date.now();
  } catch { /* Secrets 만으로 계속 */ }
}
