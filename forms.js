/* 결재 양식 (v9.6): 출장신청서·지출결의서·구매요청서·일반 기안
 *  - 휴가와 같은 결재선(팀 담당 → 최종)으로 올라간다
 *  - 양식 정의는 아래 FORMS 에 모여 있다. 항목을 더하려면 fields 에 한 줄 넣으면 된다
 *  - DB(024) 적용 전이면 탭을 숨긴 채 아무 일도 하지 않는다 */
(function () {
  /** type: text | date | money | area | rows(내역 표) */
  const FORMS = {
    trip: { name: '출장신청서', fields: [
      { k: 'from', label: '출장 시작', type: 'date', req: true }, { k: 'to', label: '출장 종료', type: 'date', req: true },
      { k: 'place', label: '출장지', type: 'text', req: true }, { k: 'transport', label: '교통편', type: 'text' },
      { k: 'purpose', label: '출장 목적', type: 'area', req: true }, { k: 'cost', label: '예상 경비(원)', type: 'money' }],
      title: (d) => `출장 ${d.place || ''} (${d.from || ''}${d.to && d.to !== d.from ? ' ~ ' + d.to : ''})` },
    expense: { name: '지출결의서', fields: [
      { k: 'date', label: '지출일', type: 'date', req: true }, { k: 'pay', label: '지급 방법', type: 'text', ph: '법인카드 / 계좌이체 / 현금' },
      { k: 'items', label: '지출 내역', type: 'rows', req: true }, { k: 'note', label: '비고', type: 'area' }],
      title: (d) => `지출결의 ${(d.items && d.items[0] && d.items[0].what) || ''}${d.items && d.items.length > 1 ? ` 외 ${d.items.length - 1}건` : ''} (${won(total(d))}원)` },
    purchase: { name: '구매요청서', fields: [
      { k: 'items', label: '구매 품목', type: 'rows', req: true }, { k: 'need', label: '필요 일자', type: 'date' },
      { k: 'reason', label: '구매 사유', type: 'area', req: true }],
      title: (d) => `구매요청 ${(d.items && d.items[0] && d.items[0].what) || ''}${d.items && d.items.length > 1 ? ` 외 ${d.items.length - 1}건` : ''} (${won(total(d))}원)` },
    general: { name: '일반 기안', fields: [
      { k: 'subject', label: '제목', type: 'text', req: true }, { k: 'body', label: '내용', type: 'area', req: true }],
      title: (d) => d.subject || '일반 기안' },
  };
  /** 무작위 파일 이름 (randomUUID 가 없는 브라우저에서는 난수로 같은 모양을 만든다) */
  const uuid = () => crypto.randomUUID ? crypto.randomUUID()
    : [...crypto.getRandomValues(new Uint8Array(16))].map((b, i) => (i === 6 ? (b & 15) | 64 : i === 8 ? (b & 63) | 128 : b).toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  const won = (n) => (Number(n) || 0).toLocaleString('ko-KR');
  const total = (d) => (d.items || []).reduce((s, r) => s + (Number(r.amt) || 0), 0);
  const STATE = { pending: '대기', approved: '승인', rejected: '반려', cancelled: '취소' };
  /** 첨부(영수증 등): 한 문서에 올릴 수 있는 개수 · 파일 하나의 최대 크기 · 받는 형식 */
  const FILE_MAX = 10, FILE_MAX_BYTES = 10 * 1024 * 1024, FILE_EXT = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'pdf'];

  async function init({ sb, me, people, admin, esc, toast, errMsg }) {
    const pane = document.querySelector('[data-pane="forms"]'), tab = document.querySelector('.tab[data-tab="forms"]');
    if (!pane || !tab) return false;
    const first = await sb.from('form_requests').select('*').order('created_at', { ascending: false }).limit(200);
    if (first.error) return false;                               // DB 업데이트 전
    tab.hidden = false;
    // 첨부 기능(025)이 DB 에 들어와 있는지: 없으면 첨부 칸을 숨긴다
    const canFiles = !(await sb.from('form_requests').select('id, files').limit(1)).error;
    document.getElementById('fFilesBox').hidden = !canFiles;
    let list = first.data || [], line = null;
    const $ = (id) => document.getElementById(id);
    const nameOf = (id) => (people[id] && people[id].name) || '(퇴사자)';
    const who = (id) => { const p = people[id]; return p ? `${p.name}${p.title ? ' ' + p.title : ''}` : ''; };
    const lineText = (a, b) => [a, b].filter(Boolean).map(who).join(' → ');

    // 결재선
    const lr = await sb.rpc('leave_line'); line = lr.error ? null : lr.data;
    const ap = $('fApprover');
    ap.innerHTML = '<option value="">결재자 선택</option>' + Object.values(people).filter(p => p.active !== false && p.id !== me.id)
      .sort((a, b) => a.name.localeCompare(b.name, 'ko')).map(p => `<option value="${p.id}">${esc(who(p.id))}</option>`).join('');
    if (line && line.fixed) { $('fApproverBox').hidden = true; $('fLine').innerHTML = `결재선: <b>${esc(lineText(line.first, line.final))}</b>`; }
    else $('fLine').textContent = '결재선이 아직 정해지지 않아 결재자를 직접 고릅니다.';

    // 양식 그리기
    const sel = $('fForm'); sel.innerHTML = Object.entries(FORMS).map(([k, f]) => `<option value="${k}">${f.name}</option>`).join('');
    const rowHtml = () => `<div class="form-row"><input type="text" data-c="what" maxlength="80" placeholder="내역"><input type="text" data-c="amt" inputmode="numeric" maxlength="13" placeholder="금액(원)"><button type="button" class="btn ghost sm" data-del title="줄 삭제">×</button></div>`;
    function draw() {
      const f = FORMS[sel.value];
      $('fFields').innerHTML = f.fields.map(x => {
        const id = 'ff_' + x.k, lab = `<label for="${id}">${x.label}${x.req ? ' *' : ''}</label>`;
        if (x.type === 'area') return `<div class="form-full">${lab}<textarea id="${id}" rows="3" maxlength="2000"></textarea></div>`;
        if (x.type === 'rows') return `<div class="form-full">${lab}<div id="${id}" class="form-rows">${rowHtml()}</div>
          <div class="btn-row" style="margin:4px 0 0"><button type="button" class="btn ghost sm" data-add="${id}">＋ 줄 추가</button><span class="muted">합계 <b id="fTotal">0</b>원</span></div></div>`;
        return `<div>${lab}<input id="${id}" type="${x.type === 'date' ? 'date' : 'text'}" maxlength="100"${x.type === 'money' ? ' inputmode="numeric"' : ''}${x.ph ? ` placeholder="${x.ph}"` : ''}></div>`;
      }).join('');
    }
    const num = (v) => Number(String(v).replace(/[^0-9]/g, '')) || 0;
    function read() {
      const f = FORMS[sel.value], d = {};
      for (const x of f.fields) {
        const el = $('ff_' + x.k);
        if (x.type === 'rows') d[x.k] = [...el.querySelectorAll('.form-row')].map(r => ({ what: r.querySelector('[data-c=what]').value.trim(), amt: num(r.querySelector('[data-c=amt]').value) })).filter(r => r.what || r.amt);
        else if (x.type === 'money') d[x.k] = num(el.value);
        else d[x.k] = el.value.trim();
        const empty = x.type === 'rows' ? !d[x.k].length : x.type === 'money' ? false : !d[x.k];
        if (x.req && empty) return { err: `${x.label}을(를) 입력해 주세요.` };
      }
      if (d.from && d.to && d.to < d.from) return { err: '종료일이 시작일보다 빠릅니다.' };
      return { d };
    }
    sel.onchange = draw; draw();
    $('fFiles').onchange = () => { const n = $('fFiles').files.length; $('fFilesNote').textContent = n ? `${n}개 선택` : ''; };
    const clip = (r) => r.files && r.files.length ? ` <span class="muted">📎${r.files.length}</span>` : '';
    $('fFields').addEventListener('click', (e) => {
      const a = e.target.closest('[data-add]'); if (a) { const box = $(a.dataset.add); if (box.children.length < 30) box.insertAdjacentHTML('beforeend', rowHtml()); return; }
      const d = e.target.closest('[data-del]'); if (d) { const box = d.closest('.form-rows'); if (box.children.length > 1) d.closest('.form-row').remove(); sum(); }
    });
    const sum = () => { const t = $('fTotal'); if (t) t.textContent = won([...document.querySelectorAll('#fFields [data-c=amt]')].reduce((s, i) => s + num(i.value), 0)); };
    $('fFields').addEventListener('input', (e) => { if (e.target.matches('[data-c=amt]')) sum(); });

    $('formForm').onsubmit = async (e) => {
      e.preventDefault();
      const r = read(); if (r.err) return toast(r.err, true);
      const fixed = line && line.fixed;
      if (!fixed && !ap.value) return toast('결재자를 골라 주세요.', true);
      const picked = canFiles ? [...$('fFiles').files] : [];
      if (picked.length > FILE_MAX) return toast(`첨부는 ${FILE_MAX}개까지 올릴 수 있습니다.`, true);
      for (const f of picked) {
        const ext = (f.name.match(/\.([A-Za-z0-9]{1,5})$/) || [, ''])[1].toLowerCase();
        if (!FILE_EXT.includes(ext)) return toast(`${f.name}: 사진(jpg·png)이나 PDF 만 올릴 수 있습니다.`, true);
        if (f.size > FILE_MAX_BYTES) return toast(`${f.name}: 10MB 이하 파일만 올릴 수 있습니다.`, true);
      }
      const btn = e.target.querySelector('[type=submit]'); btn.disabled = true;
      // 첨부를 먼저 올리고, 문서 올리기가 실패하면 올린 파일을 치운다
      const files = [];
      const cleanup = () => { if (files.length) Promise.resolve().then(() => sb.storage.from('docs').remove(files.map(f => f.path))).catch(() => {}); };
      for (const f of picked) {
        const ext = f.name.match(/\.([A-Za-z0-9]{1,5})$/)[1].toLowerCase();
        const path = `${me.id}/forms/${uuid()}.${ext}`;
        const up = await sb.storage.from('docs').upload(path, f, { contentType: f.type || undefined });
        if (up.error) { btn.disabled = false; cleanup(); return toast(`${f.name} 올리기 실패: ${errMsg(up.error)}`, true); }
        files.push({ path, name: f.name.slice(0, 200), size: f.size, type: f.type || '' });
      }
      const args = { p_form: sel.value, p_title: FORMS[sel.value].title(r.d).slice(0, 120), p_data: r.d, p_approver: fixed ? null : ap.value };
      if (canFiles) args.p_files = files;
      const { error } = await sb.rpc('request_form', args);
      btn.disabled = false;
      if (error) { cleanup(); return toast(errMsg(error), true); }
      if (canFiles) { $('fFiles').value = ''; $('fFilesNote').textContent = ''; }
      toast(`${who(fixed ? (line.first || line.final) : ap.value)} 님께 결재를 올렸습니다.`);
      draw(); load();
    };

    const step = (r) => r.status === 'pending' && r.first_decided_at ? ' <span class="badge pending">1차 승인 · 최종 대기</span>' : '';
    const dt = (v) => { const d = new Date(v); return `${d.getMonth() + 1}/${d.getDate()}`; };
    function render() {
      const toMe = list.filter(r => r.status === 'pending' && r.user_id !== me.id && (r.approver_id === me.id || admin));
      $('formBadge').textContent = toMe.length ? `(${toMe.length})` : '';
      $('formToMeCard').hidden = !toMe.length;
      $('formToMe').innerHTML = toMe.map(r => `<li data-id="${r.id}"><span><b>${esc(nameOf(r.user_id))}</b> ${esc(FORMS[r.form] ? FORMS[r.form].name : r.form)} · ${esc(r.title)}${clip(r)}${step(r)}</span>
        <span class="btn-row" style="margin:0"><button class="btn ghost sm" data-act="view">보기</button><button class="btn ok sm" data-act="approved">승인</button><button class="btn danger sm" data-act="rejected">반려</button></span></li>`).join('');
      const mine = list.filter(r => r.user_id === me.id);
      $('formMine').innerHTML = mine.length ? mine.map(r => `<li data-id="${r.id}"><span>${esc(r.title)}${clip(r)} <span class="badge ${r.status === 'cancelled' ? 'none' : r.status}">${STATE[r.status]}</span>${step(r)}
        <span class="muted">${dt(r.created_at)} · ${r.final_approver_id ? '결재선 ' + esc(lineText(r.first_approver_id || (r.approver_id !== r.final_approver_id ? r.approver_id : null), r.final_approver_id)) : '결재자 ' + esc(nameOf(r.approver_id))}${r.comment ? ` · "${esc(r.comment)}"` : ''}</span></span>
        <span class="btn-row" style="margin:0"><button class="btn ghost sm" data-act="view">보기</button>${r.status === 'pending' ? '<button class="btn ghost sm" data-act="cancelled">취소</button>' : ''}</span></li>`).join('')
        : '<li class="muted">올린 문서가 없습니다</li>';
      const done = list.filter(r => r.user_id !== me.id && r.status !== 'pending').slice(0, 30);
      $('formDoneCard').hidden = !done.length;
      $('formDone').innerHTML = done.map(r => `<li data-id="${r.id}"><span><b>${esc(nameOf(r.user_id))}</b> ${esc(r.title)} <span class="badge ${r.status === 'cancelled' ? 'none' : r.status}">${STATE[r.status]}</span></span>
        <span class="btn-row" style="margin:0"><button class="btn ghost sm" data-act="view">보기</button></span></li>`).join('');
    }
    async function load() { const { data } = await sb.from('form_requests').select('*').order('created_at', { ascending: false }).limit(200); list = data || []; render(); }
    pane.addEventListener('click', async (e) => {
      const b = e.target.closest('li[data-id] [data-act]'); if (!b) return;
      const r = list.find(x => x.id === b.closest('li').dataset.id), act = b.dataset.act; if (!r) return;
      if (act === 'view') return print(r);
      let comment = null;
      if (act === 'rejected') { comment = prompt('반려 사유'); if (comment === null) return; }
      if (act === 'cancelled' && !confirm('이 문서를 취소할까요?')) return;
      const { error } = await sb.rpc('decide_form', { p_id: r.id, p_decision: act, p_comment: comment });
      if (error) return toast(errMsg(error), true);
      toast({ approved: '승인했습니다.', rejected: '반려했습니다.', cancelled: '취소했습니다.' }[act]); load();
    });

    // 문서 보기·인쇄: 결재란이 있는 한 장
    async function print(r) {
      // 첨부는 1시간짜리 주소를 받아 문서 아래에 붙인다(사진은 그대로 보이고 PDF 는 링크)
      const w = window.open('', '_blank');
      if (!w) return toast('팝업이 막혀 있습니다. 팝업을 허용해 주세요.', true);
      w.document.write('<p style="font-family:sans-serif">불러오는 중…</p>');
      const atts = [];
      for (const f of (r.files || [])) {
        const { data } = await sb.storage.from('docs').createSignedUrl(f.path, 3600);
        atts.push({ ...f, url: data && data.signedUrl });
      }
      const isImg = (f) => /^image\/(jpeg|png|webp)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);
      const f = FORMS[r.form] || { name: r.form, fields: [] }, d = r.data || {};
      const day = (v) => { const x = new Date(String(v).length === 10 ? v + 'T00:00:00' : v); return `${x.getFullYear()}년 ${x.getMonth() + 1}월 ${x.getDate()}일`; };
      const seal = (n, z) => (window.App && App.stampSvg ? App.stampSvg(n, z) : '');
      const stamp = (id, at) => id && at ? `${seal(nameOf(id)) || `<b>${esc(nameOf(id))}</b>`}<small>${esc(nameOf(id))} · ${day(at)}</small>` : '';
      const fin = r.final_approver_id || r.approver_id;
      const val = (x) => { const v = d[x.k];
        if (x.type === 'rows') return `<table class="in"><tr><th>내역</th><th style="width:34mm">금액(원)</th></tr>${(v || []).map(i => `<tr><td>${esc(i.what)}</td><td class="n">${won(i.amt)}</td></tr>`).join('')}<tr><th>합계</th><td class="n"><b>${won(total(d))}</b></td></tr></table>`;
        if (x.type === 'money') return v ? won(v) + '원' : '';
        if (x.type === 'date') return v ? day(v) : '';
        return esc(v || '').replace(/\n/g, '<br>'); };
      const state = { pending: r.first_decided_at ? '1차 승인 · 최종 결재 대기' : '결재 대기', approved: '결재 완료', rejected: '반려' + (r.comment ? ` (${esc(r.comment)})` : ''), cancelled: '취소' }[r.status];
      w.document.open();
      w.document.write(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(f.name)} ${esc(nameOf(r.user_id))}</title><style>
        .att { margin-top: 10mm; page-break-before: always; } .att h2 { font-size: 13pt; } .att img { max-width: 100%; max-height: 240mm; display: block; margin: 4mm 0 8mm; border: 1px solid #999; } .att li { font-size: 11pt; margin: 2mm 0; }
        @page { size: A4; margin: 22mm 20mm; } body { font-family: 'Malgun Gothic', 'Apple SD Gothic Neo', sans-serif; color: #000; }
        h1 { text-align: center; font-size: 24pt; letter-spacing: 10px; margin: 0 0 12mm; }
        table { border-collapse: collapse; } td, th { border: 1px solid #000; padding: 6px 8px; font-size: 11pt; }
        .sign { margin-left: auto; } .sign th { width: 26mm; font-weight: normal; text-align: center; } .sign td { height: 24mm; text-align: center; } .stamp { vertical-align: middle; } .sign small { display: block; font-size: 8pt; margin-top: 3px; }
        .body { width: 100%; margin-top: 8mm; } .body > tbody > tr > th { width: 30mm; font-weight: normal; background: #f3f3f3; text-align: center; } .body > tbody > tr > td { min-height: 12mm; }
        .in { width: 100%; } .in th { background: #f8f8f8; font-weight: normal; text-align: center; } .n { text-align: right; }
        p { font-size: 11pt; } .c { text-align: center; } .r { text-align: right; } .no-print { text-align: center; margin-top: 10mm; } @media print { .no-print { display: none; } }
      </style></head><body>
        <h1>${esc(f.name)}</h1>
        <table class="sign"><tr><th rowspan="2" style="width:9mm">결<br>재</th><th>담당</th><th>총괄사무장</th><th>변호사</th></tr>
          <tr><td>${stamp(r.first_approver_id, r.first_decided_at)}</td><td>${r.status === 'approved' ? stamp(fin, r.decided_at) : ''}</td><td></td></tr></table>
        <p>기안일자 : ${day(r.created_at)}</p>
        <table class="body"><tbody><tr><th>기안자</th><td>${esc(who(r.user_id) || nameOf(r.user_id))}</td></tr>
          ${f.fields.map(x => `<tr><th>${x.label}</th><td>${val(x)}</td></tr>`).join('')}</tbody></table>
        <p class="c" style="margin-top:12mm">위와 같이 결재를 올립니다.</p>
        <p class="r" style="margin-top:8mm">기안자 : &nbsp; ${esc(nameOf(r.user_id))} &nbsp; ${seal(nameOf(r.user_id), 44) || '(인)'}</p>
        <p class="c" style="font-size:10pt">[ ${state} · 인트라넷 전자결재 · 도장은 테스트용 그림입니다 ]</p>
        <p class="no-print"><button onclick="window.print()">인쇄</button></p>
        ${atts.length ? `<div class="att"><h2>첨부 ${atts.length}건</h2><ul>${atts.map(a => `<li>${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a>` : esc(a.name) + ' (열 수 없음)'}</li>`).join('')}</ul>
          ${atts.filter(a => a.url && isImg(a)).map(a => `<img src="${esc(a.url)}" alt="${esc(a.name)}">`).join('')}</div>` : ''}
      </body></html>`);
      w.document.close();
    }
    render();
    return true;
  }
  window.JLForms = { init, FORMS };
})();
