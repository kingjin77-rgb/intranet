// 홈 화면 앱용 서비스워커.
// v7.5: 이 사이트의 파일은 "캐시 먼저 바로 보여주고, 뒤에서 새것으로 갱신" (두 번째부터 즉시 열림)
//   version.json 만 항상 네트워크 — 새 버전이 나오면 app.js 가 캐시를 비우고 자동 새로고침한다.
// Supabase(로그인·데이터·파일)와 CDN 요청은 건드리지 않는다.
const CACHE = 'intranet-v9.14.0';
const SHELL = [
  './', './index.html', './doc.html', './upload.html', './login.html', './admin.html',
  './cases.html', './case.html', './calendar.html', './help.html',
  './home.html', './install.html', './chat.html', './office.html', './search.html', './tasks.html', './consults.html', './my.html', './letters.html', './gov.html', './sales.html', './people.html', './ai.html', './notices.html', './library.html', './present.html',
  './style.css', './app.js', './viewer.js', './diff.js', './video.js', './xmas.js', './stickers.js', './config.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/logo.svg', './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.endsWith('/version.json')) return;   // 버전 확인은 늘 네트워크
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req) || (req.mode === 'navigate' ? await cache.match(req, { ignoreSearch: true }) : null);
    const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; });
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    try { return await net; } catch { return (await caches.match(req, { ignoreSearch: true })) || Response.error(); }
  })());
});

// ----- 휴대폰 푸시 알림 (send-push 함수가 보냄) -----
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || '제이엘 인트라넷', {
    body: d.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/favicon-32.png',
    tag: d.url || undefined,
    // 같은 종류(tag)의 알림이 이미 떠 있어도 다시 소리·진동·팝업으로 알린다 (이게 없으면 조용히 바뀌기만 한다)
    renotify: !!d.url,
    vibrate: [200, 100, 200],
    timestamp: Date.now(),
    data: { url: d.url || 'home.html' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = new URL(e.notification.data && e.notification.data.url || 'home.html', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = wins.find(w => w.url.startsWith(self.registration.scope));
    if (same) { await same.focus(); return same.navigate(target); }
    return self.clients.openWindow(target);
  })());
});
