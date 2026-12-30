// 공통: Supabase 클라이언트, 로그인 확인, 헤더, 유틸
(function () {
  const cfg = window.INTRANET_CONFIG || {};
  const configured = cfg.SUPABASE_URL && !cfg.SUPABASE_URL.includes('YOUR-PROJECT') && cfg.SUPABASE_ANON_KEY && !cfg.SUPABASE_ANON_KEY.includes('YOUR-ANON-KEY');

  const sb = configured ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY) : null;

  // 배포할 때마다 version.json 과 함께 올린다. 다르면 "새 버전" 안내를 띄운다.
  const APP_VERSION = '9.6.2';

  const STATUS_LABEL = { pending: '컨펌중', approved: '컨펌완료', rejected: '반려', none: '공유' };

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    const now = new Date();
    const hm = d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
    if (d.toDateString() === now.toDateString()) return `오늘 ${hm}`;
    return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
  }

  function fmtSize(n) {
    if (!n) return '';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))}KB`;
    return `${(n / 1024 / 1024).toFixed(1)}MB`;
  }

  function statusBadge(status) {
    return `<span class="badge ${esc(status)}">${STATUS_LABEL[status] || esc(status)}</span>`;
  }

  let toastTimer;
  function toast(msg, isError) {
    let el = document.getElementById('toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.className = 'show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.className = ''), isError ? 4000 : 2200);
  }

  // Supabase 오류 메시지를 사용자용 문장으로
  function errMsg(e) {
    const m = (e && (e.message || e.error_description)) || String(e);
    if (m.includes('Invalid login credentials')) return '이메일 또는 비밀번호가 맞지 않습니다. 비밀번호를 정하지 않았다면 [이메일 코드]로 로그인하세요.';
    if (m.includes('Password should be') || m.includes('weak')) return '비밀번호는 8자 이상으로 정해 주세요.';
    if (m.includes('same as the old')) return '기존 비밀번호와 다르게 정해 주세요.';
    if (m.includes('Database error saving new user') || m.includes('초대되지 않은')) return '초대되지 않은 이메일입니다. 관리자에게 등록을 요청하세요.';
    if (m.includes('Token has expired') || m.includes('invalid')) return '인증 코드가 올바르지 않거나 만료되었습니다.';
    if (/schema cache|does not exist|Could not find the function/.test(m) && /notifications|send_test_push/.test(m)) return '알림함·시험 알림은 관리자가 Supabase에서 migrations/012_alerts.sql 을 실행한 뒤에 됩니다.';
    if ((/schema cache|does not exist/.test(m) && /annotation_replies/.test(m)) || /doc_annotations_kind_check/.test(m)) return '고쳐쓰기·답글을 쓰려면 DB 업데이트가 필요합니다. 관리자가 Supabase에서 migrations/011_fix.sql 을 실행하면 바로 켜집니다.';
    if (/schema cache|does not exist|Could not find the function/.test(m) && /set_avatar|avatar/.test(m)) return '아바타 저장은 관리자가 Supabase에서 migrations/010_v6.sql 을 실행한 뒤에 됩니다.';
    if (/schema cache|does not exist/.test(m) && /admin_set_title|title/.test(m)) return '직함(변호사님 호칭)은 관리자가 Supabase에서 migrations/010_v6.sql 을 실행한 뒤에 됩니다.';
    if (/schema cache|does not exist/.test(m) && /doc_annotations|toggle_annotation/.test(m)) return V6_NOTICE_TEXT;
    if (/schema cache|does not exist/.test(m) && /comment_reactions|attachments|add_approvers|extra_files|create_document_v3|chat_|presence|admin_user_status|leave_|attendance|bookings|resources|clock|nudge_doc|set_doc_due|toggle_comment|storage_usage|offboard|activity_log/.test(m))
      return /leave_|attendance|bookings|resources|clock|nudge_doc|set_doc_due|toggle_comment|storage_usage|offboard|activity_log/.test(m)
        ? 'DB 업데이트가 필요합니다. 관리자가 Supabase에서 migrations/008_v5.sql 을 실행하면 바로 됩니다.'
        : /chat_|presence|admin_user_status/.test(m)
        ? 'DB 업데이트가 필요합니다. 관리자가 Supabase에서 migrations/007_chat.sql 을 실행하면 바로 됩니다.'
        : /extra_files|create_document_v3/.test(m)
        ? 'DB 업데이트가 필요합니다. 관리자가 Supabase에서 migrations/006_files.sql 을 실행하면 바로 됩니다.'
        : 'DB 업데이트가 필요합니다. 관리자가 Supabase에서 migrations/005_v33.sql 을 실행하면 바로 됩니다.';
    if (m.includes('반려된 문서입니다')) return '반려가 있는 문서에 컨펌자를 추가하려면 DB 업데이트가 필요합니다. 관리자가 Supabase에서 migrations/009_reject.sql 을 실행하면 바로 됩니다.';
    if (m.includes('rate limit')) return '요청이 너무 많습니다. 잠시 후 다시 시도하세요.';
    if (/Failed to fetch|NetworkError|Load failed|NotReadable|could not be read/i.test(m) || (e && e.name === 'NotReadableError'))
      return '파일을 보내지 못했습니다. 인터넷 연결을 확인하고, 파일을 고른 뒤 워드·엑셀에서 다시 저장했다면 파일을 다시 선택해 주세요.';
    // DB 업데이트(SQL)가 일부 빠져서 저장 중 트리거가 없는 함수를 부른 경우
    const fn = m.match(/function (?:public\.)?(\w+)\(.*\) does not exist/);
    if (fn) return `DB 업데이트 일부가 빠져 있어 저장하지 못했습니다. 관리자에게 알려 주세요 (빠진 함수: ${fn[1]}).`;
    // 이미 설치된 DB 함수의 오류 문구도 화면 용어(컨펌)로 맞춘다
    return m.replace(/결재/g, '컨펌');
  }

  // 고른 파일을 그 자리에서 메모리로 복사해 둔다.
  // (파일을 고른 뒤 워드에서 다시 저장하거나, 원드라이브 '온라인 전용' 파일이면 올릴 때 "Failed to fetch" 가 난다)
  async function snapshotFile(f) {
    try {
      const buf = await f.arrayBuffer();
      return new File([buf], f.name, { type: f.type, lastModified: f.lastModified });
    } catch {
      throw new Error('파일을 읽을 수 없습니다. 워드·엑셀에서 파일을 닫거나 저장을 마친 뒤, 파일을 다시 선택해 주세요. (원드라이브 파일이면 내 PC에 내려받은 뒤 선택)');
    }
  }

  // 순간적인 네트워크 끊김이면 한 번 더 시도
  async function uploadFile(path, f) {
    // 웹 PT(HTML)는 저장소에서 바로 실행되지 않게 글자 파일로 보관한다 (보기는 격리 상자에서만)
    const opts = { contentType: isHtml(f) ? 'text/plain' : (f.type || 'application/octet-stream') };
    let r = await sb.storage.from('docs').upload(path, f, opts);
    if (r.error && /Failed to fetch|NetworkError|Load failed/i.test(r.error.message || '')) {
      await new Promise(res => setTimeout(res, 1500));
      r = await sb.storage.from('docs').upload(path, f, opts);
    }
    return r;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 카톡 인앱 브라우저 등 clipboard API 미지원 환경
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast('복사했습니다. 카톡에 붙여넣으세요.');
  }

  function pageUrl(page, params) {
    const u = new URL(page, location.href);
    u.search = params ? new URLSearchParams(params).toString() : '';
    u.hash = '';
    return u.toString();
  }

  // ----- 화면 테마·글꼴 (페이지가 그려지기 전에 적용) -----
  // 글꼴: Pretendard (한글 가독성용, 필요한 글자만 내려받는 dynamic subset)
  (() => {
    try {
      const t = localStorage.getItem('intranet_theme');
      // 기본은 밝게. '어둡게'를 직접 고른 사람만 어두운 화면 (휴대폰 다크 모드를 따라가지 않음)
      if (t === 'dark') document.documentElement.dataset.theme = 'dark';
      const fs = localStorage.getItem('intranet_fs');
      if (fs === '2' || fs === '3') document.documentElement.dataset.fs = fs;   // v9: 기본이 보통(1)
    } catch {}
    if (!document.querySelector('link[data-font]')) {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.dataset.font = '1';
      l.href = 'https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css';
      document.head.appendChild(l);
    }
  })();
  function setTheme(t) {
    try { t === 'dark' ? localStorage.setItem('intranet_theme', 'dark') : localStorage.removeItem('intranet_theme'); } catch {}
    if (t === 'dark') document.documentElement.dataset.theme = 'dark'; else delete document.documentElement.dataset.theme;
  }

  // ----- 아바타 (사진 또는 캐릭터, 없으면 이름 첫 글자) -----
  const AVATAR_COLORS = ['#2457c5', '#e8590c', '#0f8a5f', '#7048e8', '#c2255c', '#0b7285', '#b35c00', '#5c940d'];
  const CHARS = {
    fox: ['🦊', '#ffd8a8', '#ff922b'], bear: ['🐻', '#e9d5c4', '#a47148'], panda: ['🐼', '#f1f3f5', '#adb5bd'],
    tiger: ['🐯', '#ffe8a3', '#f59f00'], lion: ['🦁', '#ffec99', '#e8a400'], rabbit: ['🐰', '#ffdeeb', '#f783ac'],
    penguin: ['🐧', '#d0ebff', '#4dabf7'], koala: ['🐨', '#e9ecef', '#868e96'], frog: ['🐸', '#d3f9d8', '#51cf66'],
    dog: ['🐶', '#fff3bf', '#fab005'], cat: ['🐱', '#ffe3e3', '#ff8787'], owl: ['🦉', '#e5dbff', '#9775fa'],
  };
  const people = {};          // id → 프로필 (avatar 포함)
  const avatarUrl = {};       // 'img:경로' → 서명 URL
  function avColor(uid) {
    let h = 0;
    for (const ch of uid || '') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return AVATAR_COLORS[h % AVATAR_COLORS.length];
  }
  // size: px. 사진은 비공개 저장소라 서명 URL 이 준비된 뒤에 보인다 (그 전엔 글자)
  function avatar(u, size = 32, cls = '') {
    const p = typeof u === 'string' ? (people[u] || { id: u }) : (u || {});
    const name = p.name || '?', a = p.avatar || '';
    const st = `width:${size}px;height:${size}px;flex-basis:${size}px;font-size:${Math.round(size * 0.44)}px`;
    if (a.startsWith('img:') && avatarUrl[a]) return `<span class="av ${cls}" style="${st}" title="${esc(name)}"><img src="${esc(avatarUrl[a])}" alt=""></span>`;
    const c = a.startsWith('char:') && CHARS[a.slice(5)];
    if (c) return `<span class="av av-char ${cls}" style="${st};background:linear-gradient(135deg,${c[1]},${c[2]});font-size:${Math.round(size * 0.58)}px" title="${esc(name)}">${c[0]}</span>`;
    return `<span class="av ${cls}" style="${st};background:${avColor(p.id)}" title="${esc(name)}">${esc(name.slice(0, 1))}</span>`;
  }
  async function signAvatars(list) {
    const need = [...new Set(list.map(p => p.avatar).filter(a => a && a.startsWith('img:') && !avatarUrl[a]))];
    if (!need.length || !sb) return;
    try {
      const { data } = await sb.storage.from('docs').createSignedUrls(need.map(a => a.slice(4)), 3600);
      (data || []).forEach((d, i) => { if (d && d.signedUrl) avatarUrl[need[i]] = d.signedUrl; });
    } catch {}
  }
  // 호칭: 직함이 있으면 'OOO 변호사님', 없으면 'OOO님'
  function honor(u) {
    const p = typeof u === 'string' ? (people[u] || {}) : (u || {});
    return `${p.name || ''}${p.title ? ' ' + p.title : ''}님`;
  }
  function remember(list) { (list || []).forEach(p => { if (p && p.id) people[p.id] = { ...people[p.id], ...p }; }); }


  // ----- 메뉴 아이콘 (선 아이콘. 이모지 대신 써서 업무용 화면답게) -----
  const ICON_PATHS = {
    '🏠': '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
    '💬': '<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/>',
    '📄': '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>',
    '⚖️': '<path d="M12 3v18M7 21h10M5 7h14"/><path d="m5 7-3 7a3 3 0 0 0 6 0Z"/><path d="m19 7-3 7a3 3 0 0 0 6 0Z"/>',
    '📌': '<path d="M9 11l3 3 8-8"/><path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>',
    '📅': '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    '📞': '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z"/>',
    '📢': '<path d="M3 11v2a1 1 0 0 0 1 1h3l8 4V6L7 10H4a1 1 0 0 0-1 1Z"/><path d="M18 9a4 4 0 0 1 0 6"/>',
    '📁': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    '🕘': '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    '🛡': '<path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6Z"/>',
    '🔍': '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    '❓': '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
    '🔔': '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4Z"/><path d="M10 21h4"/>',
    '↪': '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 8l4 4-4 4M14 12H4"/>',
    '＋': '<path d="M12 5v14M5 12h14"/>',
    '✍️': '<path d="M4 20h4L19 9l-4-4L4 16Z"/><path d="m13 7 4 4"/>',
    '👀': '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    '☰': '<path d="M4 7h16M4 12h16M4 17h16"/>',
    '공문': '<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><path d="M4 9h16M9 9v11M12.5 13H17M12.5 16.5H17"/>',
    '링크': '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    '내방': '<path d="M4 8h16a1 1 0 0 1 1 1v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a1 1 0 0 1 1-1Z"/><path d="M9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2"/><path d="M3 13h18"/>',
    '잠금': '<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    'AI': '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z"/>',
  };
  // 글 사이에 끼우는 작은 선 아이콘 (v9.0: 이모지 대신)
  const inIcon = (e) => `<span class="in-ic">${navIcon(e)}</span>`;
  const navIcon = (e) => ICON_PATHS[e] ? `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[e]}</svg>` : e;

  // ----- 메뉴 (PC: 왼쪽 사이드바 / 휴대폰: 위쪽 바 + 아래 탭바 + 펼침 메뉴) -----
  const NAV = [
    ['home.html', '🏠', '홈'], ['my.html', '내방', '내 사무실'], ['chat.html', '💬', '채팅', 'chat'], ['index.html', '📄', '문서함'], ['cases.html', '⚖️', '사건'],
    ['tasks.html', '📌', '업무'], ['calendar.html', '📅', '일정'], ['consults.html', '📞', '상담'], ['letters.html', '공문', '공문대장'], ['notices.html', '📢', '공지'],
    ['library.html', '📁', '자료실'], ['office.html', '🕘', '근태·예약'], ['ai.html', 'AI', 'AI 도우미'],
  ];
  let myProfile = null;
  function renderHeader(profile) {
    if (profile) { remember([profile]); myProfile = profile; }
    const here = location.pathname.split('/').pop() || 'index.html';
    const link = ([href, icon, label, k]) => `<a href="${href}" class="${[k === 'chat' && 'nav-chat', here === href && 'on'].filter(Boolean).join(' ')}"${here === href ? ' aria-current="page"' : ''}>
        <i>${navIcon(icon)}</i><span>${label}</span>${k === 'chat' ? '<span class="nav-badge chat-badge" id="chatBadge" hidden></span>' : ''}</a>`;
    const header = document.createElement('header');
    header.className = 'topbar';
    header.innerHTML = `
      <div class="topbar-inner">
        <a class="brand" href="home.html"><span class="brand-logo${cfg.LOGO_URL ? ' has-img' : ''}">${cfg.LOGO_URL ? `<img src="${esc(cfg.LOGO_URL)}" alt="${esc(cfg.COMPANY_NAME || '')} 로고">` : esc((cfg.COMPANY_NAME || 'JL').slice(0, 2))}</span><span class="brand-name">${esc(cfg.FIRM_NAME || (cfg.COMPANY_NAME || '') + ' 인트라넷')}${cfg.FIRM_NAME ? '<small>인트라넷</small>' : ''}</span></a>
        ${profile ? '<button class="side-toggle" id="sideToggle" type="button" title="메뉴 접기/펴기" aria-label="메뉴 접기">«</button>' : ''}
        ${profile ? '<button class="bell-quick" id="bellQuick" type="button" aria-label="알림함" title="알림함">' + navIcon('🔔') + '<b class="bell-badge" hidden></b></button>' : ''}
        ${profile ? `<button class="me-quick" id="meQuick" type="button" aria-label="내 정보 · 아바타" title="내 정보 · 아바타">${avatar(profile, 34, 'me-av')}</button>` : ''}
        <button class="menu-btn" id="menuBtn" type="button" aria-label="메뉴 열기">${navIcon('☰')}</button>
        <nav>
          <button type="button" class="nav-close" id="navClose" aria-label="메뉴 닫기">✕</button>
          <a href="upload.html" class="nav-cta${here === 'upload.html' ? ' on' : ''}"><i>${navIcon('＋')}</i><span>문서 올리기</span></a>
          ${NAV.map(n => link(n) + (n[0] === 'index.html' ? `
          <a href="index.html?tab=myturn" class="nav-sub"><i>${navIcon('✍️')}</i><span>내 컨펌 대기</span><span class="nav-badge turn-badge" hidden></span></a>
          <a href="index.html?tab=unread" class="nav-sub"><i>${navIcon('👀')}</i><span>안 읽은 문서</span><span class="nav-badge unread-badge" hidden></span></a>` : '')).join('')}
          <div class="nav-sep"></div>
          ${profile && profile.role === 'admin' ? `<a href="admin.html"${here === 'admin.html' ? ' class="on"' : ''}><i>${navIcon('🛡')}</i><span>직원관리</span></a>` : ''}
          <a href="search.html" title="통합 검색"${here === 'search.html' ? ' class="on"' : ''}><i>${navIcon('🔍')}</i><span>검색</span></a>
          <a href="help.html" title="PC·휴대폰 설치 안내"${here === 'help.html' ? ' class="on"' : ''}><i>${navIcon('❓')}</i><span>설치</span></a>
          <div class="nav-foot">
            ${profile ? '<button id="bellBtn" type="button" title="알림함 · 알림 켜기"><i>' + navIcon('🔔') + '</i><span>알림</span><span class="nav-badge bell-badge" hidden></span></button>' : ''}
            ${profile ? `<button id="meBtn" type="button" title="내 정보 · 아바타 · 비밀번호">${avatar(profile, 28, 'me-av')}<span>${esc(profile.name)}</span></button><button id="logoutBtn" type="button"><i>${navIcon('↪')}</i><span>로그아웃</span></button>` : ''}
          </div>
        </nav>
      </div>`;
    document.body.prepend(header);
    document.body.classList.add('has-nav');
    try { if (localStorage.getItem('intranet_side') === 'mini') document.body.classList.add('side-mini'); } catch {}
    // 휴대폰 아래 탭바
    if (profile) {
      const tb = document.createElement('nav');
      tb.className = 'tabbar';
      tb.innerHTML = [['home.html', '🏠', '홈'], ['index.html', '📄', '문서'], ['upload.html', '＋', '올리기'], ['chat.html', '💬', '채팅'], ['tasks.html', '📌', '업무']]
        .map(([h, i, l]) => `<a href="${h}"${here === h ? ' class="on"' : ''}><i>${navIcon(i)}</i><span>${l}</span>${h === 'chat.html' ? '<b class="chat-badge" hidden></b>' : ''}</a>`).join('');
      document.body.appendChild(tb);
    }
    const menu = header.querySelector('#menuBtn');
    // 휴대폰 펼침 메뉴: 덮개를 누르거나 ✕·Esc 로 닫는다
    const closeNav = () => { document.body.classList.remove('nav-open'); document.querySelectorAll('.nav-dim').forEach(d => d.remove()); };
    menu.onclick = () => {
      if (document.body.classList.contains('nav-open')) return closeNav();
      document.body.classList.add('nav-open');
      const dim = document.createElement('div');
      dim.className = 'nav-dim';
      dim.onclick = closeNav;
      document.body.appendChild(dim);
    };
    header.querySelector('#navClose').onclick = closeNav;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('nav-open')) closeNav(); });
    header.querySelector('nav').addEventListener('click', (e) => { if (e.target.closest('a')) closeNav(); });
    const st = header.querySelector('#sideToggle');
    if (st) st.onclick = () => {
      const mini = document.body.classList.toggle('side-mini');
      try { localStorage.setItem('intranet_side', mini ? 'mini' : 'full'); } catch {}
    };
    const btn = header.querySelector('#logoutBtn');
    if (btn) btn.onclick = async () => {
      try { localStorage.removeItem(WATCH_KEY); } catch {}
      await unsubscribePush();
      await sb.auth.signOut();
      location.href = 'login.html';
    };
    const mb = header.querySelector('#meBtn');
    if (mb) {
      mb.onclick = () => openProfileDialog(profile);
      // 휴대폰 위쪽 바의 내 아바타도 같은 창을 연다
      const mq = header.querySelector('#meQuick');
      if (mq) mq.onclick = () => openProfileDialog(profile);
      // 내 사진 아바타는 서명 URL 을 받은 뒤 바꿔 끼운다
      signAvatars([profile]).then(() => refreshMyAvatars(profile.id));
    }
    header.querySelectorAll('#bellBtn, #bellQuick').forEach(b => (b.onclick = () => openInbox(profile)));
  }

  // =====================================================================
  // 알림 (v6.4): 이 기기 알림 상태 · 켜기 안내 · 🔔 알림함
  // =====================================================================
  const onIOS = () => /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const inApp = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  // on: 켜짐 · ask: 아직 안 물어봄 · denied: 막힘 · ios-install: 아이폰은 홈 화면 설치 필요 · unsupported
  async function alertState() {
    if (onIOS() && !inApp()) return 'ios-install';
    if (!('Notification' in window)) return 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    if (Notification.permission !== 'granted') return 'ask';
    try {
      const reg = cfg.VAPID_PUBLIC_KEY && 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration();
      if (reg && 'PushManager' in window && !(await reg.pushManager.getSubscription())) return 'ask';
    } catch {}
    return 'on';
  }
  const ALERT_HELP = {
    'ios-install': `<p>아이폰은 <b>홈 화면에 설치한 인트라넷 앱</b>에서만 알림이 옵니다.</p>
      <ol class="how-steps"><li>사파리 아래쪽 <b>공유 버튼</b>(□↑)을 누르기</li><li><b>홈 화면에 추가</b> → 추가</li><li>홈 화면의 <b>인트라넷</b> 아이콘으로 열고 로그인</li><li>🔔 <b>알림 켜기</b> → 허용</li></ol>`,
    denied: `<p>이 기기에서 알림이 <b>차단</b>돼 있어요. 아래처럼 허용으로 바꿔 주세요.</p>
      <ul class="how-steps"><li><b>PC 크롬·엣지</b>: 주소창 왼쪽 🔒(또는 ⚙) → 알림 → <b>허용</b> → 새로고침</li>
      <li><b>안드로이드</b>: 휴대폰 설정 → 애플리케이션 → 인트라넷(또는 Chrome) → 알림 → <b>허용</b></li>
      <li><b>아이폰</b>: 설정 → 알림 → 인트라넷 → <b>알림 허용</b></li></ul>`,
    unsupported: '<p>이 브라우저는 알림을 지원하지 않습니다. 크롬이나 휴대폰 앱(홈 화면 설치)으로 열어 주세요.</p>',
  };
  const ALERT_LABEL = { on: '✅ 이 기기 알림 켜짐', ask: '🔕 이 기기 알림 꺼짐', denied: '🚫 이 기기 알림 차단됨', 'ios-install': '📲 홈 화면에 설치해야 알림이 옵니다', unsupported: '🔕 알림 지원 안 됨' };

  async function enableAlerts(profile) {
    const r = await Notification.requestPermission();
    if (r !== 'granted') { toast('알림이 허용되지 않았습니다. 아래 안내대로 허용해 주세요.', true); return false; }
    try { await subscribePush(profile); } catch (e) { console.warn('푸시 등록 실패', e); }
    toast('🔔 알림을 켰습니다. 컨펌 요청·업무 지시를 바로 알려드려요.');
    refreshBellDot();
    return true;
  }
  // 시험 보내기: 나에게 보내고, 발송 함수의 결과(몇 대로 갔는지)까지 확인해서 보여준다
  async function testAlert() {
    if (myProfile) await subscribePush(myProfile).catch(() => {});
    let { data, error } = await sb.rpc('push_test');
    if (error && /push_test/.test(error.message || '')) {   // 013 실행 전
      ({ data, error } = await sb.rpc('send_test_push'));
      if (error) return toast(errMsg(error), true);
      return toast(data ? '시험 알림을 보냈습니다. 몇 초 안에 이 기기에 알림이 오면 정상입니다.' : '이 기기가 아직 등록되지 않았습니다. [알림 켜기]를 먼저 눌러 주세요.', !data);
    }
    if (error) return toast(errMsg(error), true);
    if (!data.devices) return toast('이 휴대폰·PC가 아직 알림 등록이 안 됐습니다. [알림 켜기]를 먼저 눌러 주세요.', true);
    if (!data.request) return toast('알림 발송 설정(push_config)이 없습니다. 관리자에게 알려 주세요.', true);
    toast('시험 알림을 보내는 중…');
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 1000));
      const { data: r } = await sb.rpc('push_test_result', { p_id: data.request });
      if (!r) continue;
      const res = r.result || {};
      if (r.status === 200 && res.sent > 0) return toast(`✅ 등록된 기기 ${res.sent}대로 보냈습니다. 휴대폰 위에 알림이 떴는지 확인하세요.`);
      if (r.status === 200 && res.removed > 0) return toast('예전 방식으로 등록된 기기를 정리했습니다. 앱을 완전히 껐다 켠 뒤 다시 [시험 보내기]를 눌러 주세요.', true);
      return toast(`❌ 휴대폰 알림 발송 실패 (${r.status || r.error || '응답 없음'}). 관리자에게 알려 주세요.`, true);
    }
    toast('발송 결과를 아직 받지 못했습니다. 잠시 뒤 휴대폰을 확인해 주세요.', true);
  }

  // 로그인할 때: 알림이 꺼져 있으면 크게 안내 ('나중에'는 하루 동안 안 물어봄)
  async function maybeAskAlerts(profile) {
    const st = await alertState();
    refreshBellDot(st);
    if (st === 'on' || st === 'unsupported') return;
    try { if (+localStorage.getItem('alert_snooze') > Date.now()) return; } catch {}
    if (document.querySelector('.modal-back')) return;
    const wrap = document.createElement('div');
    wrap.className = 'modal-back';
    wrap.id = 'alertAsk';
    wrap.innerHTML = `<div class="card modal alert-ask">
      <div class="alert-ring">🔔</div>
      <h2>${esc(honor(profile))}, 알림을 켜 주세요</h2>
      <p class="muted">컨펌 요청·업무 지시·코멘트가 오면 <b>휴대폰이 잠겨 있어도</b> 바로 알려드립니다. 알림이 꺼져 있으면 요청이 와도 모르고 지나갑니다.</p>
      ${st === 'ask' ? '' : ALERT_HELP[st]}
      <div class="btn-row">
        ${st === 'ask' ? '<button class="btn" type="button" data-on>알림 켜기</button>' : ''}
        <button class="btn ghost" type="button" data-later>나중에</button>
      </div></div>`;
    document.body.appendChild(wrap);
    const later = () => { try { localStorage.setItem('alert_snooze', String(Date.now() + 864e5)); } catch {} wrap.remove(); };
    wrap.querySelector('[data-later]').onclick = later;
    wrap.addEventListener('click', (e) => { if (e.target === wrap) later(); });
    const on = wrap.querySelector('[data-on]');
    if (on) on.onclick = async () => { if (await enableAlerts(profile)) wrap.remove(); };
  }

  // 🔔 에 빨간 점: 알림이 꺼진 기기 / 숫자: 안 읽은 알림
  let bellUnread = 0, bellOff = false;
  async function refreshBellDot(st) {
    bellOff = (st || await alertState()) !== 'on';
    paintBell();
  }
  function paintBell() {
    document.querySelectorAll('.bell-badge').forEach(el => {
      el.textContent = bellUnread ? (bellUnread > 99 ? '99+' : bellUnread) : (bellOff ? '!' : '');
      el.hidden = !bellUnread && !bellOff;
      el.classList.toggle('warn', !bellUnread && bellOff);
    });
  }
  // =====================================================================
  // 팀 (v7.0): 집단영업팀 · 조합팀 · 등기팀. team_id 없음 = 전체 공개, 있으면 그 팀원 + 관리자만
  // =====================================================================
  let _teams;
  async function loadTeams() {
    if (_teams === undefined) {
      const { data, error } = await sb.from('teams').select('*').order('sort');
      _teams = !error && Array.isArray(data) ? data : null;   // null = 015 실행 전
    }
    return _teams;
  }
  const teamName = (id) => ((_teams || []).find(t => t.id === id) || {}).name || id || '';
  const teamBadge = (id) => (id ? `<span class="badge team-badge" title="${esc(teamName(id))}과 관리자만 볼 수 있습니다">${inIcon('잠금')}${esc(teamName(id))}</span>` : '');
  // 내가 고를 수 있는 공개 범위: 전체 공개 + (관리자는 모든 팀, 팀원은 내 팀)
  function teamChoices(me) {
    if (!_teams) return [];
    return me && me.role === 'admin' ? _teams : _teams.filter(t => me && t.id === me.team_id);
  }
  // [🌐 전체 공개 | 🔒 ○○팀만] 고르는 칸. 015 전이거나 고를 팀이 없으면 숨김. get() 은 undefined(=보내지 않음) / null / 팀 id
  // people: true 면 "👤 지정한 사람만" 도 고를 수 있다 (v7.6, 문서 전용). viewers() 가 고른 사람 id 배열(없으면 null)
  async function visPicker(el, { value = null, label = '공개 범위', allLabel = '전체 공개', teamWord = '만', people = false, viewers = null } = {}) {
    const teams = await loadTeams();
    const me = myProfile;
    const opts = teamChoices(me);
    if (!el) return { get: () => undefined, viewers: () => null };
    if (!teams || (!opts.length && !people)) { el.hidden = true; el.innerHTML = ''; return { get: () => (teams ? null : undefined), set() {}, viewers: () => null }; }
    let cur = value && (opts.some(t => t.id === value) || (me && me.role === 'admin')) ? value : null;
    const picked = new Set(viewers || []);
    let who = people && picked.size > 0;
    let members = null;
    if (people) { try { members = (await loadMembers()).filter(m => !me || m.id !== me.id); } catch { members = []; } }
    const paint = () => {
      el.hidden = false;
      el.innerHTML = `<span class="vis-label">${esc(label)}</span><div class="seg vis-seg">
        <button type="button" data-team=""${cur || who ? '' : ' class="on"'}>${allLabel}</button>
        ${opts.map(t => `<button type="button" data-team="${esc(t.id)}"${!who && cur === t.id ? ' class="on"' : ''}>${inIcon('잠금')}${esc(t.name)}${teamWord}</button>`).join('')}
        ${people ? `<button type="button" data-who="1"${who ? ' class="on"' : ''}>지정한 사람만</button>` : ''}</div>
        ${who ? `<div class="vis-people">${members.map(m => `<label class="vis-person${picked.has(m.id) ? ' on' : ''}"><input type="checkbox" value="${m.id}"${picked.has(m.id) ? ' checked' : ''}> ${esc(m.name)}${m.dept ? ` <small>${esc(m.dept)}</small>` : ''}</label>`).join('')}</div>` : ''}
        <span class="vis-hint muted">${who ? (picked.size ? `나 + 고른 ${picked.size}명 + 이 문서 컨펌자 + 관리자(대표님)만 볼 수 있습니다. 다른 직원에겐 목록·알림·파일 모두 안 보입니다` : '볼 사람을 한 명 이상 골라 주세요')
          : cur ? `${esc(teamName(cur))}과 관리자(대표·변호사님)만 볼 수 있습니다` : '모든 직원이 볼 수 있습니다'}</span>`;
    };
    paint();
    el.onclick = (e) => {
      const b = e.target.closest('[data-team], [data-who]'); if (!b) return;
      if (b.dataset.who) { who = true; cur = null; } else { who = false; cur = b.dataset.team || null; }
      paint();
    };
    el.onchange = (e) => {
      const c = e.target.closest('.vis-people input'); if (!c) return;
      c.checked ? picked.add(c.value) : picked.delete(c.value);
      c.parentElement.classList.toggle('on', c.checked);
      const h = el.querySelector('.vis-hint'); if (h) h.textContent = picked.size ? `나 + 고른 ${picked.size}명 + 이 문서 컨펌자 + 관리자(대표님)만 볼 수 있습니다. 다른 직원에겐 목록·알림·파일 모두 안 보입니다` : '볼 사람을 한 명 이상 골라 주세요';
    };
    return { get: () => (who ? null : cur), set: (v) => { cur = v || null; who = false; paint(); },
      viewers: () => (who ? [...picked] : null), needsPeople: () => who && !picked.size };
  }
  // 문서 공개 범위 배지: 지정한 사람만 > 팀 > (전체 공개는 표시 없음)
  const accessBadge = (d) => (d && d.viewers && d.viewers.length
    ? `<span class="badge team-badge" title="지정한 ${d.viewers.length}명과 올린 사람·컨펌자·관리자만 볼 수 있습니다">지정 ${d.viewers.length}명</span>` : teamBadge(d && d.team_id));

  // =====================================================================
  // 안내 띠: 알림이 안 되는 앱 안 브라우저만
  // =====================================================================
  const snoozed = (k) => { try { return +localStorage.getItem(k) > Date.now(); } catch { return false; } };
  const snooze = (k, days) => { try { localStorage.setItem(k, String(Date.now() + days * 864e5)); } catch {} };
  function tipBar(id, html, snoozeKey, days) {
    if (document.getElementById(id)) return null;
    const bar = document.createElement('div');
    bar.id = id; bar.className = 'tip-bar';
    bar.innerHTML = `<span class="tip-text">${html}</span><button type="button" class="tip-x" aria-label="닫기">✕</button>`;
    bar.querySelector('.tip-x').onclick = () => { bar.remove(); if (snoozeKey) snooze(snoozeKey, days); };
    document.body.prepend(bar);
    return bar;
  }
  function browserKind() {
    const ua = navigator.userAgent;
    if (/KAKAOTALK/i.test(ua)) return '카카오톡 안 브라우저';
    if (/NAVER\(inapp|NAVER/i.test(ua) && !/Whale/i.test(ua)) return '네이버 앱 안 브라우저';
    if (/Whale/i.test(ua)) return '네이버 웨일';
    if (/Edg\//i.test(ua)) return '엣지';
    if (/SamsungBrowser/i.test(ua)) return '삼성 인터넷';
    if (/Instagram|FBAN|FBAV|Line\//i.test(ua)) return '앱 안 브라우저';
    return null;   // 크롬·사파리(아이폰)·그 밖은 그대로
  }
  const onAndroid = () => /Android/i.test(navigator.userAgent);
  function tipBars() {
    // v7.2: 확장프로그램 업데이트·"크롬으로 바꾸세요" 잔소리는 없앰 (웨일·엣지도 알림·앱 설치가 그대로 됨)
    // 알림이 실제로 안 되는 휴대폰 앱 안 브라우저(카톡·네이버 앱 등)에서만 안내
    const ua = navigator.userAgent;
    if (!/KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(ua) || /Whale/i.test(ua)) return;
    const kind = browserKind();
    if (!kind || inApp() || snoozed('tip_chrome')) return;
    const url = location.href;
    const intent = onAndroid() ? `intent://${url.replace(/^https?:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end` : '';
    const bar = tipBar('chromeTip', `🌐 지금 <b>${esc(kind)}</b>에서는 알림이 오지 않습니다
      ${intent ? `<a class="tip-btn" href="${esc(intent)}">크롬으로 열기</a>` : '<button type="button" class="tip-btn" data-copy>주소 복사</button>'}`, 'tip_chrome', 7);
    if (!bar) return;
    const cp = bar.querySelector('[data-copy]');
    if (cp) cp.onclick = () => copyText(url.split('#')[0]).then(() => toast('주소를 복사했습니다. 사파리·크롬 주소창에 붙여 넣으세요.'));
  }

  let _hasV64;
  function hasV64() {
    if (_hasV64 === undefined) _hasV64 = sb.from('notifications').select('id').limit(1).then(({ data, error }) => !error && Array.isArray(data));
    return _hasV64;
  }
  async function refreshInbox() {
    if (!(await hasV64())) return;
    const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
    bellUnread = count || 0;
    paintBell();
  }
  function watchInbox(me) {
    hasV64().then(ok => {
      if (!ok) return;
      refreshInbox();
      sb.channel('noti-' + me.id).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + me.id }, ({ new: n }) => {
        bellUnread++; paintBell();
        if (document.visibilityState === 'visible' && !n.url?.startsWith(location.pathname.split('/').pop() + '?')) toast('🔔 ' + n.title);
        const box = document.getElementById('inboxList');
        if (box) box.prepend(inboxItem(n));
      }).subscribe();
    });
  }
  function inboxItem(n) {
    const li = document.createElement('li');
    li.className = 'inbox-item' + (n.read_at ? '' : ' unread');
    li.dataset.id = n.id;
    li.innerHTML = `<b>${esc(n.title)}</b>${n.body ? `<span>${esc(n.body)}</span>` : ''}<time>${esc(fmtDate(n.created_at))}</time>`;
    li.onclick = async () => {
      if (!n.read_at) await sb.rpc('read_notifications', { p_ids: [n.id] });
      if (n.url) location.href = n.url; else { li.classList.remove('unread'); refreshInbox(); }
    };
    return li;
  }
  async function openInbox(profile) {
    if (document.getElementById('inboxDialog')) return;
    const st = await alertState();
    const wrap = document.createElement('div');
    wrap.className = 'modal-back';
    wrap.id = 'inboxDialog';
    wrap.innerHTML = `<div class="card modal inbox-modal">
      <div class="inbox-head"><h2>알림</h2><button class="btn ghost sm" type="button" id="inboxAll">모두 읽음</button><button class="x" type="button" data-close aria-label="닫기">✕</button></div>
      <div class="alert-status ${st === 'on' ? 'ok' : 'off'}"><span>${ALERT_LABEL[st]}</span>
        ${st === 'ask' ? '<button class="btn sm" type="button" id="alertOn">알림 켜기</button>' : ''}
        ${st === 'on' ? '<button class="btn ghost sm" type="button" id="alertTest">시험 보내기</button>' : ''}</div>
      ${ALERT_HELP[st] ? `<div class="alert-help">${ALERT_HELP[st]}</div>` : ''}
      <ul class="inbox-list" id="inboxList"><li class="muted">불러오는 중…</li></ul></div>`;
    document.body.appendChild(wrap);
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
    const on = wrap.querySelector('#alertOn');
    if (on) on.onclick = async () => { if (await enableAlerts(profile)) { close(); openInbox(profile); } };
    const t = wrap.querySelector('#alertTest');
    if (t) t.onclick = testAlert;
    const list = wrap.querySelector('#inboxList');
    if (!(await hasV64())) {
      list.innerHTML = '<li class="notice">알림함은 관리자가 Supabase에서 <b>migrations/012_alerts.sql</b> 을 실행한 뒤에 보입니다.</li>';
      wrap.querySelector('#inboxAll').hidden = true;
      return;
    }
    const { data, error } = await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(50);
    if (error) { list.innerHTML = `<li class="notice">${esc(errMsg(error))}</li>`; return; }
    list.innerHTML = data.length ? '' : '<li class="muted empty-li">아직 받은 알림이 없습니다.</li>';
    data.forEach(n => list.appendChild(inboxItem(n)));
    wrap.querySelector('#inboxAll').onclick = async () => {
      await sb.rpc('read_notifications', { p_ids: null });
      list.querySelectorAll('.unread').forEach(li => li.classList.remove('unread'));
      bellUnread = 0; paintBell();
    };
  }

  // 화면 곳곳의 '내 아바타'(.me-av)를 크기는 그대로 두고 새 모양으로
  function refreshMyAvatars(uid) {
    document.querySelectorAll('.me-av').forEach(el => { el.outerHTML = avatar(uid, parseInt(el.style.width, 10) || 28, 'me-av'); });
  }

  // =====================================================================
  // 채팅 2단계 인증 (v6.7): 무료 OTP 앱(구글 OTP 등). 켠 사람만, 채팅에 들어갈 때만 6자리를 묻는다
  //   DB(014)가 'OTP 확인된 로그인(aal2)'이 아니면 그 사람의 채팅을 내어 주지 않는다
  // =====================================================================
  async function otpFactor() {
    const { data } = await sb.auth.mfa.listFactors();
    return ((data && data.totp) || []).find(f => f.status === 'verified') || null;
  }
  // 6자리 입력 창. 확인을 누르면 check(code) 를 부르고, 오류면 창에 보여주고 다시 받는다
  function otpPrompt({ title, text, check, extra = '' }) {
    return new Promise((resolve) => {
      const w = document.createElement('div');
      w.className = 'modal-back otp-modal';
      w.innerHTML = `<div class="card modal" style="max-width:380px;text-align:center">
        <h2>${title}</h2><p class="muted">${text}</p>${extra}
        <input class="otp-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••" aria-label="OTP 6자리">
        <p class="otp-err" hidden></p>
        <div class="btn-row" style="justify-content:center"><button class="btn" type="button" data-ok>확인</button><button class="btn ghost" type="button" data-cancel>취소</button></div></div>`;
      document.body.appendChild(w);
      const inp = w.querySelector('.otp-input'), err = w.querySelector('.otp-err'), ok = w.querySelector('[data-ok]');
      const done = (v) => { w.remove(); resolve(v); };
      const submit = async () => {
        const code = inp.value.replace(/\D/g, '');
        if (code.length !== 6) { err.hidden = false; err.textContent = '6자리 숫자를 넣어 주세요.'; return; }
        ok.disabled = true;
        try { await check(code); done(true); }
        catch (e) { err.hidden = false; err.textContent = /invalid|expired|code/i.test(e.message || '') ? '코드가 맞지 않습니다. OTP 앱의 지금 숫자를 다시 넣어 주세요.' : errMsg(e); inp.select(); }
        finally { ok.disabled = false; }
      };
      ok.onclick = submit;
      inp.addEventListener('input', () => { if (inp.value.replace(/\D/g, '').length === 6) submit(); });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
      w.querySelector('[data-cancel]').onclick = () => done(false);
      setTimeout(() => inp.focus(), 50);
    });
  }
  async function verifyOtp(factorId, code) {
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId, code });
    if (error) throw error;
  }
  // 채팅 화면에 들어갈 때: OTP 를 켰고 이 로그인에서 아직 확인 안 했으면 6자리를 묻는다
  async function unlockChat() {
    if (!sb.auth.mfa) return true;
    const { data } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    if (!data || data.nextLevel !== 'aal2' || data.currentLevel === 'aal2') return true;
    const f = await otpFactor();
    if (!f) return true;
    return otpPrompt({ title: '🔐 채팅 잠금', text: 'OTP 앱(구글 OTP 등)에 보이는 <b>6자리</b>를 넣어 주세요.<br>이 기기에서는 로그아웃 전까지 다시 묻지 않습니다.', check: (c) => verifyOtp(f.id, c) });
  }
  async function paintOtpRow(row) {
    if (!row) return;
    if (!sb.auth.mfa) { row.innerHTML = '<span class="muted">이 브라우저에서는 쓸 수 없습니다.</span>'; return; }
    const f = await otpFactor().catch(() => null);
    row.innerHTML = f
      ? '<span class="otp-on">켜짐 — 채팅에 들어갈 때 OTP 6자리를 묻습니다</span><button class="btn ghost sm" type="button" data-otp="off">끄기</button>'
      : '<span class="muted">꺼짐 — 켜면 비밀번호가 새도 채팅은 못 봅니다 (무료 OTP 앱 필요)</span><button class="btn sm" type="button" data-otp="on">켜기</button>';
    row.querySelector('[data-otp]').onclick = () => (f ? otpOff(f, row) : otpOn(row));
  }
  async function otpOn(row) {
    // 전에 끝내지 못한 등록이 있으면 정리하고 새로
    const { data: list } = await sb.auth.mfa.listFactors();
    for (const x of ((list && list.all) || []).filter(x => x.status !== 'verified')) await sb.auth.mfa.unenroll({ factorId: x.id });
    const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: '인트라넷 채팅 ' + new Date().toISOString().slice(0, 10) });
    if (error) return toast(errMsg(error), true);
    const ok = await otpPrompt({
      title: '🔐 채팅 2단계 인증 켜기',
      text: '① 휴대폰에 <b>구글 OTP</b>(Google Authenticator) 앱을 설치합니다 (무료)<br>② 앱에서 <b>＋ → QR 코드 스캔</b>으로 아래 그림을 찍습니다<br>③ 앱에 나온 <b>6자리</b>를 넣습니다',
      extra: `<img class="otp-qr" src="${esc(data.totp.qr_code)}" alt="OTP 등록 QR 코드"><p class="muted otp-secret">QR이 안 되면 앱에 이 키를 직접 입력: <code>${esc(data.totp.secret)}</code></p>`,
      check: (c) => verifyOtp(data.id, c),
    });
    if (!ok) { await sb.auth.mfa.unenroll({ factorId: data.id }).catch(() => {}); return; }
    toast('🔐 채팅 2단계 인증을 켰습니다. 다른 기기에서는 채팅에 들어갈 때 6자리를 묻습니다.');
    paintOtpRow(row);
  }
  async function otpOff(f, row) {
    const ok = await otpPrompt({
      title: '🔓 2단계 인증 끄기', text: '본인 확인을 위해 OTP 앱의 <b>6자리</b>를 넣어 주세요.',
      check: async (c) => { await verifyOtp(f.id, c); const { error } = await sb.auth.mfa.unenroll({ factorId: f.id }); if (error) throw error; await sb.auth.refreshSession(); },
    });
    if (ok) { toast('2단계 인증을 껐습니다.'); paintOtpRow(row); }
  }

  // ----- 내 정보: 아바타(사진·캐릭터) · 화면 테마 · 비밀번호 -----
  function openProfileDialog(profile) {
    if (document.getElementById('meDialog')) return;
    const me = people[profile.id] || profile;
    const wrap = document.createElement('div');
    wrap.id = 'meDialog';
    wrap.className = 'modal-back';
    let theme = 'light';
    try { theme = localStorage.getItem('intranet_theme') === 'dark' ? 'dark' : 'light'; } catch {}
    wrap.innerHTML = `
      <div class="card modal me-modal">
        <div class="me-head"><span id="meAvPreview">${avatar(me, 64)}</span><div><h2>${esc(me.name)}</h2><p class="muted">${esc([me.dept, me.email].filter(Boolean).join(' · '))}</p></div></div>
        <h3>아바타</h3>
        ${'avatar' in me ? '' : '<div class="notice" style="margin:0 0 8px">⚠️ 아바타 저장은 관리자가 Supabase에서 <b>migrations/010_v6.sql</b> 을 실행한 뒤에 됩니다. 실행 후 화면 위 [업데이트] 또는 새로고침하세요.</div>'}
        <div class="av-grid${'avatar' in me ? '' : ' av-off'}">
          <label class="av-pick av-photo" title="사진 올리기">📷<span>사진</span><input type="file" id="avFile" accept="image/*" hidden></label>
          ${Object.keys(CHARS).map(k => `<button type="button" class="av-pick${me.avatar === 'char:' + k ? ' on' : ''}" data-char="${k}" title="${k}">${avatar({ id: me.id, name: me.name, avatar: 'char:' + k }, 40)}</button>`).join('')}
          <button type="button" class="av-pick${!me.avatar ? ' on' : ''}" data-char="" title="이름 글자">${avatar({ id: me.id, name: me.name }, 40)}</button>
        </div>
        <h3>글자 크기</h3>
        <div class="seg" id="fsSeg">${[['1', '보통'], ['2', '크게'], ['3', '아주 크게']].map(([k, v]) => `<button type="button" data-fs="${k}"${(document.documentElement.dataset.fs || '1') === k ? ' class="on"' : ''}>${v}</button>`).join('')}</div>
        <h3>화면</h3>
        <div class="seg" id="themeSeg">${[['light', '밝게'], ['dark', '어둡게']].map(([k, v]) => `<button type="button" data-theme="${k}"${theme === k ? ' class="on"' : ''}>${v}</button>`).join('')}</div>
        ${window.Xmas && Xmas.season ? `<h3>크리스마스 장식</h3>
        <div class="seg" id="xmasSeg"><button type="button" data-x="1"${Xmas.on ? ' class="on"' : ''}>켜기 ☃️</button><button type="button" data-x="0"${Xmas.on ? '' : ' class="on"'}>끄기</button></div>` : ''}
        <h3>채팅 2단계 인증</h3>
        <div class="otp-row" id="otpRow"><span class="muted">확인 중…</span></div>
        <div class="btn-row">
          <button class="btn ghost" type="button" id="pwOpen">비밀번호 변경</button>
          <button class="btn" type="button" data-close style="margin-left:auto">닫기</button>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    const close = () => wrap.remove();
    wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
    wrap.querySelector('#pwOpen').onclick = () => { close(); openPasswordDialog(); };
    paintOtpRow(wrap.querySelector('#otpRow'));
    const xs = wrap.querySelector('#xmasSeg');
    if (xs) xs.onclick = (e) => {
      const b = e.target.closest('[data-x]'); if (!b) return;
      Xmas.set(b.dataset.x === '1');
      xs.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
    };
    wrap.querySelector('#fsSeg').onclick = (e) => {
      const b = e.target.closest('[data-fs]'); if (!b) return;
      if (b.dataset.fs === '1') delete document.documentElement.dataset.fs; else document.documentElement.dataset.fs = b.dataset.fs;
      try { b.dataset.fs === '1' ? localStorage.removeItem('intranet_fs') : localStorage.setItem('intranet_fs', b.dataset.fs); } catch {}
      wrap.querySelectorAll('#fsSeg button').forEach(x => x.classList.toggle('on', x === b));
      window.dispatchEvent(new Event('resize'));
    };
    wrap.querySelector('#themeSeg').onclick = (e) => {
      const b = e.target.closest('[data-theme]'); if (!b) return;
      setTheme(b.dataset.theme);
      wrap.querySelectorAll('#themeSeg button').forEach(x => x.classList.toggle('on', x === b));
    };
    const save = async (val) => {
      if (!('avatar' in me)) return toast('아바타 저장은 관리자가 Supabase에서 migrations/010_v6.sql 을 실행한 뒤에 됩니다.', true);
      const { error } = await sb.rpc('set_avatar', { p: val || null });
      if (error) return toast(errMsg(error), true);
      me.avatar = val || null; remember([me]);
      await signAvatars([me]);
      wrap.querySelector('#meAvPreview').innerHTML = avatar(me, 64);
      wrap.querySelectorAll('.av-pick[data-char]').forEach(b => b.classList.toggle('on', (b.dataset.char ? 'char:' + b.dataset.char : '') === (val || '')));
      refreshMyAvatars(me.id);
      toast('아바타를 바꿨습니다.');
    };
    wrap.querySelectorAll('.av-pick[data-char]').forEach(b => (b.onclick = () => save(b.dataset.char ? 'char:' + b.dataset.char : '')));
    wrap.querySelector('#avFile').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (!('avatar' in me)) return toast('아바타 저장은 관리자가 Supabase에서 migrations/010_v6.sql 을 실행한 뒤에 됩니다.', true);
      try {
        // 정사각형으로 잘라 256px JPEG 로 줄여서 올린다 (원본 사진은 올리지 않음)
        const bmp = await createImageBitmap(f);
        const side = Math.min(bmp.width, bmp.height), cv = document.createElement('canvas');
        cv.width = cv.height = 256;
        cv.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
        const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.86));
        const path = `${me.id}/avatar-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.jpg`;
        const { error } = await sb.storage.from('docs').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
        if (error) return toast(errMsg(error), true);
        const old = me.avatar;
        await save('img:' + path);
        if (old && old.startsWith('img:')) sb.storage.from('docs').remove([old.slice(4)]).catch(() => {});
      } catch (err) { toast('사진을 읽지 못했습니다. JPG·PNG 사진을 골라 주세요.', true); }
    };
  }

  // ----- ✉️ 우편 전송 애니메이션: 버튼에서 봉투가 날아가 받는 사람(또는 메뉴)으로 -----
  function sendMail(from, opts = {}) {
    try {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { if (opts.label) toast(opts.label); return; }
      const src = (from && from.getBoundingClientRect) ? from.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
      const target = (opts.to && document.querySelector(opts.to)) || document.querySelector('.tabbar a.on, .topbar nav a.on') || document.querySelector('.brand');
      const dst = target ? target.getBoundingClientRect() : { left: 20, top: 20, width: 0, height: 0 };
      const x0 = src.left + src.width / 2, y0 = src.top + src.height / 2;
      const x1 = dst.left + dst.width / 2, y1 = dst.top + dst.height / 2;
      const el = document.createElement('div');
      el.className = 'mail-fly' + (opts.small ? ' small' : '');
      el.innerHTML = opts.small ? '<span>🕊️</span>' : '<span class="env"><b class="flap"></b><b class="body"></b><b class="seal">✉️</b></span>';
      el.style.left = x0 + 'px'; el.style.top = y0 + 'px';
      document.body.appendChild(el);
      const lift = Math.min(240, Math.abs(x1 - x0) * 0.4 + 120);
      const anim = el.animate([
        { transform: 'translate(-50%,-50%) scale(.4) rotate(0deg)', opacity: 0 },
        { transform: 'translate(-50%,-50%) scale(1.1) rotate(-6deg)', opacity: 1, offset: 0.18 },
        { transform: `translate(calc(-50% + ${(x1 - x0) * 0.5}px), calc(-50% + ${(y1 - y0) * 0.5 - lift}px)) scale(.9) rotate(${x1 > x0 ? 18 : -18}deg)`, opacity: 1, offset: 0.6 },
        { transform: `translate(calc(-50% + ${x1 - x0}px), calc(-50% + ${y1 - y0}px)) scale(.25) rotate(0deg)`, opacity: 0.2 },
      ], { duration: opts.small ? 650 : 1100, easing: 'cubic-bezier(.45,.05,.35,1)' });
      anim.onfinish = () => {
        el.remove();
        if (target) { target.classList.remove('mail-hit'); void target.offsetWidth; target.classList.add('mail-hit'); }
        if (opts.label) {
          const b = document.createElement('div');
          b.className = 'mail-done'; b.textContent = opts.label;
          b.style.left = x1 + 'px'; b.style.top = y1 + 'px';
          document.body.appendChild(b);
          setTimeout(() => b.remove(), 1600);
        }
      };
    } catch {}
  }

  // ----- 휴대폰 푸시 구독 (앱을 꺼 둬도 알림) -----
  function b64ToBytes(b64) {
    const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(s, c => c.charCodeAt(0));
  }
  // 알림 공개키: DB(push_keys, 013)에 있으면 그것, 없으면 config.js 값
  let _pushKey;
  async function pushKey() {
    if (_pushKey === undefined) {
      const { data, error } = await sb.rpc('push_public_key');
      _pushKey = (!error && data) || cfg.VAPID_PUBLIC_KEY || '';
    }
    return _pushKey;
  }
  function sameKey(sub, key) {
    const a = sub && sub.options && sub.options.applicationServerKey;
    if (!a) return true;   // 알 수 없으면 그대로 둔다
    const x = new Uint8Array(a), y = b64ToBytes(key);
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }
  async function subscribePush(me) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (Notification.permission !== 'granted' || !(await hasV3())) return;
    const key = await pushKey();
    if (!key) return;
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    // 예전 키로 등록된 기기: 지우고 새 키로 다시 등록 (권한은 이미 있으니 묻지 않음)
    if (sub && !sameKey(sub, key)) {
      await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
    sub = sub || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    const j = sub.toJSON();
    await sb.from('push_subscriptions').upsert({ endpoint: j.endpoint, user_id: me.id, p256dh: j.keys.p256dh, auth: j.keys.auth });
  }
  async function unsubscribePush() {
    try {
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) { await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint); await sub.unsubscribe(); }
    } catch {}
  }

  // ----- 새 문서·내 컨펌 차례 알림 (창이 열려 있는 동안 1분마다 확인) -----
  const WATCH_KEY = 'intranet_watch';
  function notify(title, body, docId, url) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const n = new Notification(title, { body, icon: 'icons/icon-192.png', tag: `${title}-${docId}` });
    n.onclick = () => { window.focus(); location.href = url || `doc.html?id=${encodeURIComponent(docId)}`; n.close(); };
  }

  // 오늘·내일 기일은 하루에 한 번씩 알린다
  async function checkEvents() {
    if (!(await hasV2())) return;
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(start); end.setDate(end.getDate() + 2);
    const { data, error } = await sb.from('events').select('id,title,starts_at,all_day,kind,location').gte('starts_at', start.toISOString()).lt('starts_at', end.toISOString());
    if (error || !data) return;
    const todayKey = start.toISOString().slice(0, 10);
    let done = [];
    try { done = JSON.parse(localStorage.getItem('intranet_ev_notified') || '[]'); } catch {}
    done = done.filter(k => k.endsWith(todayKey));
    data.forEach(e => {
      const key = `${e.id}:${todayKey}`;
      if (done.includes(key)) return;
      const d = new Date(e.starts_at);
      const isToday = d.toDateString() === new Date().toDateString();
      const when = e.all_day ? '종일' : d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
      notify(`📅 ${isToday ? '오늘' : '내일'} ${EVENT_KIND[e.kind] || '일정'}: ${e.title}`, [when, e.location].filter(Boolean).join(' · '), e.id, 'calendar.html');
      done.push(key);
    });
    try { localStorage.setItem('intranet_ev_notified', JSON.stringify(done)); } catch {}
  }

  // 새 버전이 배포되면 저절로 바꾼다 (v7.3)
  //   쓰던 글이 없으면 바로 새로고침, 입력 중이면 기다렸다가 화면을 떠날 때(다른 창으로 갈 때) 적용
  //   바뀐 뒤엔 "새 버전으로 업데이트됐습니다" 한 줄만 보여 준다
  let pendingVersion = null;
  function busyTyping() {
    const a = document.activeElement;
    if (a && (a.isContentEditable || (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'button' && a.type !== 'checkbox'))) return true;
    if (document.querySelector('.modal-back, dialog[open]')) return true;
    return [...document.querySelectorAll('textarea, input[type=text], input:not([type])')].some(el => el.value && el.value !== el.defaultValue && !el.closest('[data-search]') && el.type !== 'search');
  }
  async function applyUpdate(version) {
    try { sessionStorage.setItem('intranet_updated_to', version); } catch {}
    try {
      if (window.caches) await Promise.all((await caches.keys()).map(k => caches.delete(k)));
      const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update();
    } catch {}
    location.reload();
  }
  async function checkVersion() {
    try {
      const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const { version } = await res.json();
      if (!version || version === APP_VERSION) return;
      // 같은 새 버전으로 이미 한 번 새로고침했는데도 그대로면(캐시 문제) 무한 반복하지 않고 버튼만
      let tried = null; try { tried = sessionStorage.getItem('intranet_updated_to'); } catch {}
      if (tried !== version && (document.hidden || !busyTyping())) return applyUpdate(version);
      pendingVersion = version;
      if (document.getElementById('updateBar')) return;
      const bar = document.createElement('div');
      bar.id = 'updateBar';
      bar.innerHTML = `새 버전(${esc(version)})이 나왔습니다. 쓰던 내용을 마치면 저절로 바뀝니다. <button type="button">지금 업데이트</button>`;
      bar.querySelector('button').onclick = () => applyUpdate(version);
      document.body.prepend(bar);
    } catch {}
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden && pendingVersion && !busyTyping()) applyUpdate(pendingVersion); });
  try {
    const done = sessionStorage.getItem('intranet_updated_to');
    if (done === APP_VERSION) {
      sessionStorage.removeItem('intranet_updated_to');
      const show = () => toast(`✨ 새 버전(${APP_VERSION})으로 자동 업데이트됐습니다`);
      document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', () => setTimeout(show, 800)) : setTimeout(show, 800);
    }
  } catch {}

  // 앱 아이콘·확장 아이콘 숫자 = 내 컨펌 대기 + 안 읽은 채팅
  const badgeState = { confirm: 0, chat: 0 };
  function pushBadge() {
    const n = badgeState.confirm + badgeState.chat;
    setBadge(n);
    // 크롬 확장프로그램이 있으면 툴바 아이콘에도 숫자를 표시
    window.postMessage({ type: 'intranet-badge', count: n }, location.origin);
    document.querySelectorAll('.chat-badge').forEach(el => { el.textContent = badgeState.chat > 99 ? '99+' : String(badgeState.chat); el.hidden = !badgeState.chat; });
  }

  function startWatch(me) {
    let state = null;
    try { state = JSON.parse(localStorage.getItem(WATCH_KEY) || 'null'); } catch {}
    if (!state || state.user !== me.id) state = null;

    async function check() {
      const [steps, docs] = await Promise.all([
        sb.from('approval_steps').select('id,doc_id,documents(title)').eq('approver_id', me.id).eq('state', 'current'),
        sb.from('documents').select('id,title,uploader_id,created_at').order('created_at', { ascending: false }).limit(20),
      ]);
      if (steps.error || docs.error) return;
      const stepIds = steps.data.map(s => s.id);
      const lastDocAt = docs.data[0] ? docs.data[0].created_at : '';
      // 처음 한 번은 기준만 잡고 알리지 않는다
      if (state) {
        const myTurn = steps.data.filter(s => !state.steps.includes(s.id));
        // 변호사님께는 '검토 부탁드립니다', 나머지는 'OOO님, 컨펌 부탁드립니다'
        myTurn.forEach(s => notify(me.title === '변호사' ? `⚖️ ${honor(me)}, 검토 부탁드립니다` : `✍️ ${honor(me)}, 컨펌 부탁드립니다`, (s.documents && s.documents.title) || '', s.doc_id));
        docs.data.filter(d => d.created_at > state.lastDocAt && d.uploader_id !== me.id && !myTurn.some(s => s.doc_id === d.id))
          .forEach(d => notify('📄 새 문서가 올라왔습니다', d.title, d.id));
      }
      const prevAt = state ? state.lastDocAt : '';
      state = { user: me.id, steps: stepIds, lastDocAt: lastDocAt > prevAt ? lastDocAt : prevAt };
      try { localStorage.setItem(WATCH_KEY, JSON.stringify(state)); } catch {}
      badgeState.confirm = stepIds.length;
      document.querySelectorAll('.turn-badge').forEach(el => { el.textContent = stepIds.length; el.hidden = !stepIds.length; });
      pushBadge();
      // 메뉴의 '안 읽은 문서' 숫자 (최근 문서 중 내가 아직 안 연 것)
      const [recent, seen] = await Promise.all([
        sb.from('documents').select('id,uploader_id,group_id,version').order('created_at', { ascending: false }).limit(200),
        sb.from('document_views').select('doc_id').eq('user_id', me.id),
      ]);
      if (!recent.error && !seen.error) {
        const seenSet = new Set((seen.data || []).map(v => v.doc_id));
        const latest = {};
        (recent.data || []).forEach(d => { const g = d.group_id || d.id; if (!latest[g] || d.version > latest[g].version) latest[g] = d; });
        const n = Object.values(latest).filter(d => d.uploader_id !== me.id && !seenSet.has(d.id)).length;
        document.querySelectorAll('.unread-badge').forEach(el => { el.textContent = n > 99 ? '99+' : n; el.hidden = !n; });
      }
    }
    // v3: 나에게 온 새 업무 지시 · 새 공지
    const WATCH3 = 'intranet_watch3';
    async function checkV3() {
      if (!(await hasV3())) return;
      let st = null;
      try { st = JSON.parse(localStorage.getItem(WATCH3) || 'null'); } catch {}
      if (st && st.user !== me.id) st = null;
      const [t, n] = await Promise.all([
        sb.from('tasks').select('id,title,due_date,created_by').eq('assignee_id', me.id).neq('status', 'done'),
        sb.from('notices').select('id,title,created_by').order('created_at', { ascending: false }).limit(20),
      ]);
      if (t.error || n.error) return;
      if (st) {
        t.data.filter(x => !st.tasks.includes(x.id) && x.created_by !== me.id)
          .forEach(x => notify(`📌 새 업무: ${x.title}`, x.due_date ? `마감 ${x.due_date}` : '', x.id, 'tasks.html'));
        n.data.filter(x => !st.notices.includes(x.id) && x.created_by !== me.id)
          .forEach(x => notify(`📢 공지: ${x.title}`, '', x.id, `notices.html#${x.id}`));
      }
      try { localStorage.setItem(WATCH3, JSON.stringify({ user: me.id, tasks: t.data.map(x => x.id), notices: n.data.map(x => x.id) })); } catch {}
    }
    // 내 문서·내가 관여한 문서의 새 코멘트, 내 문서를 누가 열어봤는지, 컨펌·반려 결과
    const WATCH_ACT = 'intranet_watch_act';
    async function checkActivity() {
      let st = null;
      try { st = JSON.parse(localStorage.getItem(WATCH_ACT) || 'null'); } catch {}
      if (st && st.user !== me.id) st = null;
      // 서버 시각 기준 커서: 처음엔 지금, 이후엔 마지막으로 본 코멘트·열람 시각
      const since = st ? st.since : new Date().toISOString();
      const [mine, myCm, mySteps] = await Promise.all([
        sb.from('documents').select('id,title,status').eq('uploader_id', me.id).order('created_at', { ascending: false }).limit(200),
        sb.from('comments').select('doc_id').eq('user_id', me.id).limit(500),
        sb.from('approval_steps').select('doc_id').eq('approver_id', me.id).limit(500),
      ]);
      if (mine.error || myCm.error || mySteps.error) return;
      const myIds = mine.data.map(d => d.id);
      const related = [...new Set([...myIds, ...myCm.data.map(r => r.doc_id), ...mySteps.data.map(r => r.doc_id)])];
      // 다른 문서라도 나를 @언급한 코멘트
      let mention = { data: [] };
      try {
        if (me.name) mention = await sb.from('comments').select('id,doc_id,body,user_id,created_at,profiles!comments_user_id_fkey(name),documents(title)')
          .ilike('body', `%@${me.name}%`).neq('user_id', me.id).gt('created_at', since).limit(10);
      } catch (e) { console.warn('멘션 확인 실패', e); }
      const [cm, vw] = await Promise.all([
        related.length ? sb.from('comments').select('id,doc_id,body,user_id,created_at,profiles!comments_user_id_fkey(name),documents(title)')
          .in('doc_id', related).neq('user_id', me.id).gt('created_at', since).order('created_at') : { data: [] },
        myIds.length ? sb.from('document_views').select('doc_id,user_id,first_viewed_at,profiles(name),documents(title)')
          .in('doc_id', myIds).neq('user_id', me.id).gt('first_viewed_at', since) : { data: [] },
      ]);
      // 하나가 실패해도 나머지 알림(열람·컨펌 결과)은 계속 보낸다
      if (cm.error) { console.warn('코멘트 확인 실패', cm.error.message); cm.data = []; }
      if (vw.error) { console.warn('열람 확인 실패', vw.error.message); vw.data = []; }
      if (mention.error) { console.warn('멘션 확인 실패', mention.error.message); mention.data = []; }
      const status = Object.fromEntries(mine.data.map(d => [d.id, d.status]));
      if (st) {
        const mentioned = new Set((mention.data || []).map(c => c.id));
        (mention.data || []).forEach(c => notify(`📣 ${(c.profiles && c.profiles.name) || ''}님이 언급: ${(c.documents && c.documents.title) || ''}`, c.body.slice(0, 80), c.doc_id));
        cm.data.filter(c => !mentioned.has(c.id)).forEach(c => notify(`💬 ${(c.profiles && c.profiles.name) || ''}: ${(c.documents && c.documents.title) || ''}`, (c.body || '📎 첨부').slice(0, 80), c.doc_id));
        vw.data.forEach(v => notify(`👀 ${(v.profiles && v.profiles.name) || ''}님이 확인했습니다`, (v.documents && v.documents.title) || '', v.doc_id));
        mine.data.filter(d => st.status[d.id] === 'pending' && d.status !== 'pending')
          .forEach(d => notify(d.status === 'approved' ? `🎉 최종 컨펌완료: ${d.title}` : `↩️ 반려: ${d.title}`, '', d.id));
      }
      const next = [since, ...cm.data.map(c => c.created_at), ...vw.data.map(v => v.first_viewed_at), ...(mention.data || []).map(c => c.created_at)]
        .reduce((a, b) => (new Date(b) > new Date(a) ? b : a));
      try { localStorage.setItem(WATCH_ACT, JSON.stringify({ user: me.id, since: next, status })); } catch {}
    }
    // v4: 접속 상태 기록 + 안 읽은 채팅 수 + 새 메시지 PC 알림
    const WATCH_CHAT = 'intranet_watch_chat';
    async function checkChat() {
      if (!(await hasV4())) return;
      const ext = document.documentElement.dataset.intranetExt === '1';
      sb.rpc('touch_presence', { p_client: isStandalone ? 'app' : ext ? 'ext' : 'web', p_ua: navigator.userAgent.slice(0, 300) }).then(() => {}, () => {});
      const { data: un } = await sb.rpc('chat_unread');
      badgeState.chat = (un || []).reduce((a, r) => a + (r.unread || 0), 0);
      pushBadge();
      let st = null;
      try { st = JSON.parse(localStorage.getItem(WATCH_CHAT) || 'null'); } catch {}
      if (st && st.user !== me.id) st = null;
      const since = st ? st.since : new Date().toISOString();
      const { data, error } = await sb.from('chat_messages').select('id,room_id,user_id,body,attachments,created_at,profiles(name),chat_rooms(kind,name)')
        .gt('created_at', since).neq('user_id', me.id).is('deleted_at', null).order('created_at').limit(20);
      if (error) return;
      const watching = (id) => /chat\.html$/.test(location.pathname) && window.__chatRoom === id && !document.hidden;
      if (st) (data || []).filter(m => !watching(m.room_id)).forEach(m => {
        const room = m.chat_rooms || {};
        const who = (m.profiles && m.profiles.name) || '';
        notify(`💬 ${who}${room.kind && room.kind !== 'dm' ? ` (${room.name || ''})` : ''}`,
          (/^\[뚱철이:([^\]]{1,10})\]$/.test((m.body || '').trim()) ? `🐷 이모티콘(${RegExp.$1})` : (m.body || '').slice(0, 80)) || '📎 첨부', m.room_id, `chat.html#${m.room_id}`);
      });
      const next = [since, ...(data || []).map(m => m.created_at)].reduce((a, b) => (new Date(b) > new Date(a) ? b : a));
      try { localStorage.setItem(WATCH_CHAT, JSON.stringify({ user: me.id, since: next })); } catch {}
    }
    refreshChat = () => checkChat().catch(() => {});
    const safeCheck = () => {
      check().catch(e => console.warn('알림 확인 실패', e));
      checkChat().catch(e => console.warn('채팅 확인 실패', e));
      checkActivity().catch(e => console.warn('코멘트·열람 확인 실패', e));
      checkEvents().catch(e => console.warn('일정 확인 실패', e));
      checkV3().catch(e => console.warn('업무·공지 확인 실패', e));
    };
    safeCheck();
    setInterval(safeCheck, 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { safeCheck(); checkVersion(); } });
    checkVersion();
    setInterval(checkVersion, 5 * 60 * 1000);
  }

  function showFatal(html) {
    const main = document.querySelector('main') || document.body;
    main.innerHTML = `<div class="card">${html}</div>`;
  }

  // =====================================================================
  // 어느 화면에서나 쓰는 AI 비서 (오른쪽 아래 버튼 → 옆 창)
  //   사내 자료(문서·자료실·사건·공문·공지·업무·일정)를 찾아 읽고 답한다.
  //   자료는 질문한 사람이 볼 수 있는 것만 나온다(서버가 본인 로그인으로 읽는다).
  //   대화는 AI 도우미 화면의 대화 목록에도 남아, "크게 열기"로 이어 갈 수 있다.
  // =====================================================================
  // ───────────── 조절판 ─────────────
  /** AI 비서 버튼을 띄우지 않는 화면 (AI 도우미 화면은 그 자체가 AI 창이다) */
  const AI_DOCK_SKIP = ['ai.html', 'login.html', 'help.html'];
  /** 화면을 옮겨 다녀도 이어지도록 기억해 두는 대화의 최대 글자 수 */
  const AI_DOCK_KEEP_CHARS = 60000;
  // ─────────────────────────────────
  // =====================================================================
  // 파일 본문 색인: PDF·글 파일의 글자를 뽑아 DB(file_texts)에 넣어 둔다
  //   → 통합 검색과 AI 비서가 "파일 속 낱말"로 찾을 수 있다.
  //   누가 시키지 않아도, 로그인한 화면이 한가할 때 아직 안 뽑은 파일을 몇 개씩 처리한다.
  //   읽을 수 있는 사람은 그 파일을 볼 수 있는 사람뿐이다(DB 보안 규칙).
  // =====================================================================
  // ───────────── 조절판 ─────────────
  /** 화면을 한 번 열 때 처리하는 파일 수 */
  const INDEX_PER_VISIT = 2;
  /** 화면을 연 뒤 색인을 시작하기까지 기다리는 시간(밀리초) */
  const INDEX_DELAY_MS = 8000;
  /** 색인하는 파일 최대 크기: PC / 휴대폰(데이터 절약) */
  const INDEX_MAX_BYTES_PC = 30 * 1024 * 1024, INDEX_MAX_BYTES_PHONE = 5 * 1024 * 1024;
  /** 파일 하나에서 저장하는 최대 글자 수 · 읽는 최대 쪽수 */
  const INDEX_MAX_CHARS = 200000, INDEX_MAX_PAGES = 300;
  /** pdf.js 주소 (viewer.js 와 같은 판) */
  const INDEX_PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
  // ─────────────────────────────────
  /** 파일에서 글자를 뽑는다. 돌려주는 값: { body, pages } · 못 읽는 형식이면 null */
  async function fileText(blob, name) {
    const ext = ((String(name || '').match(/\.([A-Za-z0-9]{1,8})$/) || [, ''])[1]).toLowerCase();
    const tidy = (t) => t.replace(/\u0000/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, INDEX_MAX_CHARS);
    if (ext === 'pdf') {
      await loadScript(INDEX_PDFJS + 'pdf.min.js');
      const lib = window.pdfjsLib;
      if (!lib || !lib.getDocument) throw new Error('pdf.js 를 불러오지 못했습니다');
      lib.GlobalWorkerOptions.workerSrc = INDEX_PDFJS + 'pdf.worker.min.js';
      const pdf = await lib.getDocument({ data: await blob.arrayBuffer() }).promise;
      let out = '';
      const n = Math.min(pdf.numPages, INDEX_MAX_PAGES);
      for (let i = 1; i <= n && out.length < INDEX_MAX_CHARS; i++) {
        const page = await pdf.getPage(i);
        const tc = await page.getTextContent();
        const line = tc.items.map(it => it.str + (it.hasEOL ? '\n' : ' ')).join('').trim();
        if (line) out += `\n\n[${i}쪽]\n` + line;       // 쪽 표시를 남겨 두면 검색 결과와 AI 가 쪽수를 말할 수 있다
        page.cleanup();
      }
      const pages = pdf.numPages;
      try { await pdf.destroy(); } catch {}
      return { body: tidy(out), pages };
    }
    if (['txt', 'md', 'csv'].includes(ext)) return { body: tidy(await blob.text()), pages: null };
    if (ext === 'html' || ext === 'htm') {
      const doc = new DOMParser().parseFromString(await blob.text(), 'text/html');
      doc.querySelectorAll('script, style, noscript').forEach(e => e.remove());
      return { body: tidy((doc.body && doc.body.textContent) || ''), pages: null };
    }
    return null;
  }
  /** 저장소의 파일 하나를 내려받아 글자를 뽑아 넣는다. 성공하면 true */
  async function indexFile(path, name) {
    const { data: blob, error } = await sb.storage.from('docs').download(path);
    if (error || !blob) return false;
    let t = null;
    try { t = await fileText(blob, name); } catch (e) { console.warn('본문 색인 실패', name, e); t = { body: '', pages: null }; }   // 깨진 파일은 빈 것으로 남겨 다시 시도하지 않는다
    if (!t) return false;
    const { error: e2 } = await sb.from('file_texts').insert({ path, name: String(name || '').slice(0, 200), pages: t.pages, chars: t.body.length, body: t.body });
    return !e2 || e2.code === '23505';            // 이미 있으면(다른 사람이 먼저 넣음) 된 것으로 본다
  }
  /** 화면이 한가할 때 아직 안 뽑은 파일을 몇 개 처리한다 (기능이 없는 DB 면 조용히 넘어간다) */
  function indexSoon() {
    setTimeout(async () => {
      try {
        if (document.hidden) return;
        const conn = navigator.connection || {};
        const phone = window.innerWidth < 900 || conn.saveData === true;
        const max = phone ? INDEX_MAX_BYTES_PHONE : INDEX_MAX_BYTES_PC;
        const { data, error } = await sb.rpc('files_to_index', { p_limit: INDEX_PER_VISIT + 3 });
        if (error || !Array.isArray(data)) return;
        let done = 0;
        for (const f of data) {
          if (done >= INDEX_PER_VISIT) break;
          if (f.size && f.size > max) continue;
          if (await indexFile(f.path, f.name)) done++;
        }
      } catch (e) { console.warn('본문 색인', e); }
    }, INDEX_DELAY_MS);
  }

  // ───────────── AI 답 받기 (AI 도우미 화면과 AI 비서 창이 함께 쓴다) ─────────────
  /** 답이 길어 서버가 "이어서"를 부를 때 화면이 다시 부르는 최대 횟수 */
  const AI_MAX_CONT = 8;
  /** 연결이 끊겼을 때 서버에 저장된 답을 확인하는 간격(밀리초) */
  const AI_POLL_MS = 4000;
  /** 이 시간 동안 서버 쪽에 아무 변화가 없으면 서버 작업이 멈춘 것으로 보고 이어서 부른다(밀리초) */
  const AI_STALE_MS = 45000;
  /** 끊긴 답을 기다려 주는 최대 시간(밀리초) */
  const AI_RECOVER_MS = 240000;
  async function aiCall(body) {
    const { data } = await sb.auth.getSession();
    const token = data && data.session ? data.session.access_token : '';
    return fetch(`${cfg.SUPABASE_URL}/functions/v1/ai`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, apikey: cfg.SUPABASE_ANON_KEY, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  // 답이 조각으로 온다: 조각마다 on(이름, 내용)을 부른다
  async function aiReadEvents(res, on) {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let k;
      while ((k = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, k); buf = buf.slice(k + 2);
        const ev = (block.match(/^event: (.*)$/m) || [])[1], d = (block.match(/^data: (.*)$/m) || [])[1];
        if (ev && d) { try { on(ev, JSON.parse(d)); } catch (e) { console.error(e); } }
      }
    }
  }
  // 연결이 끊긴 뒤: 서버는 답을 끝까지 만들어 저장한다. 저장된 것을 확인해 가져온다.
  //   돌려주는 값: { text } 답 완성 · { stale: true } 서버 작업이 멈춤(이어서 불러야 함) · { failed: true } 답 없이 끝남
  async function aiWaitSaved(chatId, onSofar) {
    const t0 = Date.now();
    let stamp = null, sameSince = Date.now();
    while (Date.now() - t0 < AI_RECOVER_MS) {
      await new Promise(r => setTimeout(r, AI_POLL_MS));
      let data = null;
      try { ({ data } = await sb.from('ai_chats').select('turns,updated_at,sofar:pending->>text').eq('id', chatId).maybeSingle()); } catch { continue; }
      if (!data) continue;
      const sofar = 'sofar' in data ? data.sofar : (data.pending ? (data.pending.text || '') : null);
      if (sofar == null) {
        const last = (data.turns || []).at(-1);
        return last && last.role === 'assistant' ? { text: last.text } : { failed: true };
      }
      if (sofar) onSofar(sofar);
      if (data.updated_at !== stamp) { stamp = data.updated_at; sameSince = Date.now(); }
      else if (Date.now() - sameSince > AI_STALE_MS) return { stale: true };
    }
    return { failed: true };
  }
  /** 질문을 보내고 답을 끝까지 받는다. on.chat(정보) · on.text(지금까지의 답) · on.status(진행 문구). 돌려주는 값: { text, chatId } */
  async function aiAsk(body, on) {
    let text = '', chatId = body.chat_id || null, again = true, guard = 0, rescued = 0;
    while (again && guard++ < AI_MAX_CONT) {
      again = false;
      let ended = false, serverErr = null;
      try {
        const res = await aiCall(body);
        if (!(res.headers.get('content-type') || '').includes('event-stream')) {
          const j = await res.json().catch(() => ({}));
          if (j.done) break;
          if (!j.busy) serverErr = j.error || `서버 오류 (${res.status})`;
        } else {
          await aiReadEvents(res, (ev, d) => {
            if (ev === 'chat') { chatId = d.chat_id; on.chat(d); if (d.sofar) { text = d.sofar; on.text(text); } }
            else if (ev === 'delta') { text += d.t; on.text(text); }
            else if (ev === 'status') { on.status(String(d.t || '')); }
            else if (ev === 'continue') { again = true; ended = true; }
            else if (ev === 'done') { text = d.text; on.text(text); ended = true; }
            else if (ev === 'error') { serverErr = d.msg; ended = true; }
          });
        }
      } catch (e) {
        if (!chatId) throw new Error('연결이 끊겨 질문을 보내지 못했습니다. 다시 보내 주세요.');
        console.warn('AI 연결 끊김', e);
      }
      if (serverErr) throw new Error(serverErr);
      if (!ended) {
        // 답이 오다가 연결이 끊겼다 (휴대폰 화면 전환·통신 전환 등)
        if (!chatId) throw new Error('연결이 끊겨 질문을 보내지 못했습니다. 다시 보내 주세요.');
        on.status('연결이 끊겨 답을 다시 받는 중');
        const r = await aiWaitSaved(chatId, (sofar) => { text = sofar; on.text(text); on.status('연결이 끊겨 답을 다시 받는 중'); });
        if (r.text != null) { text = r.text; on.text(text); break; }
        if (r.stale && rescued++ < 2) again = true;
        else throw new Error('연결이 끊겨 답을 끝까지 받지 못했습니다. 잠시 뒤 AI 도우미 화면의 대화 목록에서 확인해 주세요.');
      }
      body = { action: 'chat', chat_id: chatId, cont: true };
    }
    return { text, chatId };
  }
  function aiMd(text) {
    const inline = (t) => t.replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
    const lines = esc(text || '').split('\n');
    let out = '', i = 0, list = null;
    const closeList = () => { if (list) { out += `</${list}>`; list = null; } };
    while (i < lines.length) {
      const l = lines[i];
      if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] || '')) {
        closeList();
        const row = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));
        out += '<div class="ai-table"><table><thead><tr>' + row(l).map(c => `<th>${c}</th>`).join('') + '</tr></thead><tbody>';
        i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { out += '<tr>' + row(lines[i]).map(c => `<td>${c}</td>`).join('') + '</tr>'; i++; }
        out += '</tbody></table></div>';
        continue;
      }
      const h = l.match(/^(#{1,4})\s+(.*)$/);
      const ul = l.match(/^\s*[-*]\s+(.*)$/), ol = l.match(/^\s*\d+[.)]\s+(.*)$/);
      if (h) { closeList(); out += `<h5>${inline(h[2])}</h5>`; }
      else if (ul || ol) { const t = ul ? 'ul' : 'ol'; if (list !== t) { closeList(); out += `<${t}>`; list = t; } out += `<li>${inline((ul || ol)[1])}</li>`; }
      else if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { closeList(); out += '<hr>'; }
      else if (!l.trim()) { closeList(); }
      else { closeList(); out += `<p>${inline(l)}</p>`; }
      i++;
    }
    closeList();
    return out;
  }
  // AI 비서 캐릭터 (그림 파일 없이 SVG 로 그린다). mood: idle 평소 · think 생각 중 · done 완료 · oops 오류
  //   표정은 data-mood 값에 따라 style.css 가 바꾼다. 색은 화면 색 변수(남색·금색)를 따른다.
  /** 완료·오류 표정을 보여 주는 시간(밀리초) */
  const AI_MOOD_DONE_MS = 3000, AI_MOOD_OOPS_MS = 5000;
  let aiFaceN = 0;
  function aiFace(mood = 'idle', size = 28) {
    const cid = 'aiFaceClip' + (++aiFaceN);   // 한 화면에 여러 개 그려도 겹치지 않게
    return `<svg class="ai-face" data-mood="${mood}" width="${size}" height="${size}" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <defs><clipPath id="${cid}"><circle cx="24" cy="24" r="22.2"/></clipPath></defs>
      <circle class="f-bg" cx="24" cy="24" r="23"/>
      <g clip-path="url(#${cid})"><g class="L1"><path class="f-suit" d="M5 50c1-10 8-15 19-15s18 5 19 15z"/>
      <path class="f-shirt" d="M19 35l5 6 5-6-5-2z"/>
      <path class="f-tie" d="M22.6 38.2L24 36.6l1.4 1.6-.9 8h-1z"/></g></g>
      <g class="L2"><ellipse class="f-shade" cx="24" cy="24.5" rx="11.5" ry="12.5"/><ellipse class="f-skin" cx="24" cy="23" rx="11.5" ry="12.5"/></g>
      <g class="L3"><g class="f-eyes"><circle cx="19" cy="24" r="1.700"/><circle cx="29" cy="24" r="1.700"/></g>
      <g class="f-eyes-up"><circle cx="19.800" cy="22.800" r="1.700"/><circle cx="29.800" cy="22.800" r="1.700"/></g>
      <g class="f-eyes-smile"><path d="M17 24.600q2-2.600 4 0"/><path d="M27 24.600q2-2.600 4 0"/></g>
      <g class="f-eyes-wide"><circle cx="19" cy="24" r="2.200"/><circle cx="29" cy="24" r="2.200"/></g>
      <path class="f-mouth m-idle" d="M21 30.500q3 1.800 6 0"/>
      <path class="f-mouth m-think" d="M22 31h4.500"/>
      <path class="f-mouth m-done" d="M20 29.800q4 4.200 8 0z"/>
      <ellipse class="f-mouth m-oops" cx="24" cy="31" rx="1.800" ry="2.200"/></g>
      <g class="L4"><g class="f-glass"><circle cx="19" cy="24" r="4.300"/><circle cx="29" cy="24" r="4.300"/><path d="M23.300 24h1.400M14.700 23.500l-2.200-1M33.300 23.500l2.200-1"/></g>
      <path class="f-hair" d="M12 21c-1-9 5-14 12-14s13 5 12 14c-2-5-5-7-9-7.500-4 1.800-9 2.500-12 2.200-1.500 1.300-2.500 3-3 5.300z"/></g>
      <g class="L5"><g class="f-dots"><circle cx="37" cy="9" r="1.500"/><circle cx="41" cy="6" r="1.900"/><circle cx="33.500" cy="12.500" r="1.100"/></g>
      <path class="f-spark" d="M39 5l1 2.800 2.800 1-2.800 1-1 2.800-1-2.800-2.800-1 2.800-1z"/>
      <path class="f-drop" d="M38 11c1.600 2.200 2.300 3.400 2.300 4.500a2.300 2.300 0 0 1-4.600 0c0-1.100.7-2.300 2.300-4.500z"/></g>
    </svg>`.replace(/(\d)\.(\d)00\b/g, '$1.$2');
  }

  // 캐릭터를 입체로 움직인다: 마우스(손가락)를 따라 고개를 돌리고, 가만히 있으면 혼자 좌우를 둘러본다.
  //   얼굴 부품을 층(L1~L5)으로 나눠 층마다 다르게 밀어 깊이를 낸다. 값은 --px, --py (-1 ~ 1) 로 style.css 에 넘긴다.
  /** 고개를 돌리기 시작하는 거리(픽셀): 이보다 멀면 최대로 돌린 상태 */
  const AI_FACE_REACH = 380;
  /** 마우스가 멈춘 뒤 혼자 둘러보기로 돌아가는 시간(밀리초) */
  const AI_FACE_IDLE_MS = 2500;
  let aiFaceOn = false;
  function aiFaceTrack() {
    if (aiFaceOn || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    aiFaceOn = true;
    let x = 0, y = 0, raf = 0, timer = 0;
    const apply = () => {
      raf = 0;
      document.querySelectorAll('.ai-face').forEach(f => {
        const r = f.getBoundingClientRect();
        if (!r.width) return;
        const dx = (x - (r.left + r.width / 2)) / AI_FACE_REACH, dy = (y - (r.top + r.height / 2)) / AI_FACE_REACH;
        f.classList.add('track');
        f.style.setProperty('--px', Math.max(-1, Math.min(1, dx)).toFixed(3));
        f.style.setProperty('--py', Math.max(-1, Math.min(1, dy)).toFixed(3));
      });
    };
    document.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;        // 손가락으로 밀 때는 따라가지 않는다(혼자 둘러보기 유지)
      x = e.clientX; y = e.clientY;
      if (!raf) raf = requestAnimationFrame(apply);
      clearTimeout(timer);
      timer = setTimeout(() => document.querySelectorAll('.ai-face.track').forEach(f => { f.classList.remove('track'); f.style.removeProperty('--px'); f.style.removeProperty('--py'); }), AI_FACE_IDLE_MS);
    }, { passive: true });
  }

  function aiDock() {
    const here = location.pathname.split('/').pop() || 'index.html';
    if (AI_DOCK_SKIP.includes(here) || document.getElementById('aiFab')) return;
    // 지금 보는 화면이 문서·사건이면 AI 에게 알려 준다 ("이 문서 요약해 줘"가 통한다)
    const pid = new URLSearchParams(location.search).get('id') || '';
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pid);
    const page = isId && here === 'doc.html' ? { kind: 'doc', id: pid } : isId && here === 'case.html' ? { kind: 'case', id: pid } : null;
    const EXAMPLES = page && page.kind === 'doc' ? ['이 문서 요약해 줘', '이 문서에서 주의할 점은?', '이 문서와 비슷한 자료가 또 있나?']
      : page ? ['이 사건 진행 상황 정리해 줘', '이 사건에서 다음에 할 일은?', '이 사건 관련 공문 찾아 줘']
        : ['내 할 일과 이번 주 일정 정리해 줘', '내가 컨펌할 문서가 있나?', '지체상금 관련 자료 찾아 줘'];

    let st = { chatId: null, turns: [] };
    try { const j = JSON.parse(sessionStorage.getItem('ai_dock') || 'null'); if (j && Array.isArray(j.turns)) st = { chatId: j.chatId || null, turns: j.turns }; } catch {}
    const keep = () => {
      try {
        let turns = st.turns.slice();
        while (turns.length > 2 && JSON.stringify(turns).length > AI_DOCK_KEEP_CHARS) turns = turns.slice(2);
        sessionStorage.setItem('ai_dock', JSON.stringify({ chatId: st.chatId, turns }));
      } catch {}
    };
    let busy = false, live = null, waitText = '';
    // 캐릭터 표정: 답을 만드는 동안 '생각 중', 끝나면 잠깐 '완료', 실패하면 잠깐 '오류', 그 뒤 평소로
    let mood = 'idle', moodTimer = 0;
    function setMood(m, backMs) {
      mood = m; clearTimeout(moodTimer);
      document.querySelectorAll('#aiDock .ai-face, #aiFab .ai-face').forEach(f => { f.dataset.mood = f.closest('.ai-dock-hello') && m !== 'oops' ? 'idle' : m; });
      if (backMs) moodTimer = setTimeout(() => setMood('idle'), backMs);
    }

    const fab = document.createElement('button');
    fab.type = 'button'; fab.id = 'aiFab'; fab.className = 'ai-fab'; fab.title = 'AI 비서에게 묻기';
    fab.setAttribute('aria-label', 'AI 비서 열기');
    fab.innerHTML = aiFace('idle', 30) + '<b>AI</b><span>비서</span>';
    const dock = document.createElement('aside');
    dock.id = 'aiDock'; dock.className = 'ai-dock'; dock.hidden = true;
    dock.setAttribute('role', 'dialog'); dock.setAttribute('aria-label', 'AI 비서');
    dock.innerHTML = `
      <div class="ai-dock-head">
        <span id="aiDockFace">${aiFace('idle', 30)}</span>
        <b>AI 비서</b>
        <span class="ai-dock-ctx">${page ? (page.kind === 'doc' ? '지금 보는 문서를 알고 답합니다' : '지금 보는 사건을 알고 답합니다') : '사내 자료를 찾아 답합니다'}</span>
        <button type="button" class="btn ghost small" id="aiDockNew" title="대화를 비우고 새로 시작">새 대화</button>
        <a class="btn ghost small" id="aiDockFull" href="ai.html" title="AI 도우미 화면에서 이어 보기">크게</a>
        <button type="button" class="btn ghost small" id="aiDockClose" aria-label="AI 비서 닫기">닫기</button>
      </div>
      <div class="ai-dock-msgs" id="aiDockMsgs" aria-live="polite"></div>
      <form class="ai-dock-form" id="aiDockForm">
        <textarea id="aiDockQ" rows="2" maxlength="4000" placeholder="질문을 적어 주세요 (Enter 보내기 · Shift+Enter 줄바꿈)" aria-label="AI 비서에게 질문"></textarea>
        <button class="btn primary" id="aiDockSend" type="submit">보내기</button>
      </form>
      <p class="ai-dock-note">참고용 초안입니다. 사내 자료는 내가 볼 수 있는 것만 찾습니다.</p>`;
    if (here === 'chat.html') fab.classList.add('on-chat');   // 채팅 입력줄의 보내기 버튼을 가리지 않게 위로
    document.body.append(fab, dock);
    const $ = (id) => document.getElementById(id);
    const msgs = $('aiDockMsgs'), q = $('aiDockQ');

    const bubble = (t) => t.role === 'user'
      ? `<div class="ai-msg me"><div class="ai-bubble">${esc(t.text)}</div></div>`
      : `<div class="ai-msg bot"><div class="ai-bubble"><div class="ai-body">${aiMd(t.text)}</div></div></div>`;
    function paint() {
      $('aiDockFull').href = st.chatId ? pageUrl('ai.html', { chat: st.chatId }) : 'ai.html';
      $('aiDockSend').disabled = busy; $('aiDockNew').disabled = busy;
      if (!st.turns.length && !live) {
        msgs.innerHTML = `<div class="ai-dock-empty"><div class="ai-dock-hello">${aiFace(mood === 'oops' ? 'oops' : 'idle', 56)}<b>무엇을 도와드릴까요?</b></div><p class="muted">문서함·자료실·사건·공문대장·공지·업무·일정에서 찾아 읽고 답합니다. 법령·판례도 물어볼 수 있습니다.</p>
          ${EXAMPLES.map(x => `<button type="button" class="btn ghost small" data-ex="${esc(x)}">${esc(x)}</button>`).join('')}</div>`;
        return;
      }
      msgs.innerHTML = st.turns.map(bubble).join('')
        + (live ? `<div class="ai-msg bot"><div class="ai-bubble"><div class="ai-body">${aiMd(live.text)}</div><div class="ai-wait muted" id="aiDockWait">${esc(waitText || '답을 준비하는 중')}</div></div></div>` : '');
      msgs.scrollTop = msgs.scrollHeight;
    }
    const open = (yes) => {
      dock.hidden = !yes; fab.hidden = yes;
      document.body.classList.toggle('ai-dock-open', yes);
      if (yes) { paint(); setTimeout(() => q.focus(), 50); }
    };
    fab.onclick = () => open(true);
    $('aiDockClose').onclick = () => open(false);
    $('aiDockNew').onclick = () => { if (busy) return; st = { chatId: null, turns: [] }; keep(); paint(); q.focus(); };
    msgs.onclick = (e) => { const b = e.target.closest('[data-ex]'); if (b && !busy) { q.value = b.dataset.ex; ask(); } };
    q.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); } };
    $('aiDockForm').onsubmit = (e) => { e.preventDefault(); ask(); };
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !dock.hidden && !document.querySelector('.modal-back, .modal-bg')) open(false); });

    async function ask() {
      const text = q.value.trim();
      if (!text || busy) return;
      busy = true; q.value = '';
      st.turns.push({ role: 'user', text });
      live = { text: '' }; waitText = '';
      paint(); setMood('think');
      let failed = false;
      try {
        const r = await aiAsk({ action: 'chat', mode: 'law', text, ...(st.chatId ? { chat_id: st.chatId } : {}), ...(page ? { page } : {}) }, {
          chat: (d) => { st.chatId = d.chat_id; },
          text: (t) => { live.text = t; waitText = ''; paint(); },
          status: (t) => { waitText = t.replace(/^[^\w가-힣]+/, ''); paint(); },
        });
        st.turns.push({ role: 'assistant', text: r.text.trim() || '(답을 받지 못했습니다. 다시 보내 주세요.)' });
      } catch (e) {
        if (live.text.trim()) st.turns.push({ role: 'assistant', text: live.text + '\n\n(중간에 끊겼습니다)' });
        else { st.turns.pop(); q.value = text; }
        toast(e.message || '답을 받지 못했습니다', true); failed = true;
      }
      live = null; busy = false;
      keep(); paint(); setMood(failed ? 'oops' : 'done', failed ? AI_MOOD_OOPS_MS : AI_MOOD_DONE_MS);
    }
  }

  // 로그인 + 활성 직원인지 확인. 실패하면 로그인 화면으로 보낸다.
  async function requireAuth(opt = {}) {
    if (!sb) {
      renderHeader(null);
      showFatal('<h2>설정 필요</h2><p class="muted">config.js 에 Supabase URL과 anon key를 입력하세요. 자세한 방법은 README.md 를 참고하세요.</p>');
      throw new Error('not configured');
    }
    const { data: { session } } = await sb.auth.getSession();
    if (!session) {
      location.replace(pageUrl('login.html', { next: location.pathname.split('/').pop() + location.search }));
      throw new Error('no session');
    }
    const { data: profile } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (!profile || !profile.active) {
      renderHeader(null);
      showFatal(`<h2>접근 권한이 없습니다</h2><p class="muted">${esc(session.user.email)} 계정은 비활성화되었거나 등록되지 않았습니다. 관리자에게 문의하세요.</p>
        <div class="btn-row"><button class="btn ghost" id="outBtn">다른 계정으로 로그인</button></div>`);
      document.getElementById('outBtn').onclick = async () => { await sb.auth.signOut(); location.href = 'login.html'; };
      throw new Error('inactive');
    }
    if (opt.bare) { remember([profile]); return profile; }   // 발표 화면처럼 메뉴 없이 쓰는 페이지
    renderHeader(profile);
    startWatch(profile);
    watchInbox(profile);
    setTimeout(() => { try { tipBars(); } catch (e) { console.warn(e); } }, 600);
    try { aiDock(); } catch (e) { console.warn(e); }
    try { aiFaceTrack(); } catch (e) { console.warn(e); }
    indexSoon();
    setTimeout(() => maybeAskAlerts(profile).catch(() => {}), 1200);
    // 알림을 이미 허용한 기기는 조용히 푸시 구독을 맞춰 둔다
    if ('Notification' in window && Notification.permission === 'granted') subscribePush(profile).catch(() => {});
    try {
      if (localStorage.getItem('intranet_pw_prompt') === 'pending') {
        localStorage.removeItem('intranet_pw_prompt');
        openPasswordDialog('로그인 완료! 비밀번호를 정해 두면 <b>다음부터는 메일 확인 없이</b> 이메일 + 비밀번호로 바로 들어옵니다.');
      }
    } catch {}
    return profile;
  }

  async function loadMembers() {
    // '*': 010 실행 뒤엔 avatar 도 함께 (실행 전엔 컬럼이 없어도 오류 없이)
    const { data, error } = await sb.from('profiles').select('*').eq('active', true).order('name');
    if (error) throw error;
    remember(data);
    await signAvatars(data);
    return data;
  }

  // ----- 비밀번호 설정 -----
  function openPasswordDialog(intro) {
    if (document.getElementById('pwDialog')) return;
    const wrap = document.createElement('div');
    wrap.id = 'pwDialog';
    wrap.className = 'modal-back';
    wrap.innerHTML = `
      <form class="card modal">
        <h2>비밀번호 설정</h2>
        <p class="muted">${intro || '비밀번호를 정해 두면 다음부터 메일 확인 없이 <b>이메일 + 비밀번호</b>로 바로 로그인합니다.'}</p>
        <label for="pw1">새 비밀번호 (8자 이상)</label>
        <input type="password" id="pw1" minlength="8" autocomplete="new-password" required>
        <label for="pw2">한 번 더</label>
        <input type="password" id="pw2" minlength="8" autocomplete="new-password" required>
        <div class="btn-row">
          <button class="btn" type="submit" style="flex:1">저장</button>
          <button class="btn ghost" type="button" data-close>나중에</button>
        </div>
      </form>`;
    const close = () => { wrap.remove(); try { localStorage.setItem('intranet_pw_prompted', '1'); } catch {} };
    wrap.querySelector('[data-close]').onclick = close;
    wrap.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const a = wrap.querySelector('#pw1').value, b = wrap.querySelector('#pw2').value;
      if (a !== b) return toast('두 비밀번호가 다릅니다.', true);
      const { error } = await sb.auth.updateUser({ password: a });
      if (error) return toast(errMsg(error), true);
      close();
      toast('비밀번호를 저장했습니다. 다음부터 비밀번호로 로그인하세요.');
    };
    document.body.appendChild(wrap);
    wrap.querySelector('#pw1').focus();
  }

  // ----- v2 (사건·일정·양식) DB 업데이트 여부 -----
  let v2Promise;
  function hasV2() {
    // HEAD 요청은 테이블이 없어도 오류가 안 잡히는 경우가 있어 GET 으로 확인한다
    if (!v2Promise) v2Promise = sb.from('cases').select('id').limit(1)
      .then(({ error, data }) => !error && Array.isArray(data), () => false);
    return v2Promise;
  }
  let v3Promise, v4Promise, v5Promise;
  function hasV5() {
    if (!v5Promise) v5Promise = sb.from('leave_requests').select('id').limit(1)
      .then(({ error, data }) => !error && Array.isArray(data), () => false);
    return v5Promise;
  }
  let v6Promise;
  function hasV6() {
    if (!v6Promise) v6Promise = sb.from('doc_annotations').select('id').limit(1)
      .then(({ error, data }) => !error && Array.isArray(data), () => false);
    return v6Promise;
  }
  const V6_NOTICE_TEXT = '첨삭을 쓰려면 DB 업데이트가 필요합니다. 관리자가 Supabase에서 migrations/010_v6.sql 을 실행하면 바로 켜집니다.';
  const V5_NOTICE = '<div class="notice">이 기능을 쓰려면 DB 업데이트가 필요합니다. 관리자가 Supabase에서 <b>migrations/008_v5.sql</b>을 실행하면 바로 켜집니다.</div>';
  // 파일 저장 (링크를 문서에 붙였다 떼야 파일 이름이 지켜진다)
  function saveFile(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  // 컨펌 기한 배지: D-3 / 오늘까지 / 기한 지남
  function dueBadge(due) {
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const n = Math.round((new Date(due + 'T00:00:00') - t) / 86400000);
    return n < 0 ? `<span class="badge rejected">${-n}일 지남</span>` : n === 0 ? '<span class="badge pending">오늘까지</span>'
      : `<span class="badge none">D-${n}</span>`;
  }
  // 다운로드 같은 활동 기록 (008 전이면 조용히 넘어감)
  function logActivity(action, type, id, detail) {
    sb.rpc('log_activity', { p_action: action, p_target_type: type, p_target_id: String(id || ''), p_detail: detail || '' }).then(() => {}, () => {});
  }
  // 입력칸에서 @ 를 치면 직원 이름 추천
  function attachMention(ta, getNames) {
    const box = document.createElement('div');
    box.className = 'mention-box';
    box.hidden = true;
    ta.parentElement.style.position = ta.parentElement.style.position || 'relative';
    ta.insertAdjacentElement('afterend', box);
    let start = -1, items = [], sel = 0;
    const close = () => { box.hidden = true; start = -1; };
    const pick = (name) => {
      const pos = ta.selectionStart;
      ta.value = ta.value.slice(0, start) + '@' + name + ' ' + ta.value.slice(pos);
      ta.selectionStart = ta.selectionEnd = start + name.length + 2;
      close(); ta.focus(); ta.dispatchEvent(new Event('input'));
    };
    ta.addEventListener('input', () => {
      const upto = ta.value.slice(0, ta.selectionStart);
      const m = upto.match(/(^|\s)@([^\s@]{0,10})$/);
      if (!m) return close();
      start = upto.length - m[2].length - 1;
      items = getNames().filter(n => n && n.includes(m[2])).slice(0, 6);
      if (!items.length) return close();
      sel = 0;
      box.innerHTML = items.map((n, i) => `<button type="button" class="${i ? '' : 'on'}" data-n="${esc(n)}">@${esc(n)}</button>`).join('');
      box.hidden = false;
    });
    ta.addEventListener('keydown', (e) => {
      if (box.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        sel = (sel + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        box.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i === sel));
      } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.isComposing) {
        e.preventDefault(); e.stopImmediatePropagation(); pick(items[sel]);
      } else if (e.key === 'Escape') close();
    }, true);
    box.addEventListener('mousedown', (e) => { const b = e.target.closest('button'); if (b) { e.preventDefault(); pick(b.dataset.n); } });
    ta.addEventListener('blur', () => setTimeout(close, 150));
  }
  let refreshChat = () => {};
  function hasV4() {
    if (!v4Promise) v4Promise = sb.from('chat_rooms').select('id').limit(1)
      .then(({ error, data }) => !error && Array.isArray(data), () => false);
    return v4Promise;
  }
  const V4_NOTICE = '<div class="notice">채팅을 쓰려면 DB 업데이트가 필요합니다. 관리자가 Supabase에서 <b>migrations/007_chat.sql</b>을 실행하면 바로 켜집니다.</div>';
  function hasV3() {
    if (!v3Promise) v3Promise = sb.from('tasks').select('id').limit(1)
      .then(({ error, data }) => !error && Array.isArray(data), () => false);
    return v3Promise;
  }
  const V3_NOTICE = '<div class="notice">이 메뉴를 쓰려면 DB 업데이트가 필요합니다. 관리자가 Supabase에서 <b>migrations/003_v3.sql</b>을 실행하면 바로 켜집니다.</div>';
  const TASK_STATUS = { todo: '할 일', doing: '진행중', done: '완료' };
  const CONSULT_STATUS = { new: '신규', followup: '후속 연락', retained: '수임', dropped: '종료' };
  function ymdLocal(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  function ddayDate(ymd) { return ymd ? dday(`${ymd}T00:00:00`) : ''; }

  const V2_NOTICE = '<div class="notice">사건·일정·양식 기능을 쓰려면 DB 업데이트가 필요합니다. 관리자가 Supabase에서 <b>migrations/002_v2.sql</b>을 실행하면 바로 켜집니다.</div>';

  async function loadCases(includeClosed) {
    let q = sb.from('cases').select('id,name,client,case_no,status').order('created_at', { ascending: false });
    if (!includeClosed) q = q.eq('status', 'open');
    const { data, error } = await q;
    if (error) throw error;
    return data;
  }

  const EVENT_KIND = { hearing: '기일', deadline: '마감', meeting: '미팅', etc: '기타' };
  function fmtWon(n) { return (Number(n) || 0).toLocaleString('ko-KR') + '원'; }
  function dday(iso) {
    const d = new Date(iso); d.setHours(0, 0, 0, 0);
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const n = Math.round((d - t) / 86400000);
    return n === 0 ? 'D-DAY' : n > 0 ? `D-${n}` : `D+${-n}`;
  }

  // 필요할 때만 외부 라이브러리를 불러온다 (같은 주소는 한 번만)
  const scriptCache = {};
  function loadScript(src) {
    return scriptCache[src] || (scriptCache[src] = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => { delete scriptCache[src]; reject(new Error('라이브러리를 불러오지 못했습니다')); };
      document.head.appendChild(s);
    }));
  }

  // 파일 종류 꼬리표 (v9.0: 이모지 대신 글자). 'form' 은 양식으로 쓴 문서
  function fileIcon(type, name) {
    const n = (name || '').toLowerCase();
    const tag = (k, t) => `<span class="ftag ftag-${k}">${t}</span>`;
    if (type === 'form') return tag('form', '양식');
    if (type === 'application/pdf' || n.endsWith('.pdf')) return tag('pdf', 'PDF');
    if (n.match(/\.pptx?$/)) return tag('ppt', 'PPT');
    if (n.match(/\.xlsx?$/)) return tag('xls', '엑셀');
    if (n.endsWith('.hwp') || n.endsWith('.hwpx')) return tag('doc', '한글');
    if (n.match(/\.docx?$/)) return tag('doc', '워드');
    if ((type || '').startsWith('image/')) return tag('img', '사진');
    if ((type || '').startsWith('video/') || n.match(/\.(mp4|m4v|mov|webm)$/)) return tag('vid', '영상');
    if (n.match(/\.html?$/)) return tag('web', '웹');
    return tag('etc', '파일');
  }

  // ----- 웹 PT(HTML): 격리 상자(sandbox iframe)에서만 실행 -----
  //   allow-same-origin 이 없어서 안의 스크립트는 인트라넷 로그인 정보·화면에 접근할 수 없다
  const isHtml = (f) => /\.html?$/i.test((f && f.name) || '');
  async function loadHtmlText(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('파일을 불러오지 못했습니다 (' + res.status + ')');
    const buf = await res.arrayBuffer();
    // 기본 UTF-8, 파일에 <meta charset=euc-kr> 등이 있으면 그 인코딩으로 다시 읽는다
    const head = new TextDecoder('latin1').decode(buf.slice(0, 4096));
    const cs = (head.match(/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i) || [])[1];
    if (cs && !/^utf-?8$/i.test(cs)) { try { return new TextDecoder(cs).decode(buf); } catch {} }
    return new TextDecoder('utf-8').decode(buf);
  }
  function htmlFrame(text, title) {
    const fr = document.createElement('iframe');
    fr.className = 'html-pt';
    fr.setAttribute('sandbox', 'allow-scripts allow-popups allow-forms allow-modals allow-popups-to-escape-sandbox');
    fr.setAttribute('allow', 'fullscreen; autoplay');
    fr.setAttribute('referrerpolicy', 'no-referrer');
    fr.title = title || '웹 PT';
    // 격리 상자 안에서는 저장소를 못 쓰니, 웹 PT가 진도 저장 등에 쓰는 localStorage 를 메모리 대용품으로 바꿔 준다
    const shim = '<script>(function(){function M(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}'
      + "['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:M(),configurable:true})}catch(_){}}})})();<\/script>";
    fr.srcdoc = /<head[^>]*>/i.test(text) ? text.replace(/<head[^>]*>/i, (m) => m + shim)
      : /<!doctype[^>]*>/i.test(text) ? text.replace(/<!doctype[^>]*>/i, (m) => m + shim) : shim + text;
    return fr;
  }

  // ----- 홈 화면 앱 (PWA) -----
  const isStandalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(ua);
  const isInApp = /KAKAOTALK|NAVER|Instagram|FBAN|FBAV|Line\//i.test(ua);

  // 설치한 앱이 이미 열려 있으면 그 창을 앞으로 가져와 누른 링크 주소로 이동
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer((p) => { if (p && p.targetURL && p.targetURL !== location.href) location.href = p.targetURL; });
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }

  // PC는 v7.2부터 새로 묻는다 (예전에 닫았어도 한 번 더)
  const tipKey = () => (isAndroid || isIOS) ? 'intranet_install_tip2' : 'intranet_install_tip_pc';
  function tipDismissed() {
    try { return localStorage.getItem(tipKey()) === 'off'; } catch { return false; }
  }

  function showInstallTip(text, onInstall) {
    if (isStandalone || tipDismissed() || document.querySelector('.install-tip')) return;
    const render = () => {
      const el = document.createElement('div');
      el.className = 'install-tip';
      el.innerHTML = `<img src="icons/icon-192.png" alt="">
        <div class="txt">${text}</div>
        ${onInstall ? '<button class="btn sm" data-act="install">설치</button>' : ''}
        <button class="close" data-act="close" aria-label="닫기">✕</button>`;
      el.onclick = async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'install') await onInstall();
        if (act === 'install' || act === 'close') {
          el.remove();
          try { localStorage.setItem(tipKey(), 'off'); } catch {}
        }
      };
      document.body.appendChild(el);
    };
    document.body ? render() : document.addEventListener('DOMContentLoaded', render);
  }

  // 안드로이드·PC 크롬: 브라우저가 설치 가능하다고 알려주면 버튼 하나로 설치
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    const pc = !isAndroid && !isIOS;
    const ext = document.documentElement.dataset.intranetExt === '1';
    const text = !pc ? '<b>인트라넷을 앱으로 설치</b>하면 홈 화면에서 바로 열 수 있어요.'
      : ext ? '<b>PC 앱으로 설치</b>하세요. 확장프로그램 대신 쓰는 앱이라 <b>업데이트가 자동</b>입니다.'
      : '<b>PC 앱으로 설치</b> — 버튼 한 번이면 작은 창·작업표시줄 숫자·알림, 업데이트는 자동입니다.';
    showInstallTip(text, async () => {
      e.prompt();
      await e.userChoice.catch(() => {});
    });
  });

  // 카톡 안 브라우저나 아이폰 사파리는 설치 버튼이 없어서 방법을 안내
  if (!isStandalone) {
    if (isInApp && (isIOS || isAndroid)) {
      showInstallTip('<a href="install.html"><b>휴대폰 앱으로 설치하기</b></a><br>카톡에서는 설치가 안 돼요. 눌러서 안내대로 하세요.');
    } else if (isIOS || isAndroid) {
      showInstallTip('<a href="install.html"><b>휴대폰 앱으로 설치하기</b></a><br>홈 화면 아이콘으로 열고 알림도 받아요.');
    }
  }

  // 앱 아이콘에 숫자 배지 (지원하는 기기만)
  function setBadge(n) {
    if (!('setAppBadge' in navigator)) return;
    (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
  }

  /** 테스트용 도장 그림(SVG): 이름으로 둥근 인장을 그린다. 실제 인감이 아니며 결재 표시용이다.
   *  글자는 인장 관례대로 오른쪽 줄에서 왼쪽 줄로, 위에서 아래로 놓는다(세 글자 이름은 끝에 '인'을 붙여 네 칸) */
  function stampSvg(name, size = 56) {
    const ch = [...String(name || '').replace(/\s/g, '')].slice(0, 4);
    if (!ch.length) return '';
    if (ch.length === 3) ch.push('인'); else if (ch.length === 1) ch.push('인');
    const e = (c) => c.replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
    const pos = ch.length === 2 ? [[50, 40], [50, 74]] : [[66, 42], [66, 74], [34, 42], [34, 74]];
    const fs = ch.length === 2 ? 30 : 27;
    const tilt = (ch.join('').charCodeAt(0) % 9) - 4;          // 이름마다 조금씩 다르게 기울인다
    return `<svg class="stamp" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}" role="img" aria-label="${e(String(name))} 도장(테스트용)"><g transform="rotate(${tilt} 50 50)" fill="none" stroke="#c8102e"><circle cx="50" cy="50" r="45" stroke-width="5"/><circle cx="50" cy="50" r="38.5" stroke-width="1.2"/>${ch.map((c, i) => `<text x="${pos[i][0]}" y="${pos[i][1]}" text-anchor="middle" font-family="'Batang','Nanum Myeongjo','Noto Serif KR',serif" font-size="${fs}" font-weight="700" fill="#c8102e" stroke="none">${e(c)}</text>`).join('')}</g></svg>`;
  }

  window.App = { stampSvg, aiAsk, aiFace, fileText, indexFile, navIcon, accessBadge, tipBars, browserKind, loadTeams, teamName, teamBadge, teamChoices, visPicker, me: () => myProfile, unlockChat, isHtml, loadHtmlText, htmlFrame, openInbox: () => myProfile && openInbox(myProfile), alertState, hasV64, openProfile: () => myProfile && openProfileDialog(myProfile), honor, avatar, avColor, people, remember, signAvatars, sendMail, setTheme, hasV6, V6_NOTICE_TEXT, saveFile, dueBadge, hasV5, V5_NOTICE, logActivity, attachMention, hasV4, V4_NOTICE, refreshChatBadge: () => refreshChat(), snapshotFile, uploadFile, sb, cfg, configured, esc, fmtDate, fmtSize, statusBadge, toast, errMsg, copyText, pageUrl, requireAuth, loadMembers, loadScript, fileIcon, setBadge, hasV2, V2_NOTICE, hasV3, V3_NOTICE, TASK_STATUS, CONSULT_STATUS, ymdLocal, ddayDate, loadCases, EVENT_KIND, fmtWon, dday, openPasswordDialog, STATUS_LABEL };
})();
