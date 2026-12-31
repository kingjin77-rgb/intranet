/**
 * DART 오픈API 클라이언트
 * ------------------------------------------------------------
 * - 인증키는 환경변수 DART_API_KEY 에서만 읽습니다. 코드·로그·오류 문구에 절대 넣지 않습니다.
 * - 모든 요청은 이 파일의 dartJson / dartZip 두 함수만 거칩니다.
 */
import { unzipSync } from "npm:fflate@0.8.4";

// ───────────── 조절판 (여기 숫자만 바꾸면 동작이 바뀝니다) ─────────────
/** DART 응답을 기다리는 최대 시간(밀리초) */
const DEFAULT_TIMEOUT_MS = 15_000;
/** 회사 고유번호 목록을 메모리에 보관하는 시간(밀리초). 12시간 */
const CORP_CACHE_MS = 12 * 60 * 60 * 1000;
/** 한 번에 돌려주는 글자 수 상한 (너무 길면 Claude가 읽기 어렵습니다) */
export const CHARACTER_LIMIT = 25_000;
// ────────────────────────────────────────────────────────────────

import { env } from "./keys.ts";
const BASE_URL = () => env("DART_BASE_URL") || "https://opendart.fss.or.kr/api";
const timeoutMs = () => Number(env("DART_TIMEOUT_MS")) || DEFAULT_TIMEOUT_MS;

/** DART 공식 「메시지 설명」 코드표 + 해결 방법 */
const STATUS_HELP: Record<string, string> = {
  "010": "등록되지 않은 인증키입니다. 호스팅 화면의 DART_API_KEY 값(40자리)을 다시 확인해 주세요.",
  "011": "사용할 수 없는(일시 중지된) 인증키입니다. opendart.fss.or.kr > 인증키 신청/관리에서 상태를 확인해 주세요.",
  "012": "DART가 이 서버의 IP 접근을 막았습니다. dart_check_connection 으로 실행 지역을 확인해 주세요.",
  "013": "조회된 데이터가 없습니다.",
  "014": "파일이 존재하지 않습니다. 접수번호(rcept_no)를 dart_search_filings 로 다시 확인해 주세요.",
  "020": "요청 제한을 초과했습니다(일반적으로 하루 20,000건). 내일 다시 시도해 주세요.",
  "021": "한 번에 조회할 수 있는 회사 수(최대 100개)를 넘었습니다. 회사 수를 줄여 주세요.",
  "100": "요청 값이 올바르지 않습니다. 연도·보고서 종류·고유번호(8자리)를 확인해 주세요.",
  "101": "부적절한 접근입니다.",
  "800": "DART 시스템 점검 중입니다. 잠시 후 다시 시도해 주세요.",
  "900": "DART에서 정의되지 않은 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.",
  "901": "인증키 계정의 개인정보 보유기간이 만료되었습니다. opendart@fss.or.kr 로 문의가 필요합니다.",
};

export class DartError extends Error {
  constructor(readonly status: string, message: string) {
    super(message);
  }
}

function statusError(status: string, message: string): DartError {
  const help = STATUS_HELP[status];
  return new DartError(status, `DART 오류 ${status}: ${help ?? message}`);
}

function requireKey(): string {
  const key = env("DART_API_KEY").trim();
  if (!key) {
    throw new DartError("NO_KEY", "DART 인증키가 아직 서버에 입력되지 않았습니다. 호스팅 화면의 Secrets에 DART_API_KEY 를 추가해 주세요.");
  }
  return key;
}

/**
 * DB 중계. DART 서버는 이 서버(Edge Function)의 보안 연결 방식을 받아 주지 않아, DB 함수 dart_relay 가 대신 부른다.
 * 인증키는 DB 안에서 붙으므로 여기서는 보내지 않는다. 글자로 된 답(JSON)만 받을 수 있고 ZIP 은 받지 못한다.
 */
const relayBase = (): { base: string; role: string } | undefined => {
  if (env("DART_DIRECT") === "1") return undefined;
  const base = env("SUPABASE_URL"), role = env("SUPABASE_SERVICE_ROLE_KEY");
  return base && role ? { base, role } : undefined;
};
async function relayFetch(via: { base: string; role: string }, path: string, params: Record<string, string | undefined>, signal: AbortSignal): Promise<Response> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") clean[k] = v;
  const res = await fetch(`${via.base}/rest/v1/rpc/dart_relay`, {
    method: "POST",
    headers: { apikey: via.role, authorization: `Bearer ${via.role}`, "content-type": "application/json" },
    body: JSON.stringify({ p_path: path, p_params: clean }),
    signal,
  });
  if (!res.ok) { await res.body?.cancel(); throw new Error("relay"); }
  const j = (await res.json()) as { status?: number; type?: string; b64?: string; error?: string };
  if (j.error === "NO_KEY") throw new DartError("NO_KEY", "DART 인증키가 아직 서버에 입력되지 않았습니다.");
  if (!j.status) {
    if (!path.endsWith(".json")) throw new DartError("UNSUPPORTED", "이 서버에서는 DART의 ZIP 자료(공시서류 원문)를 받을 수 없습니다. 접수번호로 DART 화면 주소(https://dart.fss.or.kr/dsaf001/main.do?rcpNo=접수번호)를 안내해 주세요.");
    throw new Error("relay");
  }
  const bin = atob(j.b64 ?? "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Response(bytes, { status: j.status, headers: { "content-type": j.type ?? "application/json" } });
}

/** 회사 목록을 저장소(Storage)에서 읽는다. 없으면 undefined */
async function corpsFromStorage(signal?: AbortSignal): Promise<Corp[] | undefined> {
  const via = relayBase();
  if (!via) return undefined;
  try {
    const res = await fetch(`${via.base}/storage/v1/object/${CORP_FILE}`, { headers: { apikey: via.role, authorization: `Bearer ${via.role}` }, signal });
    if (!res.ok) { await res.body?.cancel(); return undefined; }
    const rows = (await res.json()) as string[][];
    return rows.filter((r) => r?.[0]).map((r) => ({ corp_code: r[0], corp_name: r[1] ?? "", corp_eng_name: r[2] ?? "", stock_code: r[3] ?? "", modify_date: r[4] ?? "" }));
  } catch { return undefined; }
}
/** 회사 목록 파일 위치 (버킷/경로). [고유번호, 회사명, 영문명, 종목코드, 변경일] 줄의 JSON 배열 */
const CORP_FILE = "server/dart/corps.json";

/** 실제 HTTP 호출. 오류 문구에 주소(=인증키 포함)가 섞이지 않도록 여기서 모두 걸러냅니다. */
async function dartFetch(path: string, params: Record<string, string | undefined>, signal?: AbortSignal): Promise<Response> {
  const url = new URL(`${BASE_URL()}/${path}`);
  url.searchParams.set("crtfc_key", requireKey());
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, v);

  let lastReason = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const timeout = AbortSignal.timeout(timeoutMs());
      const via = relayBase();
      const res = via
        ? await relayFetch(via, path, params, signal ? AbortSignal.any([signal, timeout]) : timeout)
        : await fetch(url, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; dart-mcp-server/1.0)", Accept: "application/json, application/xml, application/zip, */*" },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
      if (res.status >= 500) {
        lastReason = `HTTP ${res.status}`;
        await res.body?.cancel();
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new DartError("HTTP", `DART 서버가 HTTP ${res.status} 로 응답했습니다.`);
      }
      return res;
    } catch (e) {
      if (e instanceof DartError) throw e;
      if (signal?.aborted) throw new DartError("ABORTED", "요청이 취소되었습니다.");
      if ((e as Error)?.name === "TimeoutError") {
        lastReason = `${timeoutMs() / 1000}초 안에 응답 없음`;
        break; // 시간 초과는 다시 시도하지 않습니다(기다림이 두 배가 되므로)
      }
      lastReason = "연결 실패";
    }
  }
  throw new DartError(
    "NETWORK",
    `DART 서버에 연결하지 못했습니다(${lastReason}). DART는 해외·일부 클라우드 IP에서 접속이 막히는 경우가 있습니다. dart_check_connection 으로 실행 지역을 확인해 주세요.`,
  );
}

/** JSON API 호출. 013(데이터 없음)은 오류가 아니라 빈 목록으로 돌려줍니다. */
export async function dartJson(
  path: string,
  params: Record<string, string | undefined>,
  signal?: AbortSignal,
): Promise<{ status: string; message: string; list: Record<string, string>[]; raw: Record<string, unknown> }> {
  const res = await dartFetch(`${path}.json`, params, signal);
  let raw: Record<string, unknown>;
  try {
    raw = await res.json();
  } catch {
    throw new DartError("PARSE", "DART 응답을 해석하지 못했습니다(JSON 아님). 잠시 후 다시 시도해 주세요.");
  }
  const status = String(raw.status ?? "");
  const message = String(raw.message ?? "");
  if (status !== "000" && status !== "013") throw statusError(status, message);
  const list = Array.isArray(raw.list) ? (raw.list as Record<string, string>[]) : [];
  return { status, message, list, raw };
}

/** ZIP 파일 API 호출(corpCode.xml, document.xml). 오류일 때 DART는 ZIP 대신 XML 메시지를 보냅니다. */
export async function dartZip(path: string, params: Record<string, string | undefined>, signal?: AbortSignal): Promise<Uint8Array> {
  const res = await dartFetch(path, params, signal);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) return bytes; // "PK" = ZIP
  const text = new TextDecoder().decode(bytes.subarray(0, 2000));
  const status = text.match(/<status>\s*(\d{3})\s*<\/status>/)?.[1] ?? text.match(/"status"\s*:\s*"(\d{3})"/)?.[1] ?? "";
  const message = text.match(/<message>([^<]*)<\/message>/)?.[1] ?? "";
  if (status) throw statusError(status, message);
  throw new DartError("PARSE", "DART가 ZIP 파일이 아닌 응답을 보냈습니다. 잠시 후 다시 시도해 주세요.");
}

// ───────────── 회사 고유번호(corpCode.xml) 검색 ─────────────

export interface Corp {
  corp_code: string;
  corp_name: string;
  corp_eng_name: string;
  stock_code: string;
  modify_date: string;
}

let corpCache: { at: number; corps: Corp[]; norm: string[] } | undefined;
let corpLoading: Promise<{ at: number; corps: Corp[]; norm: string[] }> | undefined;

/** 회사명 비교용: 공백·㈜·(주)·주식회사 등을 떼고 소문자로 */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(주\)|㈜|주식회사|\(유\)|유한회사|\(사\)/g, "")
    .replace(/[\s.,·\-_&()]/g, "");
}

const decodeEntities = (s: string): string =>
  s.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === "amp") return "&";
    if (k === "lt") return "<";
    if (k === "gt") return ">";
    if (k === "quot") return '"';
    if (k === "apos") return "'";
    if (k === "nbsp") return " ";
    const code = k.startsWith("#x") ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
  });

async function loadCorps(signal?: AbortSignal) {
  if (corpCache && Date.now() - corpCache.at < CORP_CACHE_MS) return corpCache;
  corpLoading ??= (async () => {
    try {
      const stored = await corpsFromStorage(signal);
      if (stored?.length) {
        corpCache = { at: Date.now(), corps: stored, norm: stored.map((c) => normalizeName(c.corp_name)) };
        return corpCache;
      }
      const zip = await dartZip("corpCode.xml", {}, signal);
      const files = unzipSync(zip);
      const first = Object.keys(files)[0];
      if (!first) throw new DartError("PARSE", "고유번호 파일(ZIP)이 비어 있습니다.");
      const xml = new TextDecoder("utf-8").decode(files[first]);
      const corps: Corp[] = [];
      const norm: string[] = [];
      const tag = (block: string, name: string): string => {
        const a = block.indexOf(`<${name}>`);
        if (a < 0) return "";
        const b = block.indexOf(`</${name}>`, a);
        return b < 0 ? "" : decodeEntities(block.slice(a + name.length + 2, b).trim());
      };
      let pos = 0;
      while (true) {
        const a = xml.indexOf("<list>", pos);
        if (a < 0) break;
        const b = xml.indexOf("</list>", a);
        if (b < 0) break;
        const block = xml.slice(a + 6, b);
        pos = b + 7;
        const corp: Corp = {
          corp_code: tag(block, "corp_code"),
          corp_name: tag(block, "corp_name"),
          corp_eng_name: tag(block, "corp_eng_name"),
          stock_code: tag(block, "stock_code"),
          modify_date: tag(block, "modify_date"),
        };
        if (!corp.corp_code) continue;
        corps.push(corp);
        norm.push(normalizeName(corp.corp_name));
      }
      if (corps.length === 0) throw new DartError("PARSE", "고유번호 파일에서 회사를 하나도 읽지 못했습니다.");
      corpCache = { at: Date.now(), corps, norm };
      return corpCache;
    } finally {
      corpLoading = undefined;
    }
  })();
  return corpLoading;
}

export async function searchCorps(
  query: string,
  opts: { listedOnly: boolean; limit: number; offset: number },
  signal?: AbortSignal,
): Promise<{ total: number; corps: (Corp & { match: string })[]; universe: number }> {
  const { corps, norm } = await loadCorps(signal);
  const q = query.trim();
  const nq = normalizeName(q);
  const scored: { i: number; score: number; match: string }[] = [];
  const isCode8 = /^\d{8}$/.test(q);
  const isCode6 = /^[0-9A-Z]{6}$/i.test(q);
  for (let i = 0; i < corps.length; i++) {
    const c = corps[i];
    if (opts.listedOnly && !c.stock_code) continue;
    let score = -1;
    let match = "";
    if (isCode8 && c.corp_code === q) (score = 0), (match = "고유번호 일치");
    else if (isCode6 && c.stock_code && c.stock_code.toUpperCase() === q.toUpperCase()) (score = 0), (match = "종목코드 일치");
    else if (nq && norm[i] === nq) (score = 1), (match = "이름 일치");
    else if (nq && norm[i].startsWith(nq)) (score = 2), (match = "이름 앞부분 일치");
    else if (nq.length >= 2 && norm[i].includes(nq)) (score = 3), (match = "이름 포함");
    else if (nq.length >= 3 && normalizeName(c.corp_eng_name).includes(nq)) (score = 4), (match = "영문명 포함");
    if (score < 0) continue;
    scored.push({ i, score, match });
  }
  // 정렬: 일치 정도 → 상장사 먼저 → 이름 짧은 순 → 최근 변경 순
  scored.sort((x, y) => {
    const a = corps[x.i];
    const b = corps[y.i];
    return (
      x.score - y.score ||
      Number(!a.stock_code) - Number(!b.stock_code) ||
      a.corp_name.length - b.corp_name.length ||
      b.modify_date.localeCompare(a.modify_date)
    );
  });
  const page = scored.slice(opts.offset, opts.offset + opts.limit).map((s) => ({ ...corps[s.i], match: s.match }));
  return { total: scored.length, corps: page, universe: corps.length };
}

// ───────────── 공시서류 원본(document.xml) → 읽기 좋은 글 ─────────────

export interface DocFile {
  name: string;
  size: number;
}
interface LoadedDoc {
  files: DocFile[];
  file: string;
  text: string;
  outline: { title: string; offset: number }[];
}

const docCache = new Map<string, LoadedDoc>();
const DOC_CACHE_MAX = 3;

function decodeXmlBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("euc-kr").decode(bytes); // 옛 문서는 EUC-KR
  }
}

// 태그 종류: 1=표의 칸, 2=표의 줄, 3=제목, 4=줄바꿈, 5=내용째 버림(style/script), 0=그냥 지움
const TAG_KIND: Record<string, number> = {
  td: 1, th: 1, te: 1, tu: 1,
  tr: 2,
  title: 3, "cover-title": 3,
  p: 4, br: 4, div: 4, li: 4, table: 4, tbody: 4, thead: 4, pgbrk: 4, library: 4, body: 4, summary: 4, cover: 4,
  h1: 4, h2: 4, h3: 4, h4: 4, h5: 4, "section-1": 4, "section-2": 4, "section-3": 4, "section-4": 4, "section-5": 4,
  style: 5, script: 5,
};
const BR = "\u0002"; // 우리가 넣는 줄바꿈 표시(원문 속 줄바꿈과 구분)
const TITLE_MARK = "\u0001";

/** DART 문서(XML/HTML 혼합)를 한 번만 훑어 글로 바꿉니다. 표는 「칸 | 칸」 형태가 됩니다. */
export function xmlToText(xml: string): { text: string; outline: { title: string; offset: number }[] } {
  const parts: string[] = [];
  const kinds = new Map<string, number>(); // 태그 이름 → 종류 (같은 이름을 매번 소문자로 바꾸지 않도록)
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      parts.push(xml.slice(i));
      break;
    }
    if (lt > i) parts.push(xml.slice(i, lt));
    if (xml.startsWith("<!--", lt)) {
      const e = xml.indexOf("-->", lt + 4);
      i = e < 0 ? n : e + 3;
      continue;
    }
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) break;
    let s = lt + 1;
    const closing = xml.charCodeAt(s) === 47; // "/"
    if (closing) s++;
    let e = s;
    while (e < gt) {
      const ch = xml.charCodeAt(e);
      if (ch === 32 || ch === 47 || ch === 9 || ch === 10 || ch === 13) break;
      e++;
    }
    const raw = xml.slice(s, e);
    let kind = kinds.get(raw);
    if (kind === undefined) {
      kind = TAG_KIND[raw.toLowerCase()] ?? 0;
      kinds.set(raw, kind);
    }
    i = gt + 1;
    if (kind === 1) {
      if (closing) parts.push(" | ");
    } else if (kind === 2) {
      if (closing) parts.push(BR);
    } else if (kind === 3) {
      parts.push(closing ? BR : BR + TITLE_MARK);
    } else if (kind === 4) {
      parts.push(BR);
    } else if (kind === 5 && !closing) {
      const end = xml.toLowerCase().indexOf(`</${raw.toLowerCase()}`, i); // 드문 경우라 느려도 괜찮음
      i = end < 0 ? n : end;
    }
  }
  const out = decodeEntities(parts.join(""))
    .replace(/[\s\u00a0]+/g, " ") // 원문 속 줄바꿈·연속 공백 → 공백 하나
    .replace(/(?: ?\| ?)?\u0002[ \u0002]*/g, "\n") // 우리가 넣은 줄바꿈 정리 + 줄 끝의 빈 칸 구분자 제거
    .trim();
  const outline: { title: string; offset: number }[] = [];
  const chunks: string[] = [];
  let length = 0;
  const push = (t: string) => {
    if (t) (chunks.push(t), (length += t.length));
  };
  let last = 0;
  for (let k = out.indexOf(TITLE_MARK); k >= 0; k = out.indexOf(TITLE_MARK, last)) {
    push(out.slice(last, k));
    const end = out.indexOf("\n", k);
    const title = out.slice(k + 1, end < 0 ? undefined : end).trim();
    if (title) {
      if (length > 0) push("\n"); // 제목 앞에 빈 줄
      outline.push({ title: title.slice(0, 80), offset: length });
      push(`## ${title}`);
    }
    last = end < 0 ? out.length : end;
  }
  push(out.slice(last));
  return { text: chunks.join(""), outline };
}

export async function loadDocument(rceptNo: string, fileName: string | undefined, signal?: AbortSignal): Promise<LoadedDoc> {
  const cacheKey = `${rceptNo}/${fileName ?? ""}`;
  const hit = docCache.get(cacheKey);
  if (hit) return hit;

  const zip = await dartZip("document.xml", { rcept_no: rceptNo }, signal);
  // 1) 목록만 먼저 읽기(압축은 풀지 않음)
  const files: DocFile[] = [];
  unzipSync(zip, {
    filter: (f) => {
      files.push({ name: f.name, size: f.originalSize });
      return false;
    },
  });
  if (files.length === 0) throw new DartError("PARSE", "공시 원본 ZIP에 파일이 없습니다.");
  // 2) 읽을 파일 고르기: 지정 > 「접수번호.xml」(본문) > 가장 큰 파일
  let target: DocFile | undefined;
  if (fileName) {
    target = files.find((f) => f.name === fileName) ?? files.find((f) => f.name.toLowerCase().includes(fileName.toLowerCase()));
    if (!target) {
      throw new DartError("NO_FILE", `ZIP 안에 '${fileName}' 파일이 없습니다. 들어 있는 파일: ${files.map((f) => f.name).join(", ")}`);
    }
  } else {
    target = files.find((f) => f.name === `${rceptNo}.xml`) ?? [...files].sort((a, b) => b.size - a.size)[0];
  }
  const picked = unzipSync(zip, { filter: (f) => f.name === target!.name })[target.name];
  const { text, outline } = xmlToText(decodeXmlBytes(picked));
  const doc: LoadedDoc = { files, file: target.name, text, outline };
  docCache.set(cacheKey, doc);
  if (docCache.size > DOC_CACHE_MAX) docCache.delete(docCache.keys().next().value as string);
  return doc;
}

/** 찾을 말을 「띄어쓰기 무시」 정규식으로. 예: '재무상태표' 가 '재 무 상 태 표' 도 찾음 */
export function looseFinder(find: string): RegExp {
  const chars = [...find.replace(/\s+/g, "")].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(chars.join("[ \\t]*"), "g");
}

/** 표 한 줄 만들기(마크다운). 값 안의 | 와 줄바꿈은 안전하게 바꿉니다. */
export function mdRow(cells: (string | undefined)[]): string {
  return `| ${cells.map((c) => String(c ?? "").replace(/\|/g, "/").replace(/\s*\n\s*/g, " ").trim() || "-").join(" | ")} |`;
}

/** 배포 후 자체 점검(1): 글자 처리 함수들이 기대한 대로 동작하는지. 실패한 항목 이름을 돌려줍니다. */
export function selfTestDart(): string[] {
  const bad: string[] = [];
  const check = (name: string, ok: boolean) => {
    if (!ok) bad.push(name);
  };
  check("normalizeName", normalizeName("(주)가나다 토지신탁") === "가나다토지신탁");
  const doc = xmlToText("<BODY><TITLE A=\"1\">재 무</TITLE>\n<P>a&amp;b&#44;c</P><TABLE><TR><TD>자본</TD><TE>1,000</TE></TR></TABLE><!-- x --></BODY>");
  check("xmlToText", doc.text === "## 재 무\na&b,c\n자본 | 1,000" && doc.outline.length === 1 && doc.outline[0].offset === 0);
  check("looseFinder", "가 재 무(1) 나".search(looseFinder("재무(1)")) === 2);
  check("mdRow", mdRow(["a|b", "c\nd", undefined]) === "| a/b | c d | - |");
  check("statusHelp", Object.keys(STATUS_HELP).length === 12);
  return bad;
}
