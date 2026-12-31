// =====================================================================
// AI 가 부르는 우리 쪽 도구 (법령정보 · 공공데이터) + 링크 미리보기
//   키가 등록된 도구만 대화에 넣는다. 실패하면 오류 글을 돌려주고 AI 가 웹 검색으로 대신한다.
// =====================================================================

// ───────────── 조절판 ─────────────
/** 도구 결과 최대 글자 수 (너무 길면 잘라서 준다) */
const MAX_RESULT_CHARS = 40_000;
/** 바깥 서버 응답 대기 (밀리초) */
const FETCH_TIMEOUT_MS = 12_000;
// ─────────────────────────────────

export type ToolCfg = { law: boolean; data: boolean };
export type ToolKeys = { lawOc: string; dataKey: string; govSecret?: string };

/** 법정동 코드 목록 (인트라넷에 올려 둔 공개 자료). 처음 쓸 때 한 번 받아 둔다 */
const BDONG_URL = 'https://kingjin77-rgb.github.io/intranet/data/bdong.txt';
/** 주소 검색 결과 최대 줄 수 */
const ADDR_MAX = 15;
let bdong: Promise<{ code: string; name: string; parts: string[] }[]> | undefined;
const loadBdong = () => bdong ??= fetch(BDONG_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }).then((r) => { if (!r.ok) throw new Error('법정동 목록을 받지 못했습니다'); return r.text(); })
  .then((t) => t.split('\n').filter(Boolean).map((l) => { const i = l.indexOf('\t'); const name = l.slice(i + 1); return { code: l.slice(0, i), name, parts: name.split(' ') }; }))
  .catch((e) => { bdong = undefined; throw e; });
/** gov.html 과 같은 맞춤법: 조각이 주소 마디와 차례대로 맞고, 마지막 조각은 마지막 마디여야 한다 */
export function matchDongs(list: { code: string; name: string; parts: string[] }[], text: string) {
  const hit = (part: string, tok: string) => part === tok || (part.startsWith(tok) && part.length - tok.length <= 3);
  const toks = text.trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return [];
  return list.filter((d) => {
    if (!hit(d.parts[d.parts.length - 1], toks[toks.length - 1])) return false;
    let i = 0;
    for (const t of toks.slice(0, -1)) { while (i < d.parts.length - 1 && !hit(d.parts[i], t)) i++; if (i >= d.parts.length - 1) return false; i++; }
    return true;
  });
}

const clip = (s: string) => (s.length > MAX_RESULT_CHARS ? s.slice(0, MAX_RESULT_CHARS) + '\n…(길어서 잘림)' : s);

async function getText(url: string): Promise<string> {
  // 연결 오류 글에는 주소(키 포함)가 들어갈 수 있어 그대로 내보내지 않는다
  let res: Response, text: string;
  try { res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json, text/xml, */*' } }); text = await res.text(); }
  catch { throw new Error('바깥 서버에 연결하지 못했습니다'); }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

/** 대화에 넣을 도구 정의. cfg 는 대화를 만들 때 정해져 끝까지 같다(도구 목록이 바뀌면 대화가 끊긴다) */
export function toolDefs(cfg: ToolCfg) {
  const defs: Record<string, unknown>[] = [];
  if (cfg.law) {
    defs.push({
      name: 'law_search',
      description: '국가법령정보센터(law.go.kr)에서 법령·판례·법령해석례·행정규칙을 검색한다. 결과의 일련번호(MST 또는 ID)를 law_get 에 넘겨 원문을 읽는다. 조문 번호를 답에 쓰기 전에 원문을 확인할 때 쓴다.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '검색어. 예: 도시 및 주거환경정비법, 지체상금 분양' },
          target: { type: 'string', enum: ['law', 'prec', 'expc', 'admrul'], description: 'law=법령, prec=판례, expc=법령해석례, admrul=행정규칙(고시·훈령)' },
        },
        required: ['query', 'target'],
      },
    });
    defs.push({
      name: 'law_get',
      description: '국가법령정보센터에서 법령·판례·해석례 원문을 가져온다. law_search 결과의 번호를 넣는다. 법령은 jo 로 조문 하나만 받을 수 있다.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: ['law', 'prec', 'expc', 'admrul'] },
          id: { type: 'string', description: 'law_search 결과의 법령일련번호(MST) 또는 판례·해석례 일련번호(ID)' },
          jo: { type: 'string', description: '법령 조문 번호 6자리(조 4자리 + 가지번호 2자리). 예: 제54조 → 005400, 제10조의2 → 001002. 생략하면 전문.' },
        },
        required: ['target', 'id'],
      },
    });
  }
  if (cfg.data) {
    defs.push({
      name: 'addr_code',
      description: '주소(시군구·읍면동 이름)를 법정동 코드로 바꾼다. 실거래가(apt_trades 의 lawd_cd = 코드 앞 5자리), 건축물대장(시군구코드 = 앞 5자리, 법정동코드 = 뒤 5자리), 토지(land_info)를 조회하기 전에 코드를 모르면 먼저 부른다. 코드를 짐작해서 쓰지 않는다.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: { query: { type: 'string', description: '구·동 이름. 예: 강남구 개포동, 분당구 정자동, 남양주시 (번지는 넣지 않는다)' } },
        required: ['query'],
      },
    });
    defs.push({
      name: 'land_info',
      description: '필지 하나의 토지 특성(지목·면적·용도지역·이용상황·도로접면)과 연도별 개별공시지가(원/㎡)를 국토교통부 자료(브이월드)에서 받는다. 소유자 정보는 없다.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          bdong_code: { type: 'string', description: '법정동 코드 10자리 (addr_code 결과)' },
          bun: { type: 'string', description: '본번. 예: 12' },
          ji: { type: 'string', description: '부번. 없으면 0' },
          san: { type: 'boolean', description: '산 번지이면 true' },
        },
        required: ['bdong_code', 'bun'],
      },
    });
    defs.push({
      name: 'apt_trades',
      description: '국토교통부 아파트 매매 실거래가(공공데이터포털). 시군구와 계약 연월로 그 달의 거래 목록을 받는다.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          lawd_cd: { type: 'string', description: '법정동 시군구 코드 앞 5자리. 예: 서울 강남구 11680, 남양주시 41360' },
          deal_ymd: { type: 'string', description: '계약 연월 6자리. 예: 202611' },
        },
        required: ['lawd_cd', 'deal_ymd'],
      },
    });
    defs.push({
      name: 'apt_subscriptions',
      description: '청약홈 아파트 분양정보(공공데이터포털). 단지 이름이나 지역으로 입주자모집공고 일정·세대수·사업주체·시공사를 찾는다.',
      eager_input_streaming: true,
      input_schema: {
        type: 'object',
        properties: {
          house_name: { type: 'string', description: '단지 이름의 일부. 예: 호반써밋' },
          region: { type: 'string', description: '공급 지역명. 예: 서울, 경기, 인천' },
          from_date: { type: 'string', description: '모집공고일이 이 날짜 이후(YYYY-MM-DD)' },
        },
        required: [],
      },
    });
  }
  return defs;
}

const str = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);

/** 도구 실행. 입력은 AI 가 만든 값이라 형식을 다시 확인한다. 실패는 throw */
export async function runTool(name: string, input: Record<string, unknown>, keys: ToolKeys): Promise<string> {
  if (name === 'law_search' || name === 'law_get') {
    const target = str(input.target, 10);
    if (!target || !['law', 'prec', 'expc', 'admrul'].includes(target)) throw new Error('target 은 law·prec·expc·admrul 중 하나');
    const base = 'https://www.law.go.kr/DRF/';
    if (name === 'law_search') {
      const query = str(input.query);
      if (!query) throw new Error('query 가 필요합니다');
      const u = new URL(base + 'lawSearch.do');
      u.search = new URLSearchParams({ OC: keys.lawOc, target, type: 'JSON', query, display: '15' }).toString();
      return clip(await getText(u.toString()));
    }
    const id = str(input.id, 30);
    if (!id || !/^\d+$/.test(id)) throw new Error('id 는 숫자여야 합니다');
    const u = new URL(base + 'lawService.do');
    const p: Record<string, string> = { OC: keys.lawOc, target, type: 'JSON' };
    if (target === 'law') p.MST = id; else p.ID = id;
    const jo = str(input.jo, 6);
    if (jo) { if (!/^\d{6}$/.test(jo)) throw new Error('jo 는 숫자 6자리'); p.JO = jo; }
    u.search = new URLSearchParams(p).toString();
    return clip(await getText(u.toString()));
  }
  if (name === 'addr_code') {
    const query = str(input.query, 60);
    if (!query) throw new Error('query 가 필요합니다');
    const found = matchDongs(await loadBdong(), query.replace(/\s*(산\s*)?\d[\d-]*\s*(번지)?$/, ''));
    if (!found.length) return '그런 동(지역)을 찾지 못했습니다. "구 이름 + 동 이름"으로 다시 찾아 보세요.';
    return `${found.length}곳${found.length > ADDR_MAX ? ` (앞의 ${ADDR_MAX}곳만. 구 이름을 함께 넣어 좁히세요)` : ''}\n` + found.slice(0, ADDR_MAX).map((d) => `${d.code}\t${d.name}`).join('\n')
      + (found.length > 1 ? '\n같은 이름이 여러 곳이면 어느 곳인지 사용자에게 물어보세요.' : '');
  }
  if (name === 'land_info') {
    const code = str(input.bdong_code, 10), bun = String(input.bun ?? '').trim(), ji = String(input.ji ?? '0').trim() || '0';
    if (!code || !/^\d{10}$/.test(code)) throw new Error('bdong_code 는 숫자 10자리');
    if (!/^\d{1,4}$/.test(bun) || !/^\d{1,4}$/.test(ji)) throw new Error('bun·ji 는 숫자 1~4자리');
    if (!keys.govSecret) throw new Error('토지 조회를 쓸 수 없습니다');
    // 브이월드는 국내에서만 받아 주므로, 서울 지역에서 도는 행정정보 함수(gov)에 맡긴다
    let res: Response, text: string;
    try {
      res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/gov`, { method: 'POST', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 2),
        headers: { 'content-type': 'application/json', 'x-push-secret': keys.govSecret, 'x-region': 'ap-northeast-2' },
        body: JSON.stringify({ action: 'land', pnu: code + (input.san === true ? '2' : '1') + bun.padStart(4, '0') + ji.padStart(4, '0') }) });
      text = await res.text();
    } catch { throw new Error('토지 자료 서버에 연결하지 못했습니다'); }
    if (!res.ok) throw new Error(text.slice(0, 200));
    return clip(text);
  }
  if (name === 'apt_trades') {
    const lawd = str(input.lawd_cd, 5), ymd = str(input.deal_ymd, 6);
    if (!lawd || !/^\d{5}$/.test(lawd)) throw new Error('lawd_cd 는 숫자 5자리');
    if (!ymd || !/^\d{6}$/.test(ymd)) throw new Error('deal_ymd 는 숫자 6자리(YYYYMM)');
    // serviceKey 는 포털이 준 값(이미 인코딩된 것일 수 있음)을 그대로 붙인다
    const key = /%[0-9A-Fa-f]{2}/.test(keys.dataKey) ? keys.dataKey : encodeURIComponent(keys.dataKey);
    const url = `https://apis.data.go.kr/1613000/RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev?serviceKey=${key}&LAWD_CD=${lawd}&DEAL_YMD=${ymd}&pageNo=1&numOfRows=200`;
    return clip(await getText(url));
  }
  if (name === 'apt_subscriptions') {
    const key = /%[0-9A-Fa-f]{2}/.test(keys.dataKey) ? keys.dataKey : encodeURIComponent(keys.dataKey);
    const q = new URLSearchParams({ page: '1', perPage: '20' });
    const nm = str(input.house_name, 60), region = str(input.region, 20), from = str(input.from_date, 10);
    if (nm) q.set('cond[HOUSE_NM::LIKE]', nm);
    if (region) q.set('cond[SUBSCRPT_AREA_CODE_NM::EQ]', region);
    if (from) { if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error('from_date 는 YYYY-MM-DD'); q.set('cond[RCRIT_PBLANC_DE::GTE]', from); }
    const url = `https://api.odcloud.kr/api/ApplyhomeInfoDetailSvc/v1/getAPTLttotPblancDetail?${q.toString()}&serviceKey=${key}`;
    return clip(await getText(url));
  }
  throw new Error(`모르는 도구: ${name}`);
}

/** 화면에 보여 줄 진행 문구 */
export function toolLabel(name: string): string {
  if (name === 'web_search') return '🔎 웹 검색 중…';
  if (name === 'web_fetch') return '🌐 웹 문서 읽는 중…';
  if (name === 'law_search') return '📚 법령·판례 검색 중…';
  if (name === 'law_get') return '📖 법령 원문 읽는 중…';
  if (name === 'jl_search') return '사내 자료 찾는 중…';
  if (name === 'jl_read') return '사내 자료 읽는 중…';
  if (name === 'jl_agenda') return '내 업무 현황 보는 중…';
  if (name === 'addr_code') return '📍 주소 코드 찾는 중…';
  if (name === 'land_info') return '🗺️ 토지·공시지가 조회 중…';
  if (name === 'apt_trades') return '🏠 실거래가 조회 중…';
  if (name === 'apt_subscriptions') return '🏗️ 청약 공고 조회 중…';
  if (/bldg|건축|building/i.test(name)) return '🏢 건축물대장 조회 중…';
  return '📊 공시(DART) 조회 중…';
}

// ---------------------------------------------------------------------
// 링크 미리보기 (자료실 "링크 올리기"): 그 주소의 제목·대표 그림·사이트 이름을 읽는다
// ---------------------------------------------------------------------
const PRIVATE_V4 = [/^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./];
function blockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return PRIVATE_V4.some(r => r.test(h));
  if (h.includes(':')) return true;            // IPv6 직접 주소는 받지 않는다
  if (!h.includes('.')) return true;           // 점 없는 내부 이름
  return false;
}
async function safeUrl(raw: string): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('주소 형식이 올바르지 않습니다'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('http·https 주소만 올릴 수 있습니다');
  if (u.username || u.password) throw new Error('아이디·비밀번호가 든 주소는 올릴 수 없습니다');
  if (blockedHost(u.hostname)) throw new Error('내부망 주소는 올릴 수 없습니다');
  try {
    const ips = await Deno.resolveDns(u.hostname, 'A');
    if (ips.some(ip => PRIVATE_V4.some(r => r.test(ip)))) throw new Error('내부망 주소는 올릴 수 없습니다');
  } catch (e) {
    if (e instanceof Error && e.message.includes('내부망')) throw e;   // 이름 풀이 실패는 넘어간다(가져올 때 실패함)
  }
  return u;
}
const decodeEntities = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
function meta(html: string, keys: string[]): string {
  for (const k of keys) {
    const a = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]*content=["']([^"']*)["']`, 'i'))
      || html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${k}["']`, 'i'));
    if (a && a[1].trim()) return decodeEntities(a[1].trim());
  }
  return '';
}

export async function linkPreview(raw: string): Promise<{ url: string; title: string; description: string; image: string; site: string }> {
  let u = await safeUrl(raw);
  let res: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    res = await fetch(u.toString(), {
      redirect: 'manual', signal: AbortSignal.timeout(6000),
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; link-preview)', accept: 'text/html,application/xhtml+xml', 'accept-language': 'ko,en;q=0.8' },
    });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) { await res.body?.cancel(); u = await safeUrl(new URL(loc, u).toString()); continue; }
    break;
  }
  const out = { url: u.toString(), title: '', description: '', image: '', site: u.hostname.replace(/^www\./, '') };
  if (!res || !res.ok || !/html/i.test(res.headers.get('content-type') ?? '')) { await res?.body?.cancel(); return out; }
  // 앞 512KB 만 읽는다 (제목·og 태그는 머리에 있다)
  const reader = res.body!.getReader(); const chunks: Uint8Array[] = []; let n = 0;
  while (n < 512_000) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); n += value.length; }
  await reader.cancel().catch(() => {});
  const buf = new Uint8Array(n); let o = 0; for (const c of chunks) { buf.set(c.subarray(0, Math.min(c.length, n - o)), o); o += c.length; if (o >= n) break; }
  const cs = (res.headers.get('content-type') ?? '').match(/charset=([\w-]+)/i)?.[1] || (new TextDecoder('latin1').decode(buf.subarray(0, 2048)).match(/charset=["']?([\w-]+)/i)?.[1]) || 'utf-8';
  let html: string;
  try { html = new TextDecoder(cs).decode(buf); } catch { html = new TextDecoder().decode(buf); }
  out.title = (meta(html, ['og:title', 'twitter:title']) || decodeEntities((html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? '').trim())).slice(0, 200);
  out.description = meta(html, ['og:description', 'description', 'twitter:description']).slice(0, 300);
  out.site = (meta(html, ['og:site_name']) || out.site).slice(0, 60);
  const img = meta(html, ['og:image', 'twitter:image']);
  if (img) { try { const iu = new URL(img, u); if (iu.protocol === 'https:' && !blockedHost(iu.hostname)) out.image = iu.toString().slice(0, 500); } catch { /* 그림 주소가 이상하면 없이 */ } }
  return out;
}
