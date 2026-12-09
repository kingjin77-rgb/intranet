// =====================================================================
// 🐷 뚱철이 이모티콘 (v7.4)
//   채팅 본문이 정확히 "[뚱철이:분노형]" 이면 그림으로 그린다 (DB 변경 없음,
//   푸시·예전 화면에선 글자 그대로 보여도 뜻이 통함)
//   anim: 몸 움직임(style.css .stk-a-*) · fx: 위로 떠오르는 효과 글자
// =====================================================================
(() => {
  const PACK = '뚱철이';
  const DIR = 'stickers/ddung/';
  const LIST = [
    ['ganji', '간지형', 'nod', '✨'],
    ['yeoyu', '여유형', 'sway', '☕'],
    ['jolin', '졸린형', 'doze', '💤'],
    ['bunno', '분노형', 'rage', '💢'],
    ['romance', '로맨스형', 'beat', '💕'],
    ['chulgeun', '출근형', 'run', '💨'],
    ['mukbang', '먹방형', 'chew', '😋'],
    ['game', '게임형', 'buzz', '🎮'],
    ['jwajeol', '좌절형', 'slump', '💧'],
    ['jaebeol', '재벌형', 'rich', '💰'],
    ['heumut', '흐뭇', 'sway', '🎶'],
    ['nollam', '놀람', 'jump', '❗'],
    ['nunmul', '폭풍눈물', 'sob', '💦'],
    ['ppijim', '삐짐', 'huff', '💨'],
    ['uisim', '의심', 'tilt', '❓'],
    ['pokso', '대폭소', 'laugh', '🤣'],
    ['jichim', '지침', 'doze', '😮‍💨'],
    ['sarang', '사랑', 'beat', '💖'],
    ['gyeoli', '결의', 'nod', '🔥'],
  ].map(([id, name, anim, fx]) => ({ id, name, anim, fx, src: DIR + id + '.webp' }));
  const byName = Object.fromEntries(LIST.map(s => [s.name, s]));

  const token = (s) => `[${PACK}:${s.name}]`;
  const RE = new RegExp(`^\\[${PACK}:([^\\]]{1,10})\\]$`);
  function find(body) {
    const m = RE.exec(String(body || '').trim());
    return m ? byName[m[1]] || null : null;
  }
  // play: 처음 보일 때만 움직이게 (이미 본 메시지는 false)
  function html(s, play) {
    return `<span class="stk stk-a-${s.anim}${play ? ' play' : ''}" data-fx="${s.fx}" title="${s.name}">`
      + `<img src="${s.src}" alt="[${PACK} 이모티콘: ${s.name}]" draggable="false" loading="lazy"></span>`;
  }
  // 눌렀을 때·마우스 올렸을 때 다시 움직이기
  function replay(el) {
    if (!el) return;
    el.classList.remove('play'); void el.offsetWidth; el.classList.add('play');
  }

  const RECENT_KEY = 'stk_recent';
  function recent() {
    try { return (JSON.parse(localStorage.getItem(RECENT_KEY)) || []).map(n => byName[n]).filter(Boolean); } catch { return []; }
  }
  function remember(s) {
    try {
      const r = [s.name, ...recent().map(x => x.name).filter(n => n !== s.name)].slice(0, 8);
      localStorage.setItem(RECENT_KEY, JSON.stringify(r));
    } catch {}
  }

  window.Stickers = { PACK, LIST, LOGO: DIR + 'logo.webp', token, find, html, replay, recent, remember };
})();
