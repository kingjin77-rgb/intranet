// =====================================================================
// 🎄 12월 크리스마스 스킨 (v7.1, v7.3 강화): 12월 1~31일에만 자동으로 켜지고 1월이 되면 사라진다
//   눈(큰 결정 포함) · 로고 산타 모자 · 전구 장식줄 · 초록 사이드바 · 홈 배너(트리·D-day)
//   아래 눈 언덕(눈사람·트리·루돌프·선물·산타) · 루돌프 썰매가 2분마다(24~25일엔 45초마다) 지나감
//   내 정보에서 끌 수 있다 (이 기기에만 저장). 문서 미리보기·발표 화면엔 눈을 내리지 않는다
// =====================================================================
(() => {
  const ls = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  // 시험용: localStorage.xmas_today = '2026-12-24'
  const today = ls('xmas_today') ? new Date(ls('xmas_today') + 'T12:00:00') : new Date();
  // 2026 시즌 종료(대표님 지시): 시험용 날짜(xmas_today)를 넣었을 때만 켜진다. 다음 겨울에 다시 열려면 || 뒤 조건을 지운다
  const season = today.getMonth() === 11 && !!ls('xmas_today');
  const page = location.pathname.split('/').pop() || 'index.html';
  const workPage = ['doc.html', 'present.html', 'login.html'].includes(page);
  // 아래 눈 언덕은 입력창이 아래에 붙는 채팅·올리기 화면에선 뺀다
  const DRIFT_PAGES = ['home.html', 'index.html', 'tasks.html', 'calendar.html', 'notices.html', 'library.html', 'cases.html', 'case.html', 'consults.html', 'search.html', 'help.html', 'admin.html'];
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const X = window.Xmas = {
    season,
    get on() { return season && ls('xmas_off') !== '1'; },
    set(on) {
      try { on ? localStorage.removeItem('xmas_off') : localStorage.setItem('xmas_off', '1'); } catch {}
      on ? start() : stop();
    },
  };

  let canvas, raf, lights, sleighTimer, drift, heroEl;
  function start() {
    if (!X.on) return;
    document.documentElement.classList.add('xmas');
    if (!lights && page !== 'present.html') {
      lights = document.createElement('div');
      lights.className = 'xmas-lights';
      lights.setAttribute('aria-hidden', 'true');
      document.body.appendChild(lights);
    }
    if (!workPage && !canvas) snow();
    if (page === 'home.html') hero();
    if (!drift && DRIFT_PAGES.includes(page)) { drift = document.createElement('div'); drift.className = 'xmas-drift'; drift.innerHTML = '<span class="d1">⛄</span><span class="d2">🎄</span><span class="d3 rudolph">🦌<i></i></span><span class="d4">🎁</span><span class="d5">🎅</span><span class="d6">🎄</span>'; drift.setAttribute('aria-hidden', 'true'); document.body.appendChild(drift); document.body.classList.add('has-drift'); }
    // 산타 썰매(루돌프가 끄는)가 가끔 화면 위를 지나간다. 24~25일엔 더 자주
    if (!workPage && !sleighTimer) {
      const d = today.getDate();
      const gap = (d === 24 || d === 25) ? 45e3 : 120e3;
      sleighTimer = setTimeout(function fly() { if (!document.hidden) sleigh(); sleighTimer = setTimeout(fly, gap); }, 3000);
    }
  }
  function stop() {
    document.documentElement.classList.remove('xmas');
    if (lights) { lights.remove(); lights = null; }
    if (canvas) { cancelAnimationFrame(raf); canvas.remove(); canvas = null; }
    if (drift) { drift.remove(); drift = null; document.body.classList.remove('has-drift'); }
    if (heroEl) { heroEl.remove(); heroEl = null; }
    clearTimeout(sleighTimer); sleighTimer = null;
  }

  // 눈: 가벼운 canvas 하나, 클릭은 그대로 아래로 통과
  function snow() {
    canvas = document.createElement('canvas');
    canvas.className = 'xmas-snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    const g = canvas.getContext('2d');
    const small = innerWidth < 700;
    const N = small ? 36 : 140;
    const FRAME = small ? 42 : 33;   // 휴대폰 24fps, PC 30fps
    const speed = reduce ? 0.45 : 1;   // '애니메이션 줄이기'가 켜진 PC도 눈은 보이게, 대신 천천히
    let W, H, flakes;
    const fit = () => {
      const r = small ? 1 : Math.min(devicePixelRatio || 1, 2);   // 휴대폰은 1배 해상도로 그려 부담 1/4
      W = innerWidth; H = innerHeight;
      canvas.width = W * r; canvas.height = H * r;
      canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      g.setTransform(r, 0, 0, r, 0, 0);
    };
    fit();
    addEventListener('resize', fit);
    // v7.5 속도: 눈송이 모양(그림자 포함)을 미리 한 번만 그려 두고, 매 프레임엔 붙여넣기만 한다
    //   (예전엔 매 프레임 눈송이마다 그림자 효과를 계산해서 휴대폰이 버벅였다)
    const sprite = (star, R) => {
      const pad = 6, S = Math.ceil(R * 2 + pad * 2), c = document.createElement('canvas');
      c.width = c.height = S; const x = c.getContext('2d'); x.translate(S / 2, S / 2);
      if (star) {
        x.strokeStyle = '#ffffff'; x.lineWidth = 2.2; x.lineCap = 'round';
        x.shadowColor = 'rgba(40,90,160,.9)'; x.shadowBlur = 3;
        for (let i = 0; i < 6; i++) {
          x.rotate(Math.PI / 3);
          x.beginPath(); x.moveTo(0, 0); x.lineTo(0, -R);
          x.moveTo(0, -R * 0.55); x.lineTo(-R * 0.28, -R * 0.8);
          x.moveTo(0, -R * 0.55); x.lineTo(R * 0.28, -R * 0.8);
          x.stroke();
        }
      } else {
        x.beginPath(); x.arc(0, 0, R, 0, Math.PI * 2);
        x.fillStyle = '#ffffff'; x.shadowColor = 'rgba(40,90,160,.85)'; x.shadowBlur = 4; x.fill();
        x.shadowBlur = 0; x.lineWidth = 0.8; x.strokeStyle = 'rgba(90,140,200,.55)'; x.stroke();
      }
      return c;
    };
    const DOTS = [2.4, 3.4, 4.6, 5.8].map(r => sprite(false, r));
    const STARS = [10, 14, 18].map(r => sprite(true, r));
    const make = (top) => {
      const star = Math.random() < 0.22;
      const img = star ? STARS[Math.random() * STARS.length | 0] : DOTS[Math.random() * DOTS.length | 0];
      return { x: Math.random() * W, y: top ? -20 : Math.random() * H, star, img, h: img.width / 2,
        v: (0.5 + Math.random() * 1.2) * speed * (FRAME / 33), s: Math.random() * Math.PI * 2, rot: Math.random() * 6, a: 0.75 + Math.random() * 0.25 };
    };
    flakes = Array.from({ length: N }, () => make(false));
    let last = 0;
    const tick = (t) => {
      if (document.hidden) { raf = 0; return; }   // 안 보일 땐 완전히 멈춤 (다시 보이면 이어서)
      raf = requestAnimationFrame(tick);
      if (t - last < FRAME) return;
      last = t;
      g.clearRect(0, 0, W, H);
      for (const f of flakes) {
        f.y += f.v; f.s += 0.02; f.x += Math.sin(f.s) * 0.5 * speed; f.rot += 0.01 * speed;
        if (f.y > H + 20) Object.assign(f, make(true));
        g.globalAlpha = f.a;
        if (f.star) {
          g.save(); g.translate(f.x, f.y); g.rotate(f.rot); g.drawImage(f.img, -f.h, -f.h); g.restore();
        } else g.drawImage(f.img, f.x - f.h, f.y - f.h);
      }
      g.globalAlpha = 1;
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden && canvas && !raf) raf = requestAnimationFrame(tick); });
    raf = requestAnimationFrame(tick);
  }

  // 홈 맨 위 크리스마스 배너: 밤하늘 + 반짝이는 트리 + D-day
  function hero() {
    if (heroEl) return;
    const main = document.querySelector('main.container');
    if (!main) return;
    const d = today.getDate();
    const left = 25 - d;
    heroEl = document.createElement('section');
    heroEl.className = 'xmas-hero';
    heroEl.innerHTML = `<div class="xh-sky" aria-hidden="true"></div>
      <div class="xh-tree" aria-hidden="true"><span class="xh-star">⭐</span><span class="xh-t">🎄</span><span class="xh-gifts">🎁🎁</span></div>
      <div class="xh-text"><b>${left > 0 ? `크리스마스까지 D-${left}` : left === 0 ? '🎅 메리 크리스마스!' : '🎉 즐거운 연말 보내세요'}</b>
        <span>올 한 해도 정말 수고 많으셨습니다 ☃️ 법무법인 제이엘</span></div>
      <div class="xh-santa" aria-hidden="true">🎅</div>`;
    main.prepend(heroEl);
  }

  // 24~25일: 산타 썰매가 화면 위를 한 번 지나간다
  function sleigh() {
    const el = document.createElement('div');
    el.className = 'xmas-sleigh';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<span class="rudolph">🦌<i></i></span>🦌🦌<span class="rope"></span>🛷🎅<span class="xs-gift">🎁</span>';
    document.body.appendChild(el);
    el.addEventListener('animationend', () => el.remove());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
