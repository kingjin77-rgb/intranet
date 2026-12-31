/**
 * DART·건축물대장 커넥터 (원격 MCP 서버) — Supabase Edge Function 진입점
 * ------------------------------------------------------------
 * 하는 일 3가지
 *  1) 접근 암호 확인: 주소 속 암호(또는 Authorization 헤더)가 MCP_ACCESS_TOKEN 과 같아야만 통과
 *  2) 서울 지역으로 넘기기: DART는 해외 IP 접속이 불안정하므로, 다른 지역에서 실행되면 서울로 다시 보냄
 *  3) MCP 요청 처리: tools.ts 의 DART 도구 9종 + bldg.ts 의 건축물대장 도구 4종 제공
 *
 * 호스팅 화면(Secrets)에 직접 넣는 값
 *  - DART_API_KEY      : DART 오픈API 인증키 40자리
 *  - MCP_ACCESS_TOKEN  : 이 커넥터 전용 접근 암호(직접 정한 24자 이상 영문·숫자)
 *  - BLDG_API_KEY      : 공공데이터포털 건축물대장(건축HUB) 인증키. 건축물대장 도구를 쓸 때만 필요
 */
import { createMcpHandler, McpServer } from "npm:@modelcontextprotocol/server@2.6.0";
import { registerTools, selfTest } from "./tools.ts";
import { registerBldgTools, selfTestBldg } from "./bldg.ts";

// ───────────── 조절판 ─────────────
/** Supabase 함수 이름(주소의 /functions/v1/ 뒤에 오는 이름)과 같아야 합니다 */
const FUNCTION_NAME = "dart-mcp";
/** DART를 호출할 지역. ap-northeast-2 = 서울 */
const TARGET_REGION = "ap-northeast-2";
/** 접근 암호 최소 길이 */
const MIN_TOKEN_LENGTH = 24;
// ─────────────────────────────────

import { env, loadDbKeys } from "./keys.ts";
const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

/** 두 문자열을 「걸리는 시간이 같게」 비교(암호 추측 방지) */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const u = new Uint8Array(x);
  const v = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < u.length; i++) diff |= u[i] ^ v[i];
  return diff === 0;
}

let relayNote = "해당 없음(이미 대상 지역이거나 로컬 실행)";

const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "dart-mcp-server", version: "1.1.0" });
  const info = () => ({
    "서버 실행 지역": env("SB_REGION") || "알 수 없음(로컬)",
    "목표 지역": `${TARGET_REGION} (서울)`,
    "지역 넘기기": relayNote,
    "DART 인증키": env("DART_API_KEY").trim() ? "입력됨(값은 표시하지 않음)" : "미입력",
    "건축물대장 인증키": env("BLDG_API_KEY").trim() ? "입력됨(값은 표시하지 않음)" : "미입력",
  });
  registerTools(server, info);
  registerBldgTools(server, info);
  return server;
});

Deno.serve(async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  const at = url.pathname.indexOf(`/${FUNCTION_NAME}`);
  const rest = at >= 0 ? url.pathname.slice(at + FUNCTION_NAME.length + 1) : url.pathname;
  const segs = rest.split("/").filter(Boolean);

  // 주소만 열어 본 경우(브라우저 확인용). 비밀 정보는 내보내지 않습니다.
  if (segs.length === 0) {
    const failed = [...selfTest(), ...selfTestBldg()];
    return reply(200, { name: "dart-mcp-server", version: "1.1.0", status: "ok", selftest: failed.length ? `fail: ${failed.join(", ")}` : "pass" });
  }

  // 키는 Secrets 에 없으면 DB(ai_keys)에서 읽는다
  await loadDbKeys();
  // 1) 접근 암호 확인
  const expected = env("MCP_ACCESS_TOKEN").trim();
  if (expected.length < MIN_TOKEN_LENGTH) {
    return reply(503, { error: `서버 설정이 끝나지 않았습니다. Secrets에 MCP_ACCESS_TOKEN(${MIN_TOKEN_LENGTH}자 이상)을 넣어 주세요.` });
  }
  const bearer = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  let inPath = "";
  if (segs.length === 2 && segs[1] === "mcp") {
    try {
      inPath = decodeURIComponent(segs[0]);
    } catch {
      return reply(404, { error: "주소가 올바르지 않습니다." });
    }
  }
  const isMcpPath = inPath !== "" || (segs.length === 1 && segs[0] === "mcp");
  if (!isMcpPath) return reply(404, { error: "주소가 올바르지 않습니다." });
  const presented = inPath || bearer;
  if (!presented || !(await sameSecret(presented, expected))) {
    return reply(inPath ? 404 : 401, { error: "접근 암호가 맞지 않습니다." });
  }

  // 2) 서울이 아니면 서울로 넘기기 (한 번만)
  const region = env("SB_REGION");
  const base = env("SUPABASE_URL");
  if (region && base && region !== TARGET_REGION && !req.headers.has("x-dart-hop")) {
    try {
      const headers = new Headers();
      for (const h of ["content-type", "accept", "mcp-protocol-version", "mcp-session-id", "last-event-id"]) {
        const v = req.headers.get(h);
        if (v) headers.set(h, v);
      }
      headers.set("authorization", `Bearer ${expected}`);
      headers.set("x-region", TARGET_REGION);
      headers.set("x-dart-hop", "1");
      const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
      const res = await fetch(`${base}/functions/v1/${FUNCTION_NAME}/mcp`, { method: req.method, headers, body });
      const out = new Headers();
      for (const h of ["content-type", "mcp-session-id", "cache-control"]) {
        const v = res.headers.get(h);
        if (v) out.set(h, v);
      }
      return new Response(res.body, { status: res.status, headers: out });
    } catch {
      return reply(502, { error: `서울 지역(${TARGET_REGION})으로 요청을 넘기지 못했습니다. 잠시 후 다시 시도해 주세요.` });
    }
  }
  relayNote = req.headers.has("x-dart-hop") ? `다른 지역에서 넘겨받아 ${region || "?"} 에서 실행` : relayNote;

  // 3) MCP 처리
  return handler.fetch(req);
});
