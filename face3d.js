/* AI 비서 3D 얼굴 (금속 투구)
   - 모델: Google GNM Head (Apache 2.0, https://github.com/google/GNM) 로 만든 임의 머리 모양을 고르게 펴서 투구로 만들었다. 특정인의 얼굴이 아니다.
   - 라이브러리 없이 WebGL 로 직접 그린다. 파일: assets/ai-head.bin (정점·표정 5개·삼각형)
   - 쓰는 법: const h = await Face3D.mount(상자요소);  h.mood('think');  실패하면 null 을 돌려준다(그림 캐릭터 유지)
*/
(() => {
  'use strict';
  // ───────────── 조절판 ─────────────
  /** 고개가 돌아가는 최대 각도(라디안): 좌우 / 위아래 */
  const MAX_YAW = 0.75, MAX_PITCH = 0.36;
  /** 얼굴을 누르면 끄덕이는 시간(밀리초) */
  const NOD_MS = 1100;
  /** 마우스에서 이 거리(픽셀)만큼 떨어지면 최대로 돌린다 */
  const REACH = 420;
  /** 마우스가 멈춘 뒤 혼자 둘러보기로 돌아가는 시간(밀리초) */
  const IDLE_MS = 2500;
  /** 눈 깜빡임 간격(밀리초): 최소 ~ 최대 */
  const BLINK_MIN = 2600, BLINK_MAX = 6000;
  /** 화면 선명도 상한(휴대폰 배터리 절약) */
  const MAX_DPR = 2;
  /** 표정별 섞는 양 [미소, 생각, 활짝, 놀람] */
  const MOODS = { idle: [0, 0, 0, 0], think: [0, 0, 0, 0], done: [0, 0, 0, 0], oops: [0, 0, 0, 0] };
  // ─────────────────────────────────
  const VS = `attribute vec3 p0, n0, p1, n1, p2, n2, p3, n3, p4, n4, p5, n5; attribute float cat;
    uniform vec4 w; uniform float blink; uniform mat3 rot; uniform float aspect;
    varying vec3 vN; varying vec3 vP; varying vec3 vO; varying float vCat;
    void main() {
      vec3 p = p0 + p1 * w.x + p2 * w.y + p3 * w.z + p4 * w.w + p5 * blink;
      vec3 n = n0 + (n1 - n0) * w.x + (n2 - n0) * w.y + (n3 - n0) * w.z + (n4 - n0) * w.w + (n5 - n0) * blink;
      vO = p0;                                                         // 돌리기 전 위치: 갑옷 이음선을 그릴 때 쓴다
      p = rot * (p - vec3(0.0, 0.18, 0.0)) + vec3(0.0, 0.18, 0.0);   // 목 위쪽을 축으로 돌린다
      vN = normalize(rot * n); vP = p; vCat = cat;
      float z = 3.2 - p.z;                                             // 간단한 원근
      gl_Position = vec4(p.x * 2.55 / aspect, (p.y - 0.05) * 2.55, -p.z * 0.6, z);
    }`;
  // 제이엘 전용 금속 투구: 남색 금속 + 금색 테두리선 + 얼굴판 + 빛나는 두 눈 (독자 디자인)
  const FS = `precision mediump float; varying vec3 vN; varying vec3 vP; varying vec3 vO; varying float vCat; uniform float time; uniform vec3 glow; uniform float power; uniform float talk;
    float seam(float v, float at, float wd) { return 1.0 - smoothstep(0.0, wd, abs(v - at)); }
    void main() {
      vec3 n = normalize(vN); float ax = abs(vO.x);
      vec3 L = normalize(vec3(-0.35, 0.6, 0.75)), V = vec3(0.0, 0.0, 1.0);
      float dif = clamp(dot(n, L), 0.0, 1.0), spec = pow(clamp(dot(n, normalize(L + V)), 0.0, 1.0), 48.0);
      float spec2 = pow(clamp(dot(n, normalize(vec3(0.6, 0.15, 0.6) + V)), 0.0, 1.0), 20.0);
      float fres = pow(1.0 - clamp(n.z, 0.0, 1.0), 2.4);
      vec3 navy = vec3(0.04, 0.075, 0.20), steel = vec3(0.19, 0.29, 0.56), gold = vec3(0.92, 0.70, 0.28);
      vec3 c = mix(navy, steel, dif * 0.9) + vec3(0.8, 0.9, 1.0) * spec * 1.0 + vec3(0.35, 0.5, 0.9) * spec2 * 0.4 + vec3(0.30, 0.65, 1.0) * fres * 0.75;
      float front = step(0.05, vO.z);
      // 턱 가리개: 아래쪽 판을 살짝 어둡게 하고 금색 선으로 나눈다
      float jawLine = vO.y + ax * 0.9;
      c *= 1.0 - 0.22 * step(jawLine, 0.0) * step(-0.16, vO.y) * front;
      float wd = 0.010;
      float s = seam(jawLine, 0.0, wd) * step(-0.16, vO.y) * front;
      s = max(s, seam(ax, 0.0, wd) * step(0.62, vO.y));                                   // 정수리 가운데 선
      s = max(s, seam(vO.y, -0.50, 0.022));                                               // 목 고리
      c = mix(c, gold * (0.45 + 0.7 * dif) + vec3(1.0, 0.93, 0.75) * spec, s * 0.92);
      // 얼굴판: 앞쪽 판을 조금 밝게 하고 금색 선으로 두른다
      float fp = (ax / 0.43) * (ax / 0.43) + ((vO.y - 0.24) / 0.45) * ((vO.y - 0.24) / 0.45);
      float plate = (1.0 - smoothstep(0.97, 1.0, fp)) * front;
      c = mix(c, c * 1.25 + steel * 0.10, plate);
      c = mix(c, gold * (0.45 + 0.7 * dif) + vec3(1.0, 0.93, 0.75) * spec, seam(fp, 1.0, 0.035) * front * 0.92);
      // 두 눈: 바깥쪽이 올라간 날카로운 틈이 빛난다 (기분에 따라 색이 바뀐다)
      float ex = (ax - 0.215) / 0.135;
      float ey = (vO.y - 0.375 - (ax - 0.215) * 0.30) / (0.040 - 0.014 * ex);
      float slit = (1.0 - smoothstep(0.75, 1.0, abs(ex))) * (1.0 - smoothstep(0.70, 1.0, abs(ey))) * front;
      float eye = step(6.5, vCat) * step(vCat, 9.5);
      float visor = max(slit, eye * (1.0 - smoothstep(0.9, 1.3, abs(ey))));
      float sweep = 0.8 + 0.2 * sin(time * 2.6);
      c = mix(c, glow * (1.0 + 0.3 * sweep) * power + vec3(0.30) * power, visor);
      float halo = (1.0 - smoothstep(0.6, 2.0, length(vec2(ex, ey * 0.45)))) * front * (1.0 - visor);
      c += glow * halo * 0.32 * power;
      // 입 자리: 가로로 가는 틈 하나
      float mouth = seam(vO.y, -0.06, 0.012 + 0.022 * talk * (0.5 + 0.5 * sin(time * 13.0) * sin(time * 5.3))) * step(ax, 0.15) * front;
      c *= 1.0 - 0.6 * mouth;
      c = mix(c, glow * (1.2 + 0.4 * sin(time * 13.0)) + vec3(0.25), mouth * talk);                          // 말할 때 입 틈이 빛나며 벌어진다
      // 볼 옆 숨구멍 세 줄
      float vent = step(0.30, ax) * step(ax, 0.42) * step(abs(fract((vO.y + 0.02) * 16.0) - 0.5), 0.17) * step(-0.02, vO.y) * step(vO.y, 0.17) * front;
      c *= 1.0 - 0.55 * vent;
      c *= 0.95 + 0.05 * sin(gl_FragCoord.y * 1.5 + time * 2.0);
      float fade = smoothstep(-0.92, -0.50, vP.y);
      gl_FragColor = vec4(c, 1.0) * fade;
    }`;
  /** 기분별 눈 빛깔(빨강·초록·파랑 0~1) */
  const GLOW = { idle: [0.35, 0.90, 1.0], think: [1.0, 0.74, 0.25], done: [0.75, 1.0, 0.95], oops: [1.0, 0.32, 0.28] };
  let dataP = null;
  const load = () => dataP || (dataP = fetch('assets/ai-head.bin?v=' + ((window.App && App.APP_VERSION) || '')).then(r => { if (!r.ok) throw new Error('모델 파일 없음'); return r.arrayBuffer(); }).then(parse));
  function parse(buf) {
    const dv = new DataView(buf);
    if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'JLH1') throw new Error('모델 형식 오류');
    const nV = dv.getUint32(4, true), nT = dv.getUint32(8, true), nM = dv.getUint32(12, true);
    let o = 16;
    const f32 = (i16, s) => { const a = new Float32Array(i16.length); for (let i = 0; i < a.length; i++) a[i] = i16[i] / 32767 * s; return a; };
    const base = f32(new Int16Array(buf.slice(o, o + nV * 6)), 1); o += nV * 6;
    const morph = [];
    for (let m = 0; m < nM; m++) { const s = dv.getFloat32(o, true); o += 4; morph.push(f32(new Int16Array(buf.slice(o, o + nV * 6)), s)); o += nV * 6; }
    const cat = new Float32Array(new Uint8Array(buf, o, nV)); o += nV + (nV % 2);
    const tri = new Uint16Array(buf.slice(o, o + nT * 6));
    const normals = (pos) => { const n = new Float32Array(pos.length);
      for (let t = 0; t < tri.length; t += 3) { const a = tri[t] * 3, b = tri[t + 1] * 3, c = tri[t + 2] * 3;
        const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
        const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
        n[a] += x; n[a + 1] += y; n[a + 2] += z; n[b] += x; n[b + 1] += y; n[b + 2] += z; n[c] += x; n[c + 1] += y; n[c + 2] += z; }
      for (let i = 0; i < n.length; i += 3) { const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1; n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; }
      return n; };
    const full = (d) => { const a = new Float32Array(base.length); for (let i = 0; i < a.length; i++) a[i] = base[i] + d[i]; return a; };
    return { base, morph, cat, tri, n0: normals(base), nm: morph.map(d => normals(full(d))) };
  }
  async function mount(box, opt = {}) {
    try {
      const d = await load();
      const cv = document.createElement('canvas'); cv.className = 'face3d-canvas'; cv.setAttribute('aria-hidden', 'true');
      const gl = cv.getContext('webgl', { alpha: true, antialias: true, premultipliedAlpha: true });
      if (!gl) return null;
      const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
      gl.useProgram(pr);
      const attr = (name, data, size) => { const loc = gl.getAttribLocation(pr, name); if (loc < 0) return; gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); };
      attr('p0', d.base, 3); attr('n0', d.n0, 3); attr('cat', d.cat, 1);
      d.morph.forEach((m, i) => { attr('p' + (i + 1), m, 3); attr('n' + (i + 1), d.nm[i], 3); });
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, d.tri, gl.STATIC_DRAW);
      gl.enable(gl.DEPTH_TEST); gl.enable(gl.CULL_FACE); gl.clearColor(0, 0, 0, 0);
      const U = (n) => gl.getUniformLocation(pr, n), uW = U('w'), uB = U('blink'), uR = U('rot'), uA = U('aspect'), uT = U('time'), uG = U('glow'), uP = U('power'), uK = U('talk');
      box.textContent = ''; box.appendChild(cv); box.classList.add('face3d-on');
      const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      let w = MOODS.idle.slice(), target = MOODS.idle, g = GLOW.idle.slice(), gt = GLOW.idle, talk = 0, talkTo = 0, yaw = 0, pitch = 0, ty = 0, tp = 0, lastMove = -1e9, nodUntil = 0, blink = 0, nextBlink = performance.now() + 1500, raf = 0, alive = true, seen = true;
      const onMove = (e) => { const r = cv.getBoundingClientRect(); if (!r.width) return;
        ty = Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / REACH)); tp = Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / REACH)); lastMove = performance.now(); };
      document.addEventListener('pointermove', onMove, { passive: true });
      cv.addEventListener('pointerdown', (e) => { onMove(e); nodUntil = performance.now() + NOD_MS; blink = 1; if (!raf && alive) raf = requestAnimationFrame(frame); });   // 누르면 끄덕이며 눈을 깜빡인다
      const io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { seen = es[0].isIntersecting; if (seen && !raf && alive) raf = requestAnimationFrame(frame); }) : null;
      if (io) io.observe(cv);
      function frame(now) {
        raf = 0; if (!alive) return;
        const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR), W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr);
        if (W && H) {
          if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
          const t = now / 1000;
          if (now - lastMove > IDLE_MS) { ty = Math.sin(t * 0.9) * 0.75 + Math.sin(t * 0.37 + 2) * 0.25; tp = Math.sin(t * 1.3 + 1) * 0.35 + (target === MOODS.think ? -0.5 : 0); }   // 혼자 둘러보기(크게)
          const nod = now < nodUntil ? Math.sin((1 - (nodUntil - now) / NOD_MS) * Math.PI * 4) * 0.9 : 0;                       // 누르면 두 번 끄덕
          yaw += (ty * MAX_YAW - yaw) * 0.08; pitch += ((tp + nod) * MAX_PITCH - pitch) * (nod ? 0.25 : 0.08);
          for (let i = 0; i < 4; i++) w[i] += (target[i] - w[i]) * 0.1;
          for (let i = 0; i < 3; i++) g[i] += (gt[i] - g[i]) * 0.1;
          talk += (talkTo - talk) * 0.15;
          if (now > nextBlink) { blink = 1; nextBlink = now + BLINK_MIN + Math.random() * (BLINK_MAX - BLINK_MIN); }
          blink = Math.max(0, blink - 0.09);
          const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch);
          gl.viewport(0, 0, W, H); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          gl.uniformMatrix3fv(uR, false, [cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy]);
          gl.uniform4f(uW, w[0], w[1], w[2], w[3]); gl.uniform1f(uB, 0.0); gl.uniform1f(uA, W / H); gl.uniform1f(uT, t);
          gl.uniform3f(uG, g[0], g[1], g[2]); gl.uniform1f(uK, talk); gl.uniform1f(uP, 1 - 0.85 * Math.sin(Math.min(1, blink) * Math.PI));   // 깜빡일 때 눈빛이 잠깐 꺼진다
          gl.drawElements(gl.TRIANGLES, d.tri.length, gl.UNSIGNED_SHORT, 0);
        }
        if (seen && !document.hidden && !(still && opt.once !== false && now > 0 && frame.drawn)) raf = requestAnimationFrame(frame);
        frame.drawn = true;
      }
      document.addEventListener('visibilitychange', () => { if (!document.hidden && !raf && alive) raf = requestAnimationFrame(frame); });
      raf = requestAnimationFrame(frame);
      return { mood: (m) => { target = MOODS[m] || MOODS.idle; gt = GLOW[m] || GLOW.idle; talkTo = (m === 'think' || m === 'done') ? 1 : 0; if (!raf && alive) raf = requestAnimationFrame(frame); }, canvas: cv,
        stop: () => { alive = false; cancelAnimationFrame(raf); document.removeEventListener('pointermove', onMove); if (io) io.disconnect(); } };
    } catch (e) { console.warn('3D 얼굴을 띄우지 못했습니다', e); return null; }
  }
  window.Face3D = { mount };
})();
