// 인트라넷 페이지(app.js)가 보내는 배지 숫자를 확장프로그램 아이콘으로 전달한다.
window.addEventListener('message', (e) => {
  if (e.source !== window || !e.data || e.data.type !== 'intranet-badge') return;
  // 확장프로그램이 업데이트·다시 로드된 뒤 열려 있던 탭에서는 연결이 끊겨 있다 → 조용히 무시
  try {
    if (!chrome.runtime || !chrome.runtime.id) return;
    chrome.runtime.sendMessage({ type: 'badge', count: e.data.count }).catch(() => {});
  } catch { /* Extension context invalidated */ }
});

// 확장프로그램 창으로 접속했다는 표시 (관리자 화면의 '사용 기기'에 🧩로 보임)
document.documentElement.dataset.intranetExt = '1';
// 인트라넷이 '새 버전으로 바꾸세요' 안내를 띄울 수 있게 버전도 알려 준다
document.documentElement.dataset.intranetExtVer = chrome.runtime.getManifest().version;
