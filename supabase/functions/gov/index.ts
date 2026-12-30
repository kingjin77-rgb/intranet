// =====================================================================
// 행정정보 조회 서버 함수 (Supabase Edge Function, 배포 이름: gov)
//   인트라넷 gov.html 이 부른다. 공공 API 를 대신 불러 결과를 표로 쓸 수 있게 정리해 준다.
//
//   하는 일
//     status   : 어떤 조회가 켜져 있는지 (키가 있는 것만 켜진다)
//     law      : 국가법령정보센터에서 법령·판례·법령해석례 검색
//     prec     : 판례 한 건의 판시사항·판결요지
//
//   키는 DB 의 ai_keys 표(서버 전용)에서 읽는다. 키 값은 화면으로 내보내지 않는다.
//   로그인 확인은 함수 안에서 한다 (verify_jwt=false 로 배포).
//   ※ 건축물대장·실거래가·토지는 공공데이터포털 키(DATA_GO_KR_KEY)가 들어오면 이어서 붙인다.
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2.117.3';

// ───────────── 조절판 ─────────────
/** 바깥 서버 응답 대기 (밀리초) */
const FETCH_TIMEOUT_MS = 12_000;
/** 검색 결과 수 */
const LAW_ROWS = 20;
/** 판례 본문 한 항목 최대 글자 수 */
const MAX_PART_CHARS = 6000;
// ─────────────────────────────────

const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  'access-control-allow-methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' } });

async function loadKeys() {
  const { data } = await sb.from('ai_keys').select('name,value');
  const m = new Map<string, string>((data ?? []).map((r: { name: string; value: string }) => [r.name, r.value]));
  return { lawOc: m.get('LAW_OC') || Deno.env.get('LAW_OC') || '', dataKey: m.get('DATA_GO_KR_KEY') || Deno.env.get('BLDG_API_KEY') || '' };
}

/** 로그인한 재직 직원인지 확인. 시험 호출은 서버 비밀값(x-push-secret)으로도 받는다 */
async function allowed(req: Request): Promise<boolean> {
  const secret = req.headers.get('x-push-secret');
  if (secret) {
    const { data } = await sb.from('push_config').select('secret').eq('id', 1).maybeSingle();
    return !!data?.secret && data.secret === secret;
  }
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return false;
  const { data, error } = await sb.auth.getUser(token);
  if (error || !data?.user) return false;
  const { data: p } = await sb.from('profiles').select('active').eq('id', data.user.id).maybeSingle();
  return !!p?.active;
}

async function getJson(url: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
  const text = await res.text();
  if (!res.ok) throw new Error(`바깥 서버가 ${res.status} 로 답했습니다`);
  try { return JSON.parse(text); } catch { throw new Error('바깥 서버가 알 수 없는 형식으로 답했습니다'); }
}
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v as Record<string, unknown>] : []);
const txt = (v: unknown, n = 300) => String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
/** 판례 본문: <br/> 은 줄바꿈으로, 나머지 태그는 지운다 */
const body = (v: unknown) => String(v ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_PART_CHARS);
const ymd = (v: unknown) => { const s = String(v ?? '').replace(/\D/g, ''); return s.length === 8 ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6)}` : String(v ?? ''); };

/** 검색 결과를 화면에서 쓰기 좋은 모양으로 정리한다 */
export function shapeLaw(target: string, j: Record<string, unknown>) {
  if (target === 'law') {
    const root = (j.LawSearch ?? {}) as Record<string, unknown>;
    return { total: Number(root.totalCnt ?? 0), rows: arr(root.law).map((r) => ({
      id: txt(r['법령일련번호'], 20), title: txt(r['법령명한글']), sub: [txt(r['법령구분명'], 30), txt(r['소관부처명'], 40)].filter(Boolean).join(' · '),
      date: ymd(r['시행일자']), link: `https://www.law.go.kr/법령/${encodeURIComponent(txt(r['법령명한글']).replace(/\s/g, ''))}` })) };
  }
  if (target === 'prec') {
    const root = (j.PrecSearch ?? {}) as Record<string, unknown>;
    return { total: Number(root.totalCnt ?? 0), rows: arr(root.prec).map((r) => ({
      id: txt(r['판례일련번호'], 20), title: txt(r['사건명']), sub: [txt(r['법원명'], 30), txt(r['사건번호'], 60), txt(r['판결유형'], 20)].filter(Boolean).join(' · '),
      date: ymd(r['선고일자']), link: `https://www.law.go.kr/precInfo.do?precSeq=${encodeURIComponent(txt(r['판례일련번호'], 20))}` })) };
  }
  const root = (j.Expc ?? {}) as Record<string, unknown>;
  return { total: Number(root.totalCnt ?? 0), rows: arr(root.expc).map((r) => ({
    id: txt(r['법령해석례일련번호'], 20), title: txt(r['안건명']), sub: [txt(r['회신기관명'], 40), txt(r['안건번호'], 40)].filter(Boolean).join(' · '),
    date: ymd(r['회신일자']), link: `https://www.law.go.kr/expcInfo.do?expcSeq=${encodeURIComponent(txt(r['법령해석례일련번호'], 20))}` })) };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!(await allowed(req))) return json({ error: '로그인이 필요합니다' }, 401);
  const b = await req.json().catch(() => ({}));
  const keys = await loadKeys();
  try {
    if (b.action === 'status') return json({ law: !!keys.lawOc, data: !!keys.dataKey });
    if (b.action === 'law') {
      if (!keys.lawOc) return json({ error: '국가법령정보 키가 없습니다' }, 400);
      const target = ['law', 'prec', 'expc'].includes(b.target) ? b.target : 'prec';
      const query = txt(b.query, 100);
      if (query.length < 2) return json({ error: '검색어를 두 글자 이상 넣어 주세요' }, 400);
      const u = new URL('https://www.law.go.kr/DRF/lawSearch.do');
      u.search = new URLSearchParams({ OC: keys.lawOc, target, type: 'JSON', query, display: String(LAW_ROWS) }).toString();
      return json({ target, query, ...shapeLaw(target, await getJson(u.toString())) });
    }
    if (b.action === 'prec') {
      if (!keys.lawOc) return json({ error: '국가법령정보 키가 없습니다' }, 400);
      const id = String(b.id ?? '');
      if (!/^\d{1,12}$/.test(id)) return json({ error: '번호가 올바르지 않습니다' }, 400);
      const u = new URL('https://www.law.go.kr/DRF/lawService.do');
      u.search = new URLSearchParams({ OC: keys.lawOc, target: 'prec', type: 'JSON', ID: id }).toString();
      const p = ((await getJson(u.toString())).PrecService ?? {}) as Record<string, unknown>;
      return json({ id, title: txt(p['사건명']), no: txt(p['사건번호'], 80), court: txt(p['법원명'], 40), date: ymd(p['선고일자']),
        issue: body(p['판시사항']), summary: body(p['판결요지']), refs: body(p['참조조문']), cases: body(p['참조판례']), text: body(p['판례내용']) });
    }
    return json({ error: '모르는 요청입니다' }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || '조회하지 못했습니다' }, 502);
  }
});
