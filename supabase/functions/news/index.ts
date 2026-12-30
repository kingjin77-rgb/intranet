// =====================================================================
// 아침 뉴스 브리핑 서버 함수 (Supabase Edge Function, 배포 이름: news)
//   평일 아침 DB 의 예약 작업(026_news.sql)이 부른다. 관리자 화면의 "지금 만들기"도 같은 길로 온다.
//
//   하는 일
//     1) AI 에게 웹 검색을 시켜 우리 업무(금융·재건축·재개발·분양·등기) 관련 어제~오늘 기사를 고른다
//     2) 제목·한 줄 요약·출처·주소를 검사해 DB(news_briefs)에 넣는다 → DB 가 직원들에게 알림을 보낸다
//
//   호출 확인: 요청의 x-push-secret 을 DB push_config.secret 과 비교한다 (send-push 와 같은 방식)
//   AI 키는 DB ai_keys 표에서 읽는다. JWT 검증을 끈 상태(verify_jwt=false)로 배포한다.
// =====================================================================
import Anthropic from 'npm:@anthropic-ai/sdk@1.25.0';
import { createClient } from 'npm:@supabase/supabase-js@2.117.3';

// ───────────── 조절판 ─────────────
/** 쓰는 AI 모델 */
const MODEL = 'claude-opus-5-6';
/** 브리핑에 싣는 기사 수 (최대) */
const MAX_ITEMS = 10;
/** 웹 검색 횟수 (최대) */
const MAX_SEARCHES = 8;
/** 분야: 화면에 이 순서로 나온다. 여기에 없는 분야로 온 기사는 버린다 */
const CATS = ['금융', '재건축', '재개발', '분양·등기', '정책·법령'];
/** 무료 요금제 실행 한도(150초)보다 짧게 끊는다 */
const RUN_MS = 120_000;
// ─────────────────────────────────

const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '');
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul' }).format(new Date());

type Item = { cat: string; title: string; summary: string; source: string; url: string };

/** AI 가 준 글에서 기사 목록을 꺼내 검사한다. 형식이 틀린 것은 버린다 */
export function parseItems(text: string): Item[] {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return [];
  let arr: unknown;
  try { arr = JSON.parse(m[0]); } catch { return []; }
  if (!Array.isArray(arr)) return [];
  const out: Item[] = [], seen = new Set<string>();
  const clean = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
  for (const r of arr as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const url = String(r.url ?? '').trim();
    let host = '';
    try { const u = new URL(url); if (u.protocol !== 'https:' && u.protocol !== 'http:') continue; host = u.hostname; } catch { continue; }
    const cat = clean(r.cat, 20), title = clean(r.title, 120);
    if (!CATS.includes(cat) || title.length < 4 || url.length > 500 || seen.has(url)) continue;
    seen.add(url);
    out.push({ cat, title, summary: clean(r.summary, 200), source: clean(r.source, 40) || host, url });
    if (out.length >= MAX_ITEMS) break;
  }
  return out.sort((a, b) => CATS.indexOf(a.cat) - CATS.indexOf(b.cat));
}

async function build(day: string): Promise<{ ok: boolean; count?: number; reason?: string }> {
  const { data: k } = await sb.from('ai_keys').select('value').eq('name', 'ANTHROPIC_API_KEY').maybeSingle();
  const key = k?.value || Deno.env.get('ANTHROPIC_API_KEY') || '';
  if (!key) return { ok: false, reason: 'no_key' };
  const client = new Anthropic({ apiKey: key, timeout: RUN_MS });
  const prompt = `오늘은 ${day} 입니다. 부동산 전문 법무법인 직원들이 아침에 읽을 뉴스 브리핑을 만듭니다.
웹 검색으로 어제와 오늘 나온 한국 기사 중 아래 분야에서 업무에 영향이 큰 것을 골라 주세요.
- 금융: 부동산 PF·브릿지론, 잔금·중도금·집단대출, 금리, 대출 규제
- 재건축: 재건축 단지 동향, 노후계획도시·1기 신도시, 안전진단, 시공사 선정
- 재개발: 재개발·정비사업·조합, 모아타운, 관리처분, 이주
- 분양·등기: 분양·입주, 분양전환, 집단등기, 하자, 입주자 분쟁
- 정책·법령: 도시정비법·주택법 등 법 개정, 정부 대책, 대법원 판례

규칙
- 모두 합쳐 ${MAX_ITEMS}건 이내. 분야마다 가장 중요한 1~3건. 마땅한 기사가 없는 분야는 비워 둡니다.
- 실제로 검색해서 확인한 기사만 씁니다. 주소(url)는 검색 결과에 나온 기사 주소를 그대로 씁니다. 지어내지 않습니다.
- 요약(summary)은 기사 문장을 옮기지 말고 직접 한 문장(80자 이내)으로 씁니다. 광고·홍보성 기사는 뺍니다.
- 마지막에 아래 모양의 JSON 배열만 출력합니다. 다른 설명은 붙이지 않습니다.
[{"cat":"금융|재건축|재개발|분양·등기|정책·법령","title":"기사 제목","summary":"한 문장 요약","source":"언론사","url":"https://..."}]`;
  // deno-lint-ignore no-explicit-any
  const messages: any[] = [{ role: 'user', content: prompt }];
  let text = '';
  for (let i = 0; i < 3; i++) {
    const res = await client.messages.create({
      model: MODEL, max_tokens: 6000, output_config: { effort: 'low' },
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: MAX_SEARCHES }],
      messages,
    // deno-lint-ignore no-explicit-any
    } as any);
    // deno-lint-ignore no-explicit-any
    text = (res.content as any[]).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (res.stop_reason !== 'pause_turn') { if (res.stop_reason === 'refusal') return { ok: false, reason: 'refusal' }; break; }
    messages.push({ role: 'assistant', content: res.content });       // 서버 도구가 쉬어 가면 그대로 이어서 부른다
  }
  const items = parseItems(text);
  if (!items.length) return { ok: false, reason: 'no_items' };
  const { error } = await sb.rpc('news_publish', { p_day: day, p_items: items });
  if (error) return { ok: false, reason: 'db: ' + error.message };
  return { ok: true, count: items.length };
}

if (import.meta.main) Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });
  const { data: cfg } = await sb.from('push_config').select('secret').eq('id', 1).maybeSingle();
  if (!cfg?.secret || req.headers.get('x-push-secret') !== cfg.secret) return new Response('unauthorized', { status: 401 });
  const body = await req.json().catch(() => ({}));
  const day = today();
  if (!body.force) {
    const { data: had } = await sb.from('news_briefs').select('day').eq('day', day).maybeSingle();
    if (had) return Response.json({ ok: true, skipped: 'already' });
  }
  // 부른 쪽(DB)은 오래 기다리지 않으므로 바로 답하고, 만들기는 뒤에서 끝낸다
  const job = build(day).then((r) => { console.log('news', day, JSON.stringify(r)); return r; })
    .catch((e) => { console.error('news 실패', (e as Error).message); return { ok: false, reason: 'error' }; });
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil && !body.wait) { rt.waitUntil(job); return Response.json({ ok: true, started: day }, { status: 202 }); }
  return Response.json(await job);
});
