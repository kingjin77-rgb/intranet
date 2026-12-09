// =====================================================================
// 🎄 12월 크리스마스 스킨 (v7.1): 12월 1~31일에만 자동으로 켜지고 1월이 되면 사라진다
//   눈 내리기 · 로고 산타 모자 · 전구 장식줄 · 24~25일엔 산타 썰매가 한 번 지나감
//   내 정보에서 끌 수 있다 (이 기기에만 저장). 문서 미리보기·발표 화면엔 눈을 내리지 않는다
// =====================================================================
(() => {
  const ls = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  // 시험용: localStorage.xmas_today = '2026-12-24'
  const today = ls('xmas_today') ? new Date(ls('xmas_today') + 'T12:00:00') : new Date();
  const season = today.getMonth() === 11;
  const page = location.pathname.split('/').pop() || 'index.html';
  const workPage = ['doc.html', 'present.html', 'login.html'].includes(page);
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const X = window.Xmas = {
    season,
    get on() { return season && ls('xmas_off') !== '1'; },
    set(on) {
      try { on ? localStorage.removeItem('xmas_off') : localStorage.setItem('xmas_off', '1'); } catch {}
      on ? start() : stop();
    },
  };

  let canvas, raf, lights, sleighTimer;
  function start() {
    if (!X.on) return;
    document.documentElement.classList.add('xmas');
    if (!lights && page !== 'present.html') {
      lights = document.createElement('div');
      lights.className = 'xmas-lights';
      lights.setAttribute('aria-hidden', 'true');
      document.body.appendChild(lights);
    }
    if (!workPage && !reduce && !canvas) snow();
    const d = today.getDate();
    if (!workPage && !reduce && (d === 24 || d === 25) && !sessionStorage.getItem('xmas_sleigh')) {
      sleighTimer = setTimeout(sleigh, 2500);
    }
  }
  function stop() {
    document.documentElement.classList.remove('xmas');
    if (lights) { lights.remove(); lights = null; }
    if (canvas) { cancelAnimationFrame(raf); canvas.remove(); canvas = null; }
    clearTimeout(sleighTimer);
  }

  // 눈: 가벼운 canvas 하나, 클릭은 그대로 아래로 통과
  function snow() {
    canvas = document.createElement('canvas');
    canvas.className = 'xmas-snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    const g = canvas.getContext('2d');
    const small = innerWidth < 700;
    const N = small ? 32 : 70;
    let W, H, flakes;
    const fit = () => {
      const r = Math.min(devicePixelRatio || 1, 2);
      W = innerWidth; H = innerHeight;
      canvas.width = W * r; canvas.height = H * r;
      canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      g.setTransform(r, 0, 0, r, 0, 0);
    };
    fit();
    addEventListener('resize', fit);
    const make = (top) => ({ x: Math.random() * W, y: top ? -10 : Math.random() * H, r: 1.4 + Math.random() * 2.8, v: 0.35 + Math.random() * 0.9, s: Math.random() * Math.PI * 2, a: 0.5 + Math.random() * 0.5 });
    flakes = Array.from({ length: N }, () => make(false));
    let last = 0;
    const tick = (t) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden || t - last < 33) return;   // 30fps 면 충분, 안 보일 땐 쉼
      last = t;
      g.clearRect(0, 0, W, H);
      for (const f of flakes) {
        f.y += f.v; f.s += 0.02; f.x += Math.sin(f.s) * 0.4;
        if (f.y > H + 5) Object.assign(f, make(true));
        g.beginPath(); g.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        // 흰 바탕에서도 보이게 하늘빛 테두리
        g.fillStyle = `rgba(255,255,255,${f.a})`;
        g.shadowColor = 'rgba(70,110,170,.75)'; g.shadowBlur = 4;
        g.fill();
      }
    };
    raf = requestAnimationFrame(tick);
  }

  // 24~25일: 산타 썰매가 화면 위를 한 번 지나간다
  function sleigh() {
    try { sessionStorage.setItem('xmas_sleigh', '1'); } catch {}
    const el = document.createElement('div');
    el.className = 'xmas-sleigh';
    el.setAttribute('aria-hidden', 'true');
    el.textContent = '🦌🦌🛷🎅';
    document.body.appendChild(el);
    el.addEventListener('animationend', () => el.remove());
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
