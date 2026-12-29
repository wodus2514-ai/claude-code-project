/* 화면 */
(function () {
  'use strict';
  const $ = sel => document.querySelector(sel);
  const view = $('#view');
  const TITLES = { receive: '입고 등록', stock: '재고 목록', short: '부족 알림', expiry: '유통기한 임박' };
  const SOON_DAYS = 30;
  const DEFAULT_MIN = 5;

  let tab = 'receive';
  let draft = null;      // 확인 화면에 떠 있는 입고 내용
  let photo = null;      // 지금 사진(canvas). 저장하지 않는다.
  let job = 0;           // 사진 읽기 번호. 바뀌면 이전 결과는 버린다.
  let openId = null;     // 재고 목록에서 펼친 상품
  let search = '';

  // 사용자 입력과 OCR 글자는 화면에 넣기 전에 반드시 esc를 거친다
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const today = () => Parse.toISO(new Date());
  const niceDate = d => d ? d.replace(/-/g, '.') : '날짜 없음';

  function dayLabel(expiry) {
    if (!expiry) return '';
    const d = Parse.daysUntil(expiry, today());
    if (d < 0) return `<span class="bad">${-d}일 지남</span>`;
    if (d === 0) return '<span class="bad">오늘까지</span>';
    return d <= SOON_DAYS ? `<span class="${d <= 7 ? 'bad' : 'warn'}">${d}일 남음</span>` : `<span class="hint">${d}일 남음</span>`;
  }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  /* ---------- 로딩 ---------- */

  const STATUS = [
    [/recogniz/, '글자 읽는 중…'],
    [/traineddata/, '글자 인식 파일 받는 중…'],
    [/core|initializ/, '글자 인식 준비 중…'],
  ];
  function showLoading(text) {
    $('#loading-text').textContent = text;
    $('#loading-bar').value = 0;
    $('#loading').hidden = false;
  }
  function progress(m) {
    const s = STATUS.find(([re]) => re.test(m.status));
    if (s) $('#loading-text').textContent = s[1];
    if (typeof m.progress === 'number') $('#loading-bar').value = m.progress;
  }
  const hideLoading = () => { $('#loading').hidden = true; };
  const paint = () => new Promise(r => setTimeout(r, 30)); // 무거운 계산 전에 화면을 먼저 그린다

  /* ---------- 입고 ---------- */

  const newDraft = () => ({ barcode: '', name: '', expiry: '', qty: '', min: String(DEFAULT_MIN), names: [], known: false, notes: {} });

  function renderReceive() {
    if (draft) return renderConfirm();
    view.innerHTML = `
      <p>과자 <b>뒷면</b>을 바코드, 유통기한, 제품명이 모두 보이게 찍어 주세요.</p>
      <label class="btn big primary">사진 찍기<input type="file" id="cam" data-file="photo" accept="image/*" capture="environment"></label>
      <label class="btn big">앨범에서 고르기<input type="file" id="album" data-file="photo" accept="image/*"></label>
      <button class="btn" data-act="manual">사진 없이 직접 입력</button>
      <p class="hint" style="margin-top:16px">사진은 휴대폰 안에서만 읽고 저장하지 않아요. 입력한 재고는 이 휴대폰의 이 브라우저에만 저장돼요.</p>`;
  }

  const note = n => n ? `<p class="${n.warn ? 'warn' : 'hint'}">${esc(n.text)}</p>` : '';

  function renderConfirm() {
    const d = draft;
    view.innerHTML = `
      <form id="confirm" novalidate>
        <p><b>내용이 맞는지 확인하고 수량을 입력해 주세요.</b></p>
        ${photo ? '<div id="photo-slot"></div>' : ''}
        <div class="field">
          <label for="f-name">과자 이름</label>
          <input type="text" id="f-name" name="name" maxlength="60" autocomplete="off" value="${esc(d.name)}">
          ${note(d.notes.name)}
          ${d.names.length ? `<div class="chips" aria-label="이름 후보">${d.names.map(n => `<button type="button" data-act="pick-name" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
          ${photo ? '<button type="button" class="btn" data-act="crop-name">사진에서 이름 부분 골라 읽기</button>' : ''}
        </div>
        <div class="field">
          <label for="f-expiry">유통기한(소비기한)</label>
          <input type="date" id="f-expiry" name="expiry" value="${esc(d.expiry)}">
          ${note(d.notes.expiry)}
          ${photo ? '<button type="button" class="btn" data-act="crop-date">사진에서 날짜 부분 골라 읽기</button>' : ''}
        </div>
        <div class="field">
          <label for="f-barcode">바코드</label>
          <input type="text" id="f-barcode" name="barcode" inputmode="numeric" maxlength="20" autocomplete="off" value="${esc(d.barcode)}">
          ${note(d.notes.barcode)}
          <label class="btn">바코드만 다시 찍기<input type="file" data-file="barcode" accept="image/*" capture="environment"></label>
        </div>
        <div class="row field">
          <div><label for="f-qty"><b>입고 수량</b></label>
            <input type="number" id="f-qty" name="qty" inputmode="numeric" min="1" step="1" value="${esc(d.qty)}"></div>
          <div><label for="f-min"><b>최소 수량</b></label>
            <input type="number" id="f-min" name="min" inputmode="numeric" min="0" step="1" value="${esc(d.min)}"></div>
        </div>
        <p class="hint">재고가 최소 수량 이하가 되면 부족 목록에 나와요.</p>
        <button class="btn big primary" type="submit">입고 저장</button>
        <button class="btn" type="button" data-act="cancel-draft">취소</button>
      </form>`;
    if (photo) {
      photo.className = 'photo';
      $('#photo-slot').append(photo);
    }
  }

  // 화면을 다시 그리기 전에 입력하던 값을 보관
  function keepInputs() {
    const f = $('#confirm');
    if (!f || !draft) return;
    for (const k of ['name', 'expiry', 'barcode', 'qty', 'min']) draft[k] = f.elements[k].value;
  }

  async function applyBarcode(code) {
    draft.barcode = code;
    const p = await Store.findByBarcode(code);
    const wasKnown = draft.known;
    draft.known = !!p;
    if (p) {
      draft.name = p.name;
      draft.min = String(p.min);
      draft.names = [];
      draft.notes.name = { text: `등록된 상품이에요. 지금 재고 ${Store.total(p)}개` };
    } else if (wasKnown) { // 다른 상품의 이름이 남지 않게
      draft.name = '';
      draft.min = String(DEFAULT_MIN);
      draft.notes.name = null;
    }
    return p;
  }

  const EXPIRY_NOTE = {
    until: { text: '‘까지’가 붙은 날짜를 읽었어요. 사진과 같은지 확인해 주세요.' },
    label: { text: '유통기한(소비기한) 옆의 날짜를 읽었어요. 사진과 같은지 확인해 주세요.' },
    latest: { text: '‘까지’를 찾지 못해 가장 늦은 날짜로 넣었어요. 제조일이 아닌지 꼭 확인해 주세요.', warn: true },
  };

  async function onPhoto(file) {
    const my = ++job;
    const stale = () => my !== job;
    showLoading('사진 여는 중…');
    let canvas;
    try {
      await paint();
      canvas = await Reader.loadPhoto(file);
    } catch (e) {
      if (stale()) return;
      hideLoading();
      toast('이 사진은 열 수 없어요. 다른 사진으로 해 주세요. (HEIC는 JPG로 바꿔 주세요)');
      return;
    }
    if (stale()) return;
    photo = canvas;
    draft = newDraft();
    const d = draft;

    $('#loading-text').textContent = '바코드 찾는 중…';
    await paint();
    let quarter = 0;
    try {
      const { code, angle } = await Reader.readBarcode(canvas);
      if (stale()) return;
      // 바코드가 글자와 직각으로 인쇄된 봉지도 있어, 날짜를 못 찾았을 때만 이만큼 돌려 다시 읽는다
      quarter = Math.round(angle / 90) * 90;
      if (code) await applyBarcode(code);
      else d.notes.barcode = { text: '바코드를 읽지 못했어요. 바코드만 가까이 다시 찍거나 숫자를 입력해 주세요.', warn: true };
    } catch (e) {
      console.warn(e);
      d.notes.barcode = { text: '바코드 인식 기능을 불러오지 못했어요. 인터넷을 확인하거나 숫자를 입력해 주세요.', warn: true };
    }
    if (stale()) return;

    try {
      const read = c => Reader.readWhole(c, today(), !d.known, m => { if (!stale()) progress(m); }, stale);
      let r = await read(canvas);
      if (!r.expiry && quarter && !stale()) {
        const again = await read(Reader.rotate(canvas, -quarter));
        if (again.expiry) r = again;
      }
      if (stale()) return;
      photo = r.photo;
      if (r.expiry) {
        d.expiry = r.expiry.date;
        d.notes.expiry = EXPIRY_NOTE[r.expiry.source];
      } else {
        d.notes.expiry = { text: '날짜를 찾지 못했어요. 날짜 부분을 골라 읽거나 직접 입력해 주세요.', warn: true };
      }
      if (!d.known) {
        // 바코드를 못 읽었어도 이미 등록한 과자 이름이 보이면 먼저 권한다
        const flat = r.text.replace(/\s/g, '');
        const saved = (await Store.list()).map(p => p.name).filter(n => n.length >= 3 && flat.includes(n.replace(/\s/g, '')));
        if (stale()) return;
        d.names = [...new Set([...saved, ...r.names])].slice(0, 5);
        d.name = d.names[0] || '';
        d.notes.name = d.name
          ? { text: '사진에서 짐작한 이름이에요. 틀리면 고쳐 주세요. 한 번 저장하면 다음부터는 바코드로 자동 입력돼요.', warn: true }
          : { text: '이름을 찾지 못했어요. 이름 부분을 골라 읽거나 직접 입력해 주세요.', warn: true };
      }
    } catch (e) {
      if (stale()) return;
      console.warn(e);
      d.notes.expiry = { text: '글자 인식 기능을 불러오지 못했어요. 인터넷을 확인하거나 직접 입력해 주세요.', warn: true };
    }
    hideLoading();
    render();
    window.scrollTo(0, 0);
  }

  async function onBarcodePhoto(file) {
    const my = ++job;
    keepInputs();
    showLoading('바코드 찾는 중…');
    await paint();
    let message;
    try {
      const { code } = await Reader.readBarcode(await Reader.loadPhoto(file));
      if (my !== job) return;
      if (code) {
        draft.notes.barcode = { text: '바코드를 읽었어요.' };
        await applyBarcode(code);
      } else message = '바코드를 읽지 못했어요. 더 가까이, 빛 반사 없이 찍어 보세요.';
    } catch (e) {
      console.warn(e);
      message = '바코드를 읽지 못했어요. 숫자를 직접 입력해 주세요.';
    }
    if (my !== job) return;
    hideLoading();
    render();
    if (message) toast(message);
  }

  async function onCrop(kind) {
    keepInputs();
    const box = await pickBox(kind === 'date' ? '날짜와 ‘까지’가 들어가게 손가락으로 네모를 그려 주세요' : '과자 이름만 들어가게 손가락으로 네모를 그려 주세요');
    if (!box || !draft) return;
    const my = ++job;
    const d = draft;
    const stale = () => my !== job;
    const onProg = m => { if (!stale()) progress(m); };
    showLoading('글자 읽는 중…');
    let message;
    try {
      if (kind === 'date') {
        const r = await Reader.readDateBox(photo, box, today(), onProg, stale);
        if (stale()) return;
        if (r) {
          d.expiry = r.date;
          d.notes.expiry = EXPIRY_NOTE[r.source];
          message = `${niceDate(r.date)}(으)로 읽었어요`;
        } else message = '날짜를 읽지 못했어요. 네모를 조금 더 크게 그리거나 직접 입력해 주세요.';
      } else {
        const names = await Reader.readNameBox(photo, box, d.names, onProg, stale);
        if (stale()) return;
        if (names.length) {
          d.name = names[0];
          d.names = [...new Set([...names, ...d.names])].slice(0, 5);
          d.notes.name = { text: '고른 부분에서 읽은 이름이에요. 틀리면 아래 후보를 누르거나 고쳐 주세요.', warn: true };
        } else message = '이름을 읽지 못했어요. 장식 글씨는 잘 안 읽혀요. 다른 곳의 이름을 고르거나 직접 입력해 주세요.';
      }
    } catch (e) {
      if (stale()) return;
      console.warn(e);
      message = '글자 인식 기능을 불러오지 못했어요. 인터넷을 확인해 주세요.';
    }
    hideLoading();
    render();
    if (message) toast(message);
  }

  async function saveDraft() {
    keepInputs();
    const name = draft.name.trim().replace(/\s+/g, ' ');
    const barcode = Parse.normalizeBarcode(draft.barcode);
    const { expiry } = draft;
    const qty = Number(draft.qty), min = Number(draft.min);
    const stop = (id, msg) => { toast(msg); $(id).focus(); };

    if (!name) return stop('#f-name', '과자 이름을 입력해 주세요.');
    if (!$('#f-expiry').validity.valid) return stop('#f-expiry', '유통기한 날짜를 다시 확인해 주세요.');
    if (draft.qty === '' || !Number.isInteger(qty) || qty < 1 || qty > 99999) return stop('#f-qty', '입고 수량을 1 이상으로 입력해 주세요.');
    if (draft.min === '' || !Number.isInteger(min) || min < 0 || min > 99999) return stop('#f-min', '최소 수량을 0 이상으로 입력해 주세요.');
    if (barcode && !Parse.validBarcode(barcode) && !confirm('바코드 숫자가 맞지 않는 것 같아요. 그대로 저장할까요?')) return;
    if (!expiry && !confirm('유통기한 없이 저장할까요? 임박 알림에 나오지 않아요.')) return;
    if (expiry && expiry < today() && !confirm(`유통기한(${niceDate(expiry)})이 이미 지났어요. 그대로 저장할까요?`)) return;

    await Store.receive({ barcode, name, expiry, qty, min });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    draft = null;
    photo = null;
    render();
    window.scrollTo(0, 0);
    toast(`${name} ${qty}개 입고했어요`);
  }

  /* ---------- 사진에서 네모 고르기 ---------- */

  function pickBox(text) {
    const wrap = $('#crop'), c = $('#crop-canvas'), ok = $('#crop-ok');
    $('#crop-text').textContent = text;
    wrap.hidden = false;
    const area = $('.crop-area').getBoundingClientRect();
    const fit = Math.min(area.width / photo.width, area.height / photo.height);
    const dpr = window.devicePixelRatio || 1;
    c.style.width = photo.width * fit + 'px';
    c.style.height = photo.height * fit + 'px';
    c.width = Math.round(photo.width * fit * dpr);
    c.height = Math.round(photo.height * fit * dpr);
    const g = c.getContext('2d');
    let box = null, start = null;

    const draw = () => {
      g.drawImage(photo, 0, 0, c.width, c.height);
      if (!box) return;
      const k = c.width / photo.width;
      const r = [box.x * k, box.y * k, box.w * k, box.h * k];
      g.fillStyle = 'rgba(0,0,0,.5)';
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(photo, box.x, box.y, box.w, box.h, ...r);
      g.strokeStyle = '#facc15';
      g.lineWidth = 2 * dpr;
      g.strokeRect(...r);
    };
    const point = e => {
      const r = c.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(photo.width, (e.clientX - r.left) / r.width * photo.width)),
        y: Math.max(0, Math.min(photo.height, (e.clientY - r.top) / r.height * photo.height)),
      };
    };
    c.onpointerdown = e => {
      if (!e.isPrimary) return;
      e.preventDefault();
      c.setPointerCapture(e.pointerId);
      start = point(e);
      box = null;
      ok.disabled = true;
      draw();
    };
    c.onpointermove = e => {
      if (!start || !e.isPrimary) return;
      const p = point(e);
      box = { x: Math.min(p.x, start.x), y: Math.min(p.y, start.y), w: Math.max(1, Math.abs(p.x - start.x)), h: Math.max(1, Math.abs(p.y - start.y)) };
      draw();
    };
    c.onpointerup = c.onpointercancel = () => {
      start = null;
      ok.disabled = !box || box.w * fit < 12 || box.h * fit < 6;
    };
    ok.disabled = true;
    draw();
    return new Promise(resolve => {
      const done = v => { wrap.hidden = true; resolve(v); };
      ok.onclick = () => done(box);
      $('#crop-cancel').onclick = () => done(null);
    });
  }

  /* ---------- 재고 목록 ---------- */

  const qtyControl = (act, attrs, value, label) => `
    <button data-act="${act}" data-step="-1" ${attrs} aria-label="${label} 1개 빼기">−</button>
    <input type="number" inputmode="numeric" min="0" step="1" value="${value}" data-change="${act}" ${attrs} aria-label="${label} 수량">
    <button data-act="${act}" data-step="1" ${attrs} aria-label="${label} 1개 더하기">+</button>`;

  async function renderStock() {
    view.innerHTML = `<input type="search" class="search" id="search" placeholder="이름 또는 바코드 찾기" aria-label="재고 찾기" value="${esc(search)}"><div id="list"></div>`;
    await renderStockList();
  }

  async function renderStockList() {
    const all = await Store.list();
    const list = $('#list');
    if (!list) return;
    const q = search.replace(/\s/g, '').toLowerCase();
    const items = all.filter(p => !q || p.name.replace(/\s/g, '').toLowerCase().includes(q) || p.barcode.includes(q));
    if (!items.length) {
      list.innerHTML = `<p class="hint">${all.length ? '찾는 과자가 없어요.' : '아직 등록한 과자가 없어요. 입고에서 첫 과자를 등록해 주세요.'}</p>`;
      return;
    }
    list.innerHTML = items.map(p => {
      const sum = Store.total(p);
      const live = p.batches.filter(b => b.qty > 0);
      const open = openId === p.id;
      const id = `data-id="${esc(p.id)}"`;
      return `<section class="card">
        <h2>${esc(p.name)}</h2>
        <p class="hint">${live[0] ? `가장 빠른 기한 ${niceDate(esc(live[0].expiry))} ${dayLabel(live[0].expiry)}` : '재고 없음'}${sum <= p.min ? ' <span class="bad">부족</span>' : ''}</p>
        <div class="qty">${qtyControl('total', id, sum, '전체')}
          <button class="btn" style="flex:1;font-size:16px" data-act="toggle" ${id} aria-expanded="${open}">${open ? '접기' : '자세히'}</button></div>
        ${open ? `<div class="detail">
          <p class="hint">위 수량을 줄이면 유통기한이 빠른 것부터 빠져요.</p>
          ${p.batches.map(b => {
            const ids = `${id} data-batch="${esc(b.id)}"`;
            return `<div class="batch"><b>${niceDate(esc(b.expiry))}</b> ${dayLabel(b.expiry)}
              <div class="qty">${qtyControl('batch', ids, b.qty, niceDate(esc(b.expiry)))}
              <button class="btn danger" data-act="del-batch" ${ids}>삭제</button></div></div>`;
          }).join('')}
          <form data-form="product" ${id} class="batch">
            <div class="field"><label>이름<input type="text" name="name" maxlength="60" value="${esc(p.name)}"></label></div>
            <div class="field"><label>최소 수량<input type="number" name="min" inputmode="numeric" min="0" step="1" value="${p.min}"></label></div>
            <p class="hint">바코드 ${esc(p.barcode) || '없음'}</p>
            <div class="row"><button class="btn danger" type="button" data-act="del-product" ${id}>과자 삭제</button><button class="btn primary">변경 저장</button></div>
          </form></div>` : ''}
      </section>`;
    }).join('');
  }

  /* ---------- 부족 / 유통기한 ---------- */

  const shortItems = products => products.filter(p => Store.total(p) <= p.min);
  const soonBatches = products => products
    .flatMap(p => p.batches.map(b => ({ name: p.name, ...b })))
    .filter(b => b.qty > 0 && b.expiry && Parse.daysUntil(b.expiry, today()) <= SOON_DAYS)
    .sort((a, b) => a.expiry.localeCompare(b.expiry));

  async function renderShort() {
    const items = shortItems(await Store.list());
    if (tab !== 'short') return;
    if (!items.length) { view.innerHTML = '<p class="hint">부족한 과자가 없어요.</p>'; return; }
    const [, m, d] = today().split('-').map(Number);
    const text = `[과자 재고 부족] ${m}월 ${d}일\n` + items.map(p => `- ${p.name}: ${Store.total(p)}개 남음 (최소 ${p.min}개)`).join('\n');
    view.innerHTML = `<p>아래 내용을 복사해서 사장님께 보내세요.</p><pre id="short-text">${esc(text)}</pre><button class="btn big primary" data-act="copy">복사</button>`;
  }

  async function renderExpiry() {
    const items = soonBatches(await Store.list());
    if (tab !== 'expiry') return;
    view.innerHTML = `<p class="hint">${SOON_DAYS}일 안에 끝나거나 이미 지난 과자예요.</p>` + (items.length
      ? items.map(b => `<section class="card"><h2>${esc(b.name)}</h2><p>${niceDate(esc(b.expiry))} ${dayLabel(b.expiry)} · ${b.qty}개</p></section>`).join('')
      : '<p>해당하는 과자가 없어요.</p>');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) { // 권한이 없거나 https가 아닐 때
      const t = document.createElement('textarea');
      t.value = text;
      t.style.cssText = 'position:fixed;top:0;opacity:0';
      document.body.append(t);
      t.select();
      const ok = document.execCommand('copy');
      t.remove();
      return ok;
    }
  }

  /* ---------- 공통 ---------- */

  async function updateBadges() {
    const products = await Store.list();
    for (const [id, n] of [['#badge-short', shortItems(products).length], ['#badge-expiry', soonBatches(products).length]]) {
      $(id).textContent = n;
      $(id).hidden = !n;
    }
  }

  function render() {
    $('#title').textContent = TITLES[tab];
    for (const b of document.querySelectorAll('#tabs button')) {
      if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    updateBadges();
    return { receive: renderReceive, stock: renderStock, short: renderShort, expiry: renderExpiry }[tab]();
  }

  // 저장 공간 부족 등으로 실패하면 조용히 넘기지 않는다
  const guard = fn => async (...args) => {
    try { await fn(...args); } catch (e) {
      console.error(e);
      toast('저장하지 못했어요. 휴대폰 저장 공간이나 브라우저 설정을 확인해 주세요.');
    }
  };
  const refreshStock = async () => { await renderStockList(); updateBadges(); };

  const actions = {
    manual() { job++; photo = null; draft = newDraft(); render(); },
    'cancel-draft'() { if (confirm('입력한 내용을 지울까요?')) { draft = null; photo = null; render(); } },
    'pick-name'(b) { $('#f-name').value = b.dataset.name; },
    'crop-name': () => onCrop('name'),
    'crop-date': () => onCrop('date'),
    async toggle(b) { openId = openId === b.dataset.id ? null : b.dataset.id; await renderStockList(); },
    async total(b) {
      const p = (await Store.list()).find(x => x.id === b.dataset.id);
      if (p) await Store.setTotal(p.id, Store.total(p) + Number(b.dataset.step));
      await refreshStock();
    },
    async batch(b) {
      const p = (await Store.list()).find(x => x.id === b.dataset.id);
      const batch = p && p.batches.find(x => x.id === b.dataset.batch);
      if (batch) await Store.setBatchQty(p.id, batch.id, batch.qty + Number(b.dataset.step));
      await refreshStock();
    },
    async 'del-batch'(b) {
      if (!confirm('이 유통기한 묶음을 삭제할까요?')) return;
      await Store.removeBatch(b.dataset.id, b.dataset.batch);
      await refreshStock();
    },
    async 'del-product'(b) {
      if (!confirm('이 과자를 재고에서 완전히 삭제할까요?')) return;
      await Store.removeProduct(b.dataset.id);
      openId = null;
      await refreshStock();
    },
    async copy() { toast(await copyText($('#short-text').textContent) ? '복사했어요. 메시지에 붙여 넣으세요.' : '복사하지 못했어요. 글자를 길게 눌러 복사해 주세요.'); },
  };

  view.addEventListener('click', guard(async e => {
    const b = e.target.closest('[data-act]');
    if (b) await actions[b.dataset.act](b);
  }));

  view.addEventListener('change', guard(async e => {
    const t = e.target;
    if (t.dataset.file) {
      const file = t.files[0];
      t.value = '';
      if (file) await (t.dataset.file === 'photo' ? onPhoto(file) : onBarcodePhoto(file));
    } else if (t.dataset.change) {
      const n = Number(t.value);
      if (t.value === '' || !Number.isInteger(n) || n < 0 || n > 99999) toast('수량은 0 이상의 숫자로 입력해 주세요.');
      else if (t.dataset.change === 'total') await Store.setTotal(t.dataset.id, n);
      else await Store.setBatchQty(t.dataset.id, t.dataset.batch, n);
      await refreshStock();
    } else if (t.id === 'f-barcode') {
      const code = Parse.normalizeBarcode(t.value);
      const p = await Store.findByBarcode(code);
      const f = $('#confirm');
      if (!f || !draft) return;
      // 다음 칸을 누른 직후라, 화면을 다시 그리지 않고 값만 채운다 (키보드가 닫히지 않게)
      if (p) {
        f.elements.name.value = p.name;
        f.elements.min.value = p.min;
        toast(`등록된 상품이에요: ${p.name}`);
      } else if (draft.known) f.elements.name.value = '';
      draft.known = !!p;
    }
  }));

  view.addEventListener('input', guard(async e => {
    if (e.target.id === 'search') { search = e.target.value; await renderStockList(); }
  }));

  view.addEventListener('submit', guard(async e => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'confirm') return saveDraft();
    const name = f.elements.name.value.trim(), min = Number(f.elements.min.value);
    if (!name || f.elements.min.value === '' || !Number.isInteger(min) || min < 0) return toast('이름과 최소 수량을 확인해 주세요.');
    await Store.updateProduct(f.dataset.id, { name, min });
    await refreshStock();
    toast('변경했어요');
  }));

  $('#tabs').addEventListener('click', guard(async e => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    keepInputs();
    tab = b.dataset.tab;
    await render();
    window.scrollTo(0, 0);
  }));

  $('#loading-skip').addEventListener('click', () => {
    job++;
    hideLoading();
    if (!draft) draft = newDraft();
    render();
  });

  Store.onExternalChange(() => { if (tab !== 'receive') render(); else updateBadges(); });

  render();
})();
