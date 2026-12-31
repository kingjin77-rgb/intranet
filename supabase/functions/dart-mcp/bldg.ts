/**
 * 건축물대장 조회 도구 4종 (공공데이터포털 · 국토교통부 건축HUB 건축물대장정보 서비스)
 * ------------------------------------------------------------
 * - 인증키는 환경변수 BLDG_API_KEY 에서만 읽습니다. 코드·로그·오류 문구에 절대 넣지 않습니다.
 * - 이 API에는 소유자 정보가 없습니다(호수·면적·용도·층만 나옵니다).
 * - 도구 이름은 모두 bldg_ 로 시작하고 전부 「읽기 전용」입니다.
 */
import { McpServer } from "npm:@modelcontextprotocol/server@2.6.0";
import * as z from "npm:zod@4.6.7/v4";
import { CHARACTER_LIMIT, mdRow } from "./dart.ts";

// ───────────── 조절판 (여기 숫자만 바꾸면 동작이 바뀝니다) ─────────────
/** 응답을 기다리는 최대 시간(밀리초) */
const DEFAULT_TIMEOUT_MS = 15_000;
/** 한 번 호출에 요청하는 행 수 */
const PAGE_ROWS = 100;
/** 도구 한 번에 넘겨 읽는 쪽 수 상한(호출 횟수 = 일일 한도 차감) */
const MAX_PAGES = 40;
/** 동시에 보내는 요청 수 */
const PARALLEL = 5;
// ────────────────────────────────────────────────────────────────

import { env } from "./keys.ts";
const BASE_URL = () => env("BLDG_BASE_URL") || "https://apis.data.go.kr/1613000/BldRgstHubService";
const timeoutMs = () => Number(env("BLDG_TIMEOUT_MS")) || DEFAULT_TIMEOUT_MS;
const SECRETS_HINT = "Supabase 화면의 Edge Functions > Secrets";

/** 공공데이터포털 공통 오류 코드 + 해결 방법 */
const CODE_HELP: Record<string, string> = {
  "01": "공공데이터포털 내부 오류입니다. 잠시 후 다시 시도해 주세요.",
  "04": "공공데이터포털이 요청을 처리하지 못했습니다(HTTP 오류). 잠시 후 다시 시도해 주세요.",
  "05": "공공데이터포털 연결이 지연되고 있습니다. 잠시 후 다시 시도해 주세요.",
  "10": "요청 값이 올바르지 않습니다. 시군구코드(5자리)·법정동코드(5자리)·번·지를 확인해 주세요.",
  "12": "해당 오픈API 서비스가 없거나 폐기되었습니다.",
  "20": "이 인증키로는 건축물대장 서비스를 쓸 수 없습니다. 공공데이터포털에서 「건축HUB 건축물대장정보 서비스」 활용신청이 되어 있는지 확인해 주세요.",
  "22": "하루 요청 한도를 넘었습니다. 내일 다시 시도해 주세요.",
  "23": "초당 요청 한도를 넘었습니다. 잠시 후 다시 시도해 주세요.",
  "29": "공공데이터포털이 이 서버의 IP를 차단했습니다.",
  "30": `등록되지 않은 인증키입니다. ${SECRETS_HINT}의 BLDG_API_KEY 값을 다시 확인해 주세요(활용신청 직후에는 반영까지 시간이 걸릴 수 있습니다).`,
  "31": "인증키 활용기간이 끝났습니다. 공공데이터포털에서 연장해 주세요.",
};

export class BldgError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

/** 포털 인증키는 「인코딩된 것」과 「안 된 것」 두 가지로 발급됩니다. 어느 쪽을 넣어도 되게 맞춥니다. */
export function encodeKey(key: string): string {
  return key.includes("%") ? key : encodeURIComponent(key);
}

/** 번·지를 API 형식(4자리, 앞을 0으로 채움)으로. 예: "110" → "0110" */
export const padLot = (n: string): string => n.trim().padStart(4, "0");

type Row = Record<string, unknown>;
/** 행에서 값 꺼내기(항목 이름이 조금 달라도 앞에서부터 찾음) */
const g = (row: Row, ...names: string[]): string => {
  for (const n of names) {
    const v = row[n];
    if (v !== undefined && v !== null && String(v).trim() !== "") return String(v).trim();
  }
  return "";
};
const num = (row: Row, name: string): number => Number(row[name]) || 0;
const round = (n: number): number => Math.round(n * 10000) / 10000;
const area = (n: number): string => (n ? round(n).toLocaleString("en-US", { maximumFractionDigits: 4 }) : "-");
const ymd = (s: string) => (/^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : s);

/** 응답 글자를 해석합니다. 오류일 때 포털은 JSON 대신 XML을 보내기도 합니다. */
export function parseBody(body: string): { items: Row[]; total: number } {
  const t = body.trim();
  if (t.startsWith("<")) {
    const code = t.match(/<returnReasonCode>\s*(\d+)\s*<\/returnReasonCode>/)?.[1] ?? t.match(/<resultCode>\s*(\d+)\s*<\/resultCode>/)?.[1] ?? "";
    const msg = t.match(/<returnAuthMsg>([^<]*)<\/returnAuthMsg>/)?.[1] ?? t.match(/<resultMsg>([^<]*)<\/resultMsg>/)?.[1] ?? "";
    if (code === "03") return { items: [], total: 0 };
    throw new BldgError(code || "PARSE", `건축물대장 오류 ${code || "?"}: ${CODE_HELP[code] ?? (msg || "알 수 없는 응답입니다.")}`);
  }
  let raw: any;
  try {
    raw = JSON.parse(t);
  } catch {
    throw new BldgError("PARSE", "건축물대장 응답을 해석하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  const res = raw?.response ?? raw;
  const code = String(res?.header?.resultCode ?? "");
  if (code === "03") return { items: [], total: 0 };
  if (code !== "00") throw new BldgError(code || "PARSE", `건축물대장 오류 ${code || "?"}: ${CODE_HELP[code] ?? String(res?.header?.resultMsg ?? "알 수 없는 응답입니다.")}`);
  const item = res?.body?.items?.item;
  const items: Row[] = Array.isArray(item) ? item : item && typeof item === "object" ? [item] : [];
  return { items, total: Number(res?.body?.totalCount) || items.length };
}

/** 실제 HTTP 호출 1회. 오류 문구에 주소(=인증키 포함)가 섞이지 않도록 여기서 모두 걸러냅니다. */
async function bldgPage(op: string, params: Record<string, string | undefined>, pageNo: number, rows: number, signal?: AbortSignal) {
  const key = env("BLDG_API_KEY").trim();
  if (!key) throw new BldgError("NO_KEY", `비밀값 미설정: 건축물대장 인증키가 서버에 없습니다. ${SECRETS_HINT}에 BLDG_API_KEY 를 추가해 주세요.`);
  const q = [`serviceKey=${encodeKey(key)}`, "_type=json", `numOfRows=${rows}`, `pageNo=${pageNo}`];
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.push(`${k}=${encodeURIComponent(v)}`);
  let reason = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const timeout = AbortSignal.timeout(timeoutMs());
      const res = await fetch(`${BASE_URL()}/${op}?${q.join("&")}`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; dart-mcp-server/1.1)", Accept: "application/json, application/xml, */*" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (res.status >= 500) {
        reason = `HTTP ${res.status}`;
        await res.body?.cancel();
        continue;
      }
      const body = await res.text();
      if (res.status === 401 || res.status === 403) throw new BldgError("30", `건축물대장 오류(HTTP ${res.status}): ${CODE_HELP["30"]} ${CODE_HELP["20"]}`);
      if (res.status === 429) throw new BldgError("22", `건축물대장 오류(HTTP 429): ${CODE_HELP["22"]}`);
      if (!res.ok && !/^\s*[<{]/.test(body)) throw new BldgError("HTTP", `공공데이터포털이 HTTP ${res.status} 로 응답했습니다.`);
      return parseBody(body);
    } catch (e) {
      if (e instanceof BldgError) throw e;
      if (signal?.aborted) throw new BldgError("ABORTED", "요청이 취소되었습니다.");
      if ((e as Error)?.name === "TimeoutError") {
        reason = `${timeoutMs() / 1000}초 안에 응답 없음`;
        break;
      }
      reason = "연결 실패";
    }
  }
  throw new BldgError("NETWORK", `공공데이터포털(apis.data.go.kr)에 연결하지 못했습니다(${reason}). bldg_check_connection 으로 상태를 확인해 주세요.`);
}

/** 여러 쪽을 이어 받아 전부 모읍니다. 상한(MAX_PAGES)을 넘으면 truncated=true */
async function bldgAll(op: string, params: Record<string, string | undefined>, signal?: AbortSignal) {
  const first = await bldgPage(op, params, 1, PAGE_ROWS, signal);
  const items = [...first.items];
  const per = first.items.length;
  const pages = per > 0 && first.total > per ? Math.ceil(first.total / per) : 1;
  const last = Math.min(pages, MAX_PAGES);
  for (let p = 2; p <= last; p += PARALLEL) {
    const batch = [];
    for (let i = p; i < p + PARALLEL && i <= last; i++) batch.push(bldgPage(op, params, i, PAGE_ROWS, signal));
    for (const r of await Promise.all(batch)) items.push(...r.items);
  }
  return { items, total: first.total, truncated: pages > MAX_PAGES, calls: last };
}

const floorLabel = (r: Row): string => g(r, "flrNoNm") || `${g(r, "flrGbCdNm")}${g(r, "flrNo")}`;
const floorOrder = (r: Row): number => {
  const kind = g(r, "flrGbCdNm");
  const n = num(r, "flrNo");
  return kind.includes("지하") ? -n : kind.includes("지상") || kind === "" ? n : 1000 + n;
};
const purpose = (r: Row): string => {
  const a = g(r, "mainPurpsCdNm");
  const b = g(r, "etcPurps");
  return a && b && a !== b ? `${a}(${b})` : a || b;
};

export interface Unit {
  dong: string;
  ho: string;
  floor: string;
  purpose: string;
  exclusive_area: number;
  common_area: number;
  _order: number;
}

/** 전유공용면적 행(한 호에 전유 1줄 + 공용 여러 줄)을 호별 한 줄로 모읍니다. */
export function groupUnits(rows: Row[]): Unit[] {
  const map = new Map<string, Unit>();
  for (const r of rows) {
    const dong = g(r, "dongNm");
    const ho = g(r, "hoNm");
    const id = `${dong}\u0000${ho}`;
    let u = map.get(id);
    if (!u) map.set(id, (u = { dong, ho, floor: "", purpose: "", exclusive_area: 0, common_area: 0, _order: 0 }));
    const exclusive = g(r, "exposPubuseGbCd") === "1" || g(r, "exposPubuseGbCdNm").includes("전유");
    if (exclusive) {
      u.exclusive_area = round(u.exclusive_area + num(r, "area"));
      if (!u.floor) {
        u.floor = floorLabel(r);
        u._order = floorOrder(r);
      }
      const p = purpose(r);
      if (p && !u.purpose.split(", ").includes(p)) u.purpose = u.purpose ? `${u.purpose}, ${p}` : p;
    } else {
      u.common_area = round(u.common_area + num(r, "area"));
    }
  }
  const cmp = new Intl.Collator("ko", { numeric: true }).compare;
  return [...map.values()].sort((a, b) => cmp(a.dong, b.dong) || a._order - b._order || cmp(a.ho, b.ho));
}

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });
const json = (data: Record<string, unknown>): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data });
const fail = (e: unknown): ToolResult => ({
  isError: true,
  content: [{ type: "text", text: e instanceof BldgError ? e.message : `처리 중 오류가 발생했습니다: ${(e as Error)?.message ?? "알 수 없는 오류"}` }],
});
/** 글자 수 상한을 넘으면 행 수를 줄여서 맞춥니다. */
function fit<T>(rows: T[], render: (rows: T[]) => string): { text: string; shown: number } {
  let shown = rows.length;
  let out = render(rows);
  while (shown > 1 && out.length > CHARACTER_LIMIT) {
    shown = Math.ceil(shown / 2);
    out = render(rows.slice(0, shown));
  }
  return { text: out, shown };
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
const Format = z.enum(["markdown", "json"]).default("markdown").describe("markdown=읽기 좋은 표, json=원자료");
const Lot = {
  sigungu_cd: z.string().regex(/^\d{5}$/, "시군구코드는 숫자 5자리입니다").describe("시군구코드 5자리(법정동코드 10자리의 앞 5자리). 예: 성남시 분당구 = '41135'"),
  bjdong_cd: z.string().regex(/^\d{5}$/, "법정동코드는 숫자 5자리입니다").describe("법정동코드 5자리(법정동코드 10자리의 뒤 5자리). 예: 분당구 정자동 = '10300'"),
  bun: z.string().regex(/^\d{1,4}$/, "번은 숫자 1~4자리입니다").describe("지번의 본번. 예: 정자동 110번지 → '110'"),
  ji: z.string().regex(/^\d{1,4}$/, "지는 숫자 1~4자리입니다").default("0").describe("지번의 부번. 없으면 '0'. 예: 110-2번지 → '2'"),
  plat_gb: z.enum(["0", "1", "2"]).default("0").describe("대지구분: 0=대지(일반), 1=산, 2=블록"),
};
type LotIn = { sigungu_cd: string; bjdong_cd: string; bun: string; ji: string; plat_gb: string };
const lotParams = (a: LotIn) => ({ sigunguCd: a.sigungu_cd, bjdongCd: a.bjdong_cd, platGbCd: a.plat_gb, bun: padLot(a.bun), ji: padLot(a.ji) });
const lotName = (a: LotIn, rows: Row[]) => (rows[0] && g(rows[0], "platPlc")) || `${a.sigungu_cd}-${a.bjdong_cd} ${a.bun}${a.ji !== "0" ? `-${a.ji}` : ""}`;
const CODE_TIP = "지번 코드가 맞는지 확인하세요(결과 첫 줄의 대지위치로 확인). 법정동코드는 행정표준코드관리시스템(code.go.kr)에서 찾습니다.";

export function registerBldgTools(server: McpServer, info: () => Record<string, unknown>): void {
  // 1 ── 대지의 건물·동 목록
  server.registerTool(
    "bldg_get_buildings",
    {
      title: "건축물대장 총괄표제부·표제부(건물·동 목록)",
      description: `지번 하나에 있는 건축물의 총괄표제부(대지면적·연면적·세대수·호수)와 표제부(동별 주용도·구조·층수·연면적·호수)를 조회합니다.
아파트 단지의 상가 동 찾기: 표제부에서 주용도가 근린생활시설·판매시설 등인 동을 고른 뒤, 그 「동명칭」을 bldg_list_units 의 dong_name 에 넣으세요.
소유자 정보는 이 API에 없습니다. 예: 성남시 분당구 정자동 110 → sigungu_cd="41135", bjdong_cd="10300", bun="110"`,
      inputSchema: z.strictObject({ ...Lot, response_format: Format }),
      annotations: READ_ONLY,
    },
    async (a, ctx) => {
      try {
        const p = lotParams(a);
        const [recap, title] = await Promise.all([bldgAll("getBrRecapTitleInfo", p, ctx.mcpReq.signal), bldgAll("getBrTitleInfo", p, ctx.mcpReq.signal)]);
        if (a.response_format === "json") return json({ recap_title: recap.items, title: title.items, title_total: title.total, truncated: title.truncated });
        if (!recap.items.length && !title.items.length) return text(`이 지번의 건축물대장이 없습니다. ${CODE_TIP}`);
        const lines = [`# 건축물대장: ${lotName(a, [...recap.items, ...title.items])}`];
        for (const r of recap.items) {
          lines.push(
            "",
            `## 총괄표제부 ${g(r, "bldNm")}`,
            `- 도로명주소: ${g(r, "newPlatPlc") || "-"}`,
            `- 대지면적 ${area(num(r, "platArea"))}㎡ · 건축면적 ${area(num(r, "archArea"))}㎡ · 연면적 ${area(num(r, "totArea"))}㎡`,
            `- 건폐율 ${g(r, "bcRat") || "-"}% · 용적률 ${g(r, "vlRat") || "-"}% · 용적률산정 연면적 ${area(num(r, "vlRatEstmTotArea"))}㎡`,
            `- 주용도: ${purpose(r) || "-"} · 주건축물 ${g(r, "mainBldCnt") || "-"}동 · 부속건축물 ${g(r, "atchBldCnt") || "-"}동`,
            `- 세대 ${g(r, "hhldCnt") || "-"} · 가구 ${g(r, "fmlyCnt") || "-"} · 호 ${g(r, "hoCnt") || "-"} · 주차 ${g(r, "totPkngCnt") || "-"}대 · 사용승인 ${ymd(g(r, "useAprDay")) || "-"}`,
          );
        }
        const cmp = new Intl.Collator("ko", { numeric: true }).compare;
        const rows = [...title.items].sort((x, y) => cmp(g(x, "dongNm"), g(y, "dongNm")));
        const head = [mdRow(["동명칭", "건물명", "대장종류", "주/부속", "주용도", "구조", "지상/지하", "연면적㎡", "세대", "호", "사용승인"]), mdRow(Array(11).fill("---"))];
        const r = fit(rows, (rs) =>
          [...head, ...rs.map((t) => mdRow([g(t, "dongNm"), g(t, "bldNm"), g(t, "regstrKindCdNm"), g(t, "mainAtchGbCdNm"), purpose(t), g(t, "strctCdNm"), `${g(t, "grndFlrCnt") || "0"}/${g(t, "ugrndFlrCnt") || "0"}`, area(num(t, "totArea")), g(t, "hhldCnt"), g(t, "hoCnt"), ymd(g(t, "useAprDay"))]))].join("\n"),
        );
        lines.push("", `## 표제부(동별) ${title.total}건${r.shown < rows.length ? ` 중 ${r.shown}건 표시(전체는 response_format="json")` : ""}`, r.text);
        if (title.truncated) lines.push("", "※ 건수가 많아 일부만 읽었습니다.");
        lines.push("", "다음: 호별 면적은 bldg_list_units(dong_name=위 동명칭), 집합건물이 아닌 동(일반건축물)은 bldg_get_floors 로 층별 용도·면적을 보세요.");
        return text(lines.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 2 ── 호별 목록(전유·공용 면적)
  server.registerTool(
    "bldg_list_units",
    {
      title: "건축물대장 전유부(호별 면적·용도)",
      description: `집합건물의 호(戶)별 목록을 만듭니다: 동·호·층·용도·전유면적·공용면적. 건축물대장 「전유공용면적」을 호 단위로 합산한 값입니다.
아파트 단지는 행이 수천 건이므로 상가만 볼 때는 반드시 dong_name(표제부의 동명칭 그대로)을 넣으세요. 동명칭은 bldg_get_buildings 로 먼저 확인합니다.
결과가 0건이면 집합건물이 아닐 수 있습니다(유치원 등 일반건축물) → bldg_get_floors 사용. 소유자 정보는 없습니다.`,
      inputSchema: z.strictObject({
        ...Lot,
        dong_name: z.string().max(50).optional().describe("동명칭(표제부에 나온 그대로, 정확히 일치). 예: '상가동', '101동'. 비우면 지번 전체"),
        ho_name: z.string().max(50).optional().describe("호명칭(정확히 일치). 예: '101호'. 보통 비워 둡니다"),
        limit: z.number().int().min(1).max(1000).default(300).describe("돌려줄 호 수"),
        offset: z.number().int().min(0).default(0).describe("건너뛸 호 수(다음 쪽 볼 때)"),
        response_format: Format,
      }),
      annotations: READ_ONLY,
    },
    async (a, ctx) => {
      try {
        const got = await bldgAll("getBrExposPubuseAreaInfo", { ...lotParams(a), dongNm: a.dong_name, hoNm: a.ho_name }, ctx.mcpReq.signal);
        const units = groupUnits(got.items);
        const exclusive = round(units.reduce((s, u) => s + u.exclusive_area, 0));
        const common = round(units.reduce((s, u) => s + u.common_area, 0));
        const byPurpose = new Map<string, { count: number; exclusive_area: number }>();
        for (const u of units) {
          const k = u.purpose || "(용도 없음)";
          const v = byPurpose.get(k) ?? { count: 0, exclusive_area: 0 };
          byPurpose.set(k, { count: v.count + 1, exclusive_area: round(v.exclusive_area + u.exclusive_area) });
        }
        const page = units.slice(a.offset, a.offset + a.limit).map(({ _order, ...u }) => u);
        const next = a.offset + page.length;
        const summary = { unit_count: units.length, exclusive_area_total: exclusive, common_area_total: common, by_purpose: Object.fromEntries(byPurpose), source_rows: got.items.length, source_rows_total: got.total, truncated: got.truncated };
        if (a.response_format === "json") return json({ ...summary, offset: a.offset, count: page.length, has_more: units.length > next, ...(units.length > next ? { next_offset: next } : {}), units: page });
        if (!units.length) return text(`전유부(호별) 자료가 없습니다. 집합건물이 아니면 호가 없으니 bldg_get_floors 를 써 보세요. dong_name 은 표제부의 동명칭과 글자가 정확히 같아야 합니다(bldg_get_buildings 로 확인). ${CODE_TIP}`);
        const head = [mdRow(["동", "호", "층", "용도", "전유면적㎡", "공용면적㎡"]), mdRow(Array(6).fill("---"))];
        const r = fit(page, (rs) => [...head, ...rs.map((u) => mdRow([u.dong, u.ho, u.floor, u.purpose, area(u.exclusive_area), area(u.common_area)]))].join("\n"));
        const shownNext = a.offset + r.shown;
        const lines = [
          `# 호별 목록: ${lotName(a, got.items)}${a.dong_name ? ` · ${a.dong_name}` : ""}`,
          `- 호 수 ${units.length} · 전유면적 합계 ${area(exclusive)}㎡ · 공용면적 합계 ${area(common)}㎡ (대장 원자료 ${got.items.length}/${got.total}행)`,
          `- 용도별: ${[...byPurpose].map(([k, v]) => `${k} ${v.count}호(${area(v.exclusive_area)}㎡)`).join(" · ")}`,
        ];
        if (got.truncated) lines.push(`- ※ 행이 많아 앞쪽 ${got.items.length}행만 읽었습니다. 호 수·합계가 실제보다 적습니다. dong_name 으로 동을 좁혀 다시 조회하세요.`);
        lines.push("", r.text);
        if (units.length > shownNext) lines.push("", `더 보기: offset=${shownNext} 로 다시 호출 (전체 ${units.length}호 중 ${a.offset + 1}~${shownNext}번째 표시)`);
        return text(lines.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 3 ── 층별개요
  server.registerTool(
    "bldg_get_floors",
    {
      title: "건축물대장 층별개요(층별 용도·면적)",
      description: "동별·층별 구조·용도·면적을 조회합니다. 호 구분이 없는 일반건축물(유치원, 단독 상가 건물 등)의 용도·면적 확인이나, 상가 동의 층별 용도 확인에 씁니다. dong_name 을 넣으면 그 동만 봅니다.",
      inputSchema: z.strictObject({
        ...Lot,
        dong_name: z.string().max(50).optional().describe("동명칭(표제부에 나온 그대로, 정확히 일치). 비우면 지번 전체"),
        response_format: Format,
      }),
      annotations: READ_ONLY,
    },
    async (a, ctx) => {
      try {
        const got = await bldgAll("getBrFlrOulnInfo", { ...lotParams(a), dongNm: a.dong_name }, ctx.mcpReq.signal);
        if (a.response_format === "json") return json({ total: got.total, count: got.items.length, truncated: got.truncated, floors: got.items });
        if (!got.items.length) return text(`층별개요가 없습니다. dong_name 은 표제부의 동명칭과 글자가 정확히 같아야 합니다(bldg_get_buildings 로 확인). ${CODE_TIP}`);
        const cmp = new Intl.Collator("ko", { numeric: true }).compare;
        const rows = [...got.items].sort((x, y) => cmp(g(x, "dongNm"), g(y, "dongNm")) || floorOrder(x) - floorOrder(y));
        const head = [mdRow(["동", "층", "주/부속", "구조", "용도", "면적㎡"]), mdRow(Array(6).fill("---"))];
        const r = fit(rows, (rs) => [...head, ...rs.map((f) => mdRow([g(f, "dongNm"), floorLabel(f), g(f, "mainAtchGbCdNm"), g(f, "strctCdNm"), purpose(f), area(num(f, "area"))]))].join("\n"));
        const lines = [`# 층별개요: ${lotName(a, got.items)}${a.dong_name ? ` · ${a.dong_name}` : ""}`, `- ${got.total}건${r.shown < rows.length ? ` 중 ${r.shown}건 표시(dong_name 으로 좁히거나 response_format="json")` : ""} · 면적 합계 ${area(rows.reduce((s, f) => s + num(f, "area"), 0))}㎡`, "", r.text];
        if (got.truncated) lines.push("", "※ 건수가 많아 일부만 읽었습니다. dong_name 으로 좁혀 주세요.");
        return text(lines.join("\n"));
      } catch (e) {
        return fail(e);
      }
    },
  );

  // 4 ── 연결 점검
  server.registerTool(
    "bldg_check_connection",
    {
      title: "건축물대장 연결 점검",
      description: "건축물대장 인증키(BLDG_API_KEY)가 서버에 들어 있는지와 공공데이터포털 호출이 되는지 점검합니다. 인증키 값은 표시하지 않습니다. 오류가 나면 가장 먼저 이 도구를 쓰세요.",
      inputSchema: z.strictObject({}),
      annotations: READ_ONLY,
    },
    async (_a, ctx) => {
      const lines = ["# 건축물대장 연결 점검", ...Object.entries(info()).map(([k, v]) => `- ${k}: ${v}`)];
      if (!env("BLDG_API_KEY").trim()) {
        lines.push(`- 결과: 비밀값 미설정. ${SECRETS_HINT}에 BLDG_API_KEY 를 추가해 주세요.`);
        return text(lines.join("\n"));
      }
      try {
        const t = Date.now();
        const r = await bldgPage("getBrTitleInfo", { sigunguCd: "11680", bjdongCd: "10300", platGbCd: "0", bun: "0012", ji: "0000" }, 1, 1, ctx.mcpReq.signal);
        lines.push(`- 결과: 정상 (시험 조회 ${r.total}건, ${Date.now() - t}ms)`);
      } catch (e) {
        lines.push(`- 결과: 실패. ${e instanceof BldgError ? e.message : "알 수 없는 오류"}`);
      }
      return text(lines.join("\n"));
    },
  );
}

/** 배포 후 자체 점검(3): 건축물대장 처리 함수들이 기대한 대로 동작하는지. 실패한 항목 이름을 돌려줍니다. */
export function selfTestBldg(): string[] {
  const bad: string[] = [];
  const check = (name: string, ok: boolean) => {
    if (!ok) bad.push(name);
  };
  check("padLot", padLot("110") === "0110" && padLot("0") === "0000");
  check("encodeKey", encodeKey("a+b/c==") === "a%2Bb%2Fc%3D%3D" && encodeKey("a%2Bb") === "a%2Bb");
  const one = parseBody('{"response":{"header":{"resultCode":"00"},"body":{"items":{"item":{"dongNm":"상가동"}},"totalCount":1}}}');
  const none = parseBody('{"response":{"header":{"resultCode":"00"},"body":{"items":"","totalCount":0}}}');
  check("parseBody", one.items.length === 1 && one.total === 1 && none.items.length === 0);
  let code = "";
  try {
    parseBody("<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>");
  } catch (e) {
    code = e instanceof BldgError ? e.code : "";
  }
  check("parseError", code === "30");
  const units = groupUnits([
    { dongNm: "상가동", hoNm: "201호", flrGbCdNm: "지상", flrNo: 2, exposPubuseGbCd: "1", mainPurpsCdNm: "제1종근린생활시설", etcPurps: "소매점", area: 33.5 },
    { dongNm: "상가동", hoNm: "201호", flrGbCdNm: "지상", flrNo: 1, exposPubuseGbCd: "2", area: 10.25 },
    { dongNm: "상가동", hoNm: "B01호", flrGbCdNm: "지하", flrNo: 1, exposPubuseGbCd: "1", mainPurpsCdNm: "제2종근린생활시설", area: 50 },
  ]);
  check("groupUnits", units.length === 2 && units[0].ho === "B01호" && units[1].exclusive_area === 33.5 && units[1].common_area === 10.25 && units[1].purpose === "제1종근린생활시설(소매점)");
  check("codeHelp", Object.keys(CODE_HELP).length === 11);
  return bad;
}
