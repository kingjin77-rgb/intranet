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
//   bldg  : 건축물대장 (총괄표제부 + 동별 표제부)  /  trade : 아파트 매매·전월세 실거래가 (한 달 치)
//   land  : 토지 특성 + 개별공시지가 (브이월드). 브이월드는 국내에서만 받아 주므로 서울 지역으로 넘겨서 부른다.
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
  return { lawOc: m.get('LAW_OC') || Deno.env.get('LAW_OC') || '', dataKey: m.get('DATA_GO_KR_KEY') || Deno.env.get('BLDG_API_KEY') || '',
    vworld: m.get('VWORLD_API_KEY') || Deno.env.get('VWORLD_API_KEY') || '' };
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
  let res: Response, text: string;
  try { res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } }); text = await res.text(); }
  catch { throw new Error('바깥 서버에 연결하지 못했습니다. 잠시 뒤 다시 해 주세요'); }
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

// ───────────── 공공데이터포털 (건축물대장 · 아파트 실거래가) ─────────────
const DATA_BASE = 'https://apis.data.go.kr/1613000';
const BLDG_ROWS = 100;        // 건축물대장 표제부(동) 최대 줄 수
const TRADE_PAGE = 1000;      // 실거래가 한 번에 받는 줄 수
const TRADE_MAX_PAGES = 3;    // 한 달 치를 최대 몇 번 나눠 받을지
const TRADE_SHOW = 300;       // 화면에 내려 주는 최대 줄 수

/** 공공데이터포털 호출. 키는 주소에만 붙고 오류 글에는 넣지 않는다 */
async function dataGet(path: string, key: string, params: Record<string, string>) {
  const u = new URL(`${DATA_BASE}/${path}`);
  u.search = new URLSearchParams({ ...params, _type: 'json', serviceKey: key }).toString();
  // 연결 오류 글에는 주소(키 포함)가 들어갈 수 있어 그대로 내보내지 않는다
  let res: Response, text: string;
  try { res = await fetch(u.toString(), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } }); text = await res.text(); }
  catch { throw new Error('공공데이터포털에 연결하지 못했습니다. 잠시 뒤 다시 해 주세요'); }
  let j: Record<string, unknown>;
  try { j = JSON.parse(text); } catch {
    if (/SERVICE_KEY_IS_NOT_REGISTERED|등록되지 않은/.test(text)) throw new Error('이 자료는 공공데이터포털에서 활용신청이 되어 있지 않습니다');
    if (/LIMITED_NUMBER_OF_SERVICE_REQUESTS|초과/.test(text)) throw new Error('오늘 조회 한도를 넘었습니다. 내일 다시 해 주세요');
    throw new Error(`공공데이터포털이 답하지 못했습니다 (${res.status})`);
  }
  const r = (j.response ?? {}) as Record<string, unknown>;
  const head = (r.header ?? {}) as Record<string, unknown>, bodyPart = (r.body ?? {}) as Record<string, unknown>;
  if (!/^0+$/.test(String(head.resultCode ?? ''))) throw new Error(`공공데이터포털: ${txt(head.resultMsg, 80) || '조회하지 못했습니다'}`);
  const items = bodyPart.items && typeof bodyPart.items === 'object' ? (bodyPart.items as Record<string, unknown>).item : [];
  return { rows: arr(items), total: Number(bodyPart.totalCount ?? 0) };
}
const num = (v: unknown) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
const pad2 = (v: unknown) => String(v ?? '').padStart(2, '0');

export function shapeBldg(recap: Record<string, unknown>[], titles: Record<string, unknown>[]) {
  const r = recap[0];
  return {
    recap: r ? { name: txt(r.bldNm, 80), addr: txt(r.platPlc, 120), road: txt(r.newPlatPlc, 120), platArea: num(r.platArea), archArea: num(r.archArea), totArea: num(r.totArea),
      bcRat: num(r.bcRat), vlRat: num(r.vlRat), purpose: txt(r.mainPurpsCdNm, 40), etc: txt(r.etcPurps, 80), hhld: num(r.hhldCnt), bldCnt: num(r.mainBldCnt), atchCnt: num(r.atchBldCnt),
      parking: num(r.totPkngCnt), useApr: ymd(txt(r.useAprDay, 10)) } : null,
    titles: titles.map((t) => ({ name: txt(t.bldNm, 80), dong: txt(t.dongNm, 40), kind: txt(t.mainAtchGbCdNm, 20), addr: txt(t.platPlc, 120), road: txt(t.newPlatPlc, 120),
      struct: txt(t.strctCdNm, 40), roof: txt(t.roofCdNm, 30), purpose: txt(t.mainPurpsCdNm, 40), etc: txt(t.etcPurps, 80), hhld: num(t.hhldCnt), up: num(t.grndFlrCnt), down: num(t.ugrndFlrCnt),
      platArea: num(t.platArea), archArea: num(t.archArea), totArea: num(t.totArea), bcRat: num(t.bcRat), vlRat: num(t.vlRat), height: num(t.heit),
      elev: num(t.rideUseElvtCnt) + num(t.emgenUseElvtCnt), useApr: ymd(txt(t.useAprDay, 10)), permit: ymd(txt(t.pmsDay, 10)), quake: txt(t.rserthqkDsgnApplyYn, 2) === '1' })),
  };
}
export function shapeTrade(kind: string, rows: Record<string, unknown>[]) {
  return rows.map((r) => ({
    name: txt(r.aptNm, 80), dong: txt(r.umdNm, 40), jibun: txt(r.jibun, 20), area: num(r.excluUseAr), floor: num(r.floor), built: num(r.buildYear),
    date: `${txt(r.dealYear, 4)}.${pad2(txt(r.dealMonth, 2))}.${pad2(txt(r.dealDay, 2))}`,
    ...(kind === 'rent' ? { deposit: num(r.deposit), monthly: num(r.monthlyRent), contract: txt(r.contractType, 10), term: txt(r.contractTerm, 20) }
      : { amount: num(r.dealAmount), how: txt(r.dealingGbn, 10), canceled: !!txt(r.cdealDay, 10) }),
  }));
}

// ───────────── 브이월드 (토지 특성 · 개별공시지가) ─────────────
const VW_BASE = 'https://api.vworld.kr/ned/data';
/** 브이월드에 키를 신청할 때 적은 주소. 다르면 거절될 수 있다 */
const VW_DOMAIN = 'localhost';
/** 브이월드를 부를 지역 (서울) */
const KR_REGION = 'ap-northeast-2';
/** 공시지가를 몇 해 치까지 보여 줄지 */
const LAND_YEARS = 12;

/** 브이월드 호출. 답 안에서 목록(field)만 꺼낸다. 오류 글에 키를 넣지 않는다 */
async function vwGet(op: string, key: string, params: Record<string, string>) {
  const u = new URL(`${VW_BASE}/${op}`);
  u.search = new URLSearchParams({ ...params, format: 'json', key, domain: VW_DOMAIN }).toString();
  let res: Response, text: string;
  try { res = await fetch(u.toString(), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } }); text = await res.text(); }
  catch { throw new Error('브이월드에 연결하지 못했습니다. 잠시 뒤 다시 해 주세요'); }
  let j: Record<string, unknown>;
  try { j = JSON.parse(text); } catch { throw new Error(`브이월드가 답하지 못했습니다 (${res.status})`); }
  for (const v of Object.values(j)) {
    if (v && typeof v === 'object' && 'field' in (v as Record<string, unknown>)) return arr((v as Record<string, unknown>).field);
  }
  const msg = txt((j as Record<string, unknown>).resultMsg ?? ((j.response ?? {}) as Record<string, unknown>).resultMsg ?? '', 80);
  if (/INCORRECT|KEY|인증/i.test(msg + text.slice(0, 300))) throw new Error('브이월드 키가 맞지 않거나 사용 기간이 끝났습니다');
  return [];
}
export function shapeLand(chars: Record<string, unknown>[], prices: Record<string, unknown>[]) {
  const byYear = (a: Record<string, unknown>, c: Record<string, unknown>) => num(c.stdrYear) - num(a.stdrYear) || num(c.stdrMt) - num(a.stdrMt);
  const c = [...chars].sort(byYear)[0];
  const seen = new Set<string>();
  return {
    info: c ? { addr: [txt(c.ldCodeNm, 80), txt(c.mnnmSlno, 20)].filter(Boolean).join(' '), year: txt(c.stdrYear, 4), jimok: txt(c.lndcgrCodeNm, 20), area: num(c.lndpclAr),
      zone1: txt(c.prposArea1Nm, 40), zone2: txt(c.prposArea2Nm, 40), use: txt(c.ladUseSittnNm, 40), height: txt(c.tpgrphHgCodeNm, 20), shape: txt(c.tpgrphFrmCodeNm, 20),
      road: txt(c.roadSideCodeNm, 30), price: num(c.pblntfPclnd) } : null,
    prices: [...prices].sort(byYear).filter((p) => { const y = txt(p.stdrYear, 4); if (!y || seen.has(y)) return false; seen.add(y); return true; })
      .slice(0, LAND_YEARS).map((p) => ({ year: txt(p.stdrYear, 4), price: num(p.pblntfPclnd), date: ymd(txt(p.pblntfDe, 10).replace(/\D/g, '')) })),
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!(await allowed(req))) return json({ error: '로그인이 필요합니다' }, 401);
  const b = await req.json().catch(() => ({}));
  const keys = await loadKeys();
  try {
    if (b.action === 'status') return json({ law: !!keys.lawOc, data: !!keys.dataKey, land: !!keys.vworld });
    if (b.action === 'land') {
      if (!keys.vworld) return json({ error: '브이월드 키가 없습니다' }, 400);
      const pnu = String(b.pnu ?? '');
      if (!/^\d{10}[12]\d{8}$/.test(pnu)) return json({ error: '주소(동·번지)를 확인해 주세요' }, 400);
      // 브이월드는 국내 주소에서만 받아 준다. 다른 지역에서 돌고 있으면 서울로 한 번 넘긴다
      const region = Deno.env.get('SB_REGION') ?? '';
      if (region && region !== KR_REGION && !req.headers.has('x-gov-hop')) {
        const h = new Headers({ 'content-type': 'application/json', 'x-region': KR_REGION, 'x-gov-hop': '1' });
        for (const n of ['authorization', 'apikey', 'x-push-secret']) { const v = req.headers.get(n); if (v) h.set(n, v); }
        let res: Response;
        try { res = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/gov`, { method: 'POST', headers: h, body: JSON.stringify(b), signal: AbortSignal.timeout(FETCH_TIMEOUT_MS * 2) }); }
        catch { return json({ error: '서울 지역으로 넘기지 못했습니다. 잠시 뒤 다시 해 주세요' }, 502); }
        return new Response(await res.text(), { status: res.status, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' } });
      }
      const [chars, prices] = await Promise.all([
        vwGet('getLandCharacteristics', keys.vworld, { pnu, numOfRows: '50', pageNo: '1' }),
        vwGet('getIndvdLandPriceAttr', keys.vworld, { pnu, numOfRows: '100', pageNo: '1' })]);
      if (b.debug && req.headers.get('x-push-secret')) return json({ region, c: chars.slice(0, 2), p: prices.slice(0, 2), nc: chars.length, np: prices.length });
      return json({ pnu, ...shapeLand(chars, prices) });
    }
    if (b.action === 'bldg') {
      if (!keys.dataKey) return json({ error: '공공데이터포털 키가 없습니다' }, 400);
      const sgg = String(b.sigungu ?? ''), bjd = String(b.bjdong ?? ''), bun = String(b.bun ?? ''), ji = String(b.ji ?? '0') || '0';
      if (!/^\d{5}$/.test(sgg) || !/^\d{5}$/.test(bjd) || !/^\d{1,4}$/.test(bun) || !/^\d{1,4}$/.test(ji)) return json({ error: '주소(동·번지)를 확인해 주세요' }, 400);
      const lot = { sigunguCd: sgg, bjdongCd: bjd, platGbCd: b.san ? '1' : '0', bun: bun.padStart(4, '0'), ji: ji.padStart(4, '0'), pageNo: '1' };
      const [recap, titles] = await Promise.all([
        dataGet('BldRgstHubService/getBrRecapTitleInfo', keys.dataKey, { ...lot, numOfRows: '1' }),
        dataGet('BldRgstHubService/getBrTitleInfo', keys.dataKey, { ...lot, numOfRows: String(BLDG_ROWS) })]);
      return json({ total: titles.total, ...shapeBldg(recap.rows, titles.rows) });
    }
    if (b.action === 'trade') {
      if (!keys.dataKey) return json({ error: '공공데이터포털 키가 없습니다' }, 400);
      const lawd = String(b.lawd ?? ''), ym = String(b.ym ?? ''), kind = b.kind === 'rent' ? 'rent' : 'trade';
      if (!/^\d{5}$/.test(lawd) || !/^20\d{2}(0[1-9]|1[0-2])$/.test(ym)) return json({ error: '지역과 년월을 확인해 주세요' }, 400);
      const path = kind === 'rent' ? 'RTMSDataSvcAptRent/getRTMSDataSvcAptRent' : 'RTMSDataSvcAptTradeDev/getRTMSDataSvcAptTradeDev';
      let all: Record<string, unknown>[] = [], total = 0;
      for (let page = 1; page <= TRADE_MAX_PAGES; page++) {
        const r = await dataGet(path, keys.dataKey, { LAWD_CD: lawd, DEAL_YMD: ym, numOfRows: String(TRADE_PAGE), pageNo: String(page) });
        all = all.concat(r.rows); total = r.total;
        if (all.length >= total || !r.rows.length) break;
      }
      const dong = txt(b.dong, 40), name = txt(b.name, 40).replace(/\s/g, '');
      let rows = shapeTrade(kind, all);
      if (dong) rows = rows.filter((x) => x.dong === dong || x.dong.endsWith(' ' + dong));
      if (name) rows = rows.filter((x) => x.name.replace(/\s/g, '').includes(name));
      rows.sort((a, c) => (a.date < c.date ? 1 : a.date > c.date ? -1 : a.name.localeCompare(c.name)));
      return json({ kind, total, loaded: all.length, matched: rows.length, rows: rows.slice(0, TRADE_SHOW) });
    }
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
