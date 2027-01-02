/* 화면 */
(function () {
  'use strict';
  const $ = sel => document.querySelector(sel);
  const view = $('#view');
  const TITLES = { receive: '입고 등록', stock: '재고 목록', short: '부족 알림', expiry: '유통기한 임박', now: '매장 현황' };
  const SOON_DAYS = 30;
  const DEFAULT_MIN = 5;

  let tab = 'receive';
  // 등록 중인 내용. 입고(receive)와 기존 재고 추가(stock)는 서로 섞이지 않게 따로 둔다.
  // draft.shots에 사진(canvas)이 들어 있다. 저장하지 않는다.
  // draft.rows는 유통기한마다 하나씩 { expiry, qty, note, shot }. 언제나 한 줄은 있다.
  // draft.category는 직접 고른 품목(비어 있으면 자동), draft.known은 바코드로 찾은 상품의 id.
  const drafts = { receive: null, stock: null };
  let parked = false;    // 입고를 등록하다가 입고 탭을 다시 눌러 첫 화면으로 나온 상태. 쓰던 내용은 drafts.receive에 있다.
  let screen = 'list';   // 재고 탭 안의 화면. list, add(기존 재고 추가), count(실사), review(실사 확인), sales(판매 추정)
  let job = 0;           // 사진 읽기 번호. 바뀌면 이전 결과는 버린다.
  let openId = null;     // 재고 목록에서 펼친 상품
  const edits = new Map(); // ‘자세히’에서 고치고 아직 저장하지 않은 값. 상품id → { name, min, category }
  let search = '';
  let filter = '';       // 재고 목록에서 고른 품목. 비어 있으면 전체
  const folded = new Set();         // 접어 둔 품목
  const foldedInSearch = new Set(); // 찾는 동안만 쓰는 접힘. 찾기 시작하면 모두 펼친다
  let countFilter = '';  // 실사 화면에서 고른 품목
  let discarding = '';   // 폐기 수량을 입력하는 중인 묶음의 id
  let placing = '';      // 진열 수를 정하는 중인 상품의 id
  let dating = '';       // 유통기한을 고치는 중인 묶음의 id. 새로 적는 중이면 'new'
  const shutParts = new Set(); // 현황에서 접어 둔 부분
  let period = 'day';    // 판매 추정 기간
  const openDays = new Set(); // 판매 추정 기록에서 펼쳐 둔 날
  const HISTORY_STEP = 20;
  let historyShown = HISTORY_STEP;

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
    toastTimer = setTimeout(() => { t.hidden = true; }, Math.max(3500, msg.length * 90)); // 긴 말은 읽을 시간을 더 준다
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

  /* ---------- 입고 / 기존 재고 추가 (같은 화면을 쓰고 말과 색만 다르다) ---------- */

  const newRow = () => ({ expiry: '', qty: '', note: null, shot: null });
  const newDraft = () => ({ barcode: '', name: '', category: '', rows: [newRow()], shown: '', min: String(DEFAULT_MIN), names: [], known: '', notes: {}, shots: {} });
  const WORDS = {
    receive: { qty: '입고 수량', save: '입고 저장', done: (n, q) => `${n} ${q}개 입고했어요. 보관에 들어갔어요` },
    stock: { qty: '추가할 재고 수량', save: '재고에 추가 (입고 아님)', done: (n, q, shown) => `${n} ${q}개를 재고에 추가했어요 (입고 아님). ${shown ? `진열에 ${shown}개, 보관에 ${q - shown}개` : '보관에'} 들어갔어요` },
  };
  const isStock = () => tab === 'stock';

  function renderReceive() {
    if (drafts[tab] && (isStock() || !parked)) return renderConfirm();
    if (drafts[tab]) {
      view.innerHTML = `<div class="banner">등록하던 입고가 있어요: ${esc(drafts[tab].name) || '이름 없음'}<span class="hint">쓰던 내용은 그대로 있어요. 앱을 닫으면 사라져요.</span></div>
        <button class="btn big primary" data-act="resume-draft">이어서 쓰기</button>
        <button class="btn danger" data-act="cancel-draft">지우고 새로 시작</button><div id="today"></div>`;
      return renderToday();
    }
    view.innerHTML = `
      ${isStock() ? `<div class="banner">기존 재고 추가 — 입고가 아니에요
        <span class="hint">매장에 이미 있던 과자를 등록해요. 오늘 입고 목록에는 나오지 않아요.</span></div>` : ''}
      <button class="btn big primary" data-act="scan">바코드 스캔</button>
      <p class="hint">가장 정확해요. 한 번 등록한 과자는 바코드만 찍으면 이름이 나와요. 유통기한은 다음 화면에서 가까이 찍거나 입력해요.</p>
      <label class="btn big">뒷면 전체 사진 찍기<input type="file" id="cam" data-file="photo" accept="image/*" capture="environment"></label>
      <div class="row"><label class="btn">앨범에서 고르기<input type="file" id="album" data-file="photo" accept="image/*"></label>
      <button class="btn" data-act="manual">직접 입력</button></div>
      ${isStock() ? '<button class="btn" style="margin-top:12px" data-act="stock-back">재고 목록으로 돌아가기</button>' : '<div id="today"></div>'}
      <p class="hint" style="margin-top:16px">사진은 휴대폰 안에서만 읽고 저장하지 않아요. 입력한 재고는 이 휴대폰의 이 브라우저에만 저장돼요.</p>`;
    if (!isStock()) return renderToday();
  }

  // 사진을 고르는 중일 수 있으므로 입고 화면 전체가 아니라 이 부분만 다시 그린다
  async function renderToday() {
    const items = await Store.todayIncoming();
    const box = $('#today');
    if (!box) return;
    const [, m, d] = today().split('-').map(Number);
    box.innerHTML = `<h2 class="section">오늘 입고 (${m}월 ${d}일)</h2>${todayCards(items)}`;
  }

  /** 한 번에 입고한 것은 유통기한이 여럿이어도 카드 하나로 */
  function todayGroups(items) {
    const map = new Map();
    for (const e of items) {
      const key = `${e.productId} ${e.at}`;
      if (!map.has(key)) map.set(key, { name: e.name, at: e.at, dates: [] });
      map.get(key).dates.push(e);
    }
    return [...map.values()];
  }
  function todayCards(items) {
    const groups = todayGroups(items);
    if (!groups.length) return '<p class="hint">오늘 입고한 과자가 아직 없어요.</p>';
    return `<p class="hint">${groups.length}건 · 모두 ${sumBy(items, e => e.qty)}개 · 밤 12시가 지나면 새로 시작해요</p>` + groups.map(g => `
        <section class="card today"><div><b>${esc(g.name)}</b>${g.dates.map(e => `<p class="hint">유통기한 ${niceDate(esc(e.expiry))}${g.dates.length > 1 ? ` · ${e.qty}개` : ''}</p>`).join('')}</div>
          <div class="n">${sumBy(g.dates, e => e.qty)}개<p class="hint">${niceClock(g.at)}</p></div></section>`).join('');
  }

  const categoryPicker = selected => `<div class="picks" role="radiogroup" aria-label="품목">${Category.names.map(c =>
    `<label><input type="radio" name="category" value="${c}"${c === selected ? ' checked' : ''}><span>${c}</span></label>`).join('')}</div>`;

  /** 직접 고르지 않았으면 이름과 바코드에 맞는 품목을 골라 둔다 */
  async function suggestCategory() {
    const f = $('#confirm'), d = drafts[tab];
    if (!f || !d || d.category) return;
    const name = f.elements.name.value, code = f.elements.barcode.value;
    const c = await Store.categoryFor({ barcode: Parse.normalizeBarcode(code), name: name.trim() });
    // 기다리는 사이에 직접 골랐거나 이름이 바뀌었으면 그대로 둔다
    if (!d.category && f.elements.name.value === name && f.elements.barcode.value === code) f.elements.category.value = c;
  }

  const note = n => n ? `<p class="${n.warn ? 'warn' : 'hint'}">${esc(n.text)}</p>` : '';

  function renderConfirm() {
    const d = drafts[tab], { whole, name } = d.shots;
    view.innerHTML = `
      <form id="confirm" novalidate autocomplete="off">
        ${isStock() ? '<div class="banner">기존 재고 추가 — 입고가 아니에요</div>' : ''}
        <p><b>내용이 맞는지 확인하고 수량을 입력해 주세요.</b></p>
        ${whole ? '<div data-shot="whole"></div>' : ''}
        <div class="field">
          <label for="f-name">과자 이름</label>
          <input type="text" id="f-name" name="name" maxlength="60" autocomplete="off" value="${esc(d.name)}">
          ${note(d.notes.name)}
          ${d.names.length ? `<div class="chips" aria-label="이름 후보">${d.names.map(n => `<button type="button" data-act="pick-name" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
          ${name ? '<div data-shot="name"></div>' : ''}
          <label class="btn">이름 가까이 찍기<input type="file" data-file="name" accept="image/*" capture="environment"></label>
          <p class="hint">봉지 앞면의 큰 이름이 화면에 꽉 차게 찍어 주세요.</p>
          ${name || whole ? '<button type="button" class="btn" data-act="crop-name">사진에서 이름 부분 골라 읽기</button>' : ''}
        </div>
        <div class="field"><b>품목</b>
          ${categoryPicker(d.category)}
          <p class="hint">이름을 보고 자동으로 골라요. 틀리면 눌러서 바꿔 주세요.</p>
        </div>
        <div class="field">
          <label for="f-barcode">바코드</label>
          <input type="text" id="f-barcode" name="barcode" inputmode="numeric" maxlength="20" autocomplete="off" value="${esc(d.barcode)}">
          ${note(d.notes.barcode)}
          <button type="button" class="btn" data-act="scan">바코드 스캔</button>
          <label class="btn">바코드 사진으로 찍기<input type="file" data-file="barcode" accept="image/*" capture="environment"></label>
        </div>
        ${d.rows.map((r, i) => dateRow(d, r, i)).join('')}
        <div class="field"><button type="button" class="btn add-row" data-act="add-row">＋ 유통기한 추가<small>같은 과자인데 유통기한이 다를 때</small></button>
          <p id="qty-total" role="status"></p></div>
        ${isStock() ? `<div class="field" id="qty-note"><p class="hint"><b>00</b> = 상품만 등록 (재고는 아직 몰라요, 부족에 안 나와요)<br><b>0</b> = 정말 0개 (부족에 나와요)<br>둘 다 유통기한은 적은 대로 남아요.</p><p id="qty-state" role="status"></p></div>
        <div class="field"><label for="f-shown" id="shown-label"></label>
          <input type="text" id="f-shown" name="shown" inputmode="numeric" pattern="[0-9]*" maxlength="5" autocomplete="off" aria-describedby="shown-note" value="${esc(d.shown)}">
          <p class="hint" id="shown-note"></p></div>` : ''}
        <div class="field"><label for="f-min">최소 수량</label>
          <input type="number" id="f-min" name="min" inputmode="numeric" min="0" step="1" value="${esc(d.min)}">
          <p class="hint">재고가 이 수 이하가 되면 부족 목록에 나와요.</p></div>
        <button class="btn big primary" type="submit">${WORDS[tab].save}</button>
        <button class="btn" type="button" data-act="cancel-draft">취소</button>
      </form>`;
    for (const slot of view.querySelectorAll('[data-shot]')) {
      const row = slot.closest('[data-row]');
      const c = row ? d.rows[row.dataset.row].shot : d.shots[slot.dataset.shot];
      c.className = slot.dataset.shot === 'whole' ? 'photo' : 'photo small';
      slot.append(c);
    }
    for (const input of view.querySelectorAll('[name=expiry]')) checkExpiry(input, false);
    explainShown();
    return suggestCategory();
  }

  /** 유통기한 하나와 그 수량. 첫 줄의 id는 f-expiry, f-qty이고 다음 줄부터 뒤에 번호가 붙는다 */
  function dateRow(d, r, i) {
    const n = i ? `-${i}` : '', many = d.rows.length > 1;
    return `<div class="date-row${many ? ' many' : ''}" data-row="${i}" role="group" aria-label="유통기한 ${i + 1}">
        ${many ? `<div class="date-head"><b>유통기한 ${i + 1}</b><button type="button" class="btn danger" data-act="del-row" aria-label="유통기한 ${i + 1} 지우기">지우기</button></div>` : ''}
        <div class="field">
          <label for="f-expiry${n}">유통기한(소비기한)</label>
          <input type="text" id="f-expiry${n}" name="expiry" inputmode="numeric" placeholder="2026.01.01" autocomplete="off" aria-describedby="expiry-check${n}" value="${esc(r.expiry)}">
          <p id="expiry-check${n}" role="status" aria-live="polite"></p>
          ${i ? '' : '<p class="hint">숫자만 누르면 점은 저절로 들어가요. 예: 20260101</p>'}
          ${note(r.note)}
          ${r.shot ? '<div data-shot="date"></div>' : ''}
          <label class="btn">날짜 가까이 찍기<input type="file" data-file="date" accept="image/*" capture="environment"></label>
          ${i ? '' : '<p class="hint">날짜와 ‘까지’가 화면 가로를 거의 채우게, 빛이 반사되지 않게 찍어 주세요.</p>'}
          ${r.shot || d.shots.whole ? '<button type="button" class="btn" data-act="crop-date">사진에서 날짜 부분 골라 읽기</button>' : ''}
        </div>
        <div class="field"><label for="f-qty${n}">${WORDS[tab].qty}${many ? ' (이 유통기한만)' : ''}</label>
          <input ${isStock() ? 'type="text" pattern="[0-9]*" maxlength="5" autocomplete="off" aria-describedby="qty-note"' : 'type="number" min="1" step="1"'} id="f-qty${n}" name="qty" inputmode="numeric" value="${esc(r.qty)}"></div>
      </div>`;
  }
  const rowOf = el => drafts[tab].rows[el.closest('[data-row]').dataset.row];
  const isBlankRow = r => !r.expiry.trim() && r.qty === '';

  /** 유통기한을 여럿 적을 때 모두 몇 개인지 */
  function showTotal() {
    const out = $('#qty-total'), rows = drafts[tab].rows.filter(r => !isBlankRow(r));
    const dates = rows.map(r => Parse.parseTyped(r.expiry).date).filter(Boolean);
    out.textContent = drafts[tab].rows.length < 2 ? '' : `모두 ${sumBy(rows, r => Number(r.qty) || 0)}개${new Set(dates).size < dates.length ? ' · 같은 날짜는 합쳐서 저장해요' : ''}`;
    out.hidden = !out.textContent;
  }

  /** 기존 재고 추가의 진열 수 칸: 수량과 상품에 따라 무슨 뜻인지, 저장하면 어떻게 되는지 보여 준다 */
  async function explainShown() {
    const f = $('#confirm');
    if (!f) return;
    keepInputs();
    showTotal();
    if (!f.elements.shown) return;
    const qtyInputs = () => [...f.querySelectorAll('[name=qty]')].map(x => x.value);
    const values = () => [...['name', 'barcode', 'shown'].map(k => f.elements[k].value), ...qtyInputs()];
    const now = values(), [name, code, shownText] = now;
    const filled = qtyInputs().filter(Boolean), noCount = filled.some(isUnchecked);
    const p = await Store.match({ barcode: Parse.normalizeBarcode(code), name: cleanName(name) });
    if (!f.isConnected || values().join('\n') !== now.join('\n')) return; // 기다리는 사이에 바뀌었다
    const qty = sumBy(filled, Number), n = Number(shownText), before = p ? Store.total(p) : 0, shown = p ? p.shown : 0;
    const state = !noCount ? '' : qty ? '00으로 넣은 유통기한은 ‘수량 미파악’으로 날짜만 남아요.' : before ? `이미 재고가 ${before}개 있는 상품이에요. 00으로 저장해도 재고는 그대로이고 유통기한만 남아요.` : '상품만 등록해요. ‘재고 미파악’으로 표시돼요.';
    $('#qty-state').textContent = state;
    $('#qty-state').hidden = !state;
    const onlyUsual = filled.length > 0 && qty === 0;
    const label = onlyUsual ? '평소 진열 수 (선택)' : shown ? '진열에 더 놓은 수 (선택)' : '그중 진열한 수 (선택)';
    let text;
    if (onlyUsual) text = `추가하는 재고가 0개라 진열은 바뀌지 않아요. 재고가 생기면 ‘채우기’가 이 수까지 채워요.${p && p.usual ? ` 지금은 ${p.usual}개예요. 비워 두면 그대로예요.` : ''}`;
    else {
      text = shown ? `지금 진열 ${shown}개에 더해져요. 이번에 추가하는 것 중 진열에 놓은 수만 넣으세요. 비워 두면 모두 보관이에요.`
        : `나머지는 보관이에요. 비워 두면 모두 보관이에요.${p && p.usual ? '' : ' ‘채우기’도 이 수까지 채워요.'}`;
      if (n > qty && filled.length) text = `추가할 수량(${qty}개)보다 많이 넣을 수 없어요.`;
      else if (qty > 0) text += ` 저장하면 총 ${before + qty} · 진열 ${shown + n} · 보관 ${before + qty - shown - n}`;
    }
    $('#shown-label').textContent = label;
    $('#shown-note').textContent = text;
  }
  // 00(0을 두 번 이상)은 재고를 아직 모른다는 뜻. 0은 정말 0개. 그래서 수량은 글자 그대로 둔다.
  const isUnchecked = qty => /^0{2,}$/.test(qty);
  const cleanName = s => s.trim().replace(/\s+/g, ' ');

  /** 입력한 날짜가 맞는지 바로 아래에 보여 준다. 다 입력하기 전에는 틀렸다고 하지 않는다. */
  function checkExpiry(input, finished) {
    const out = $(`#${input.getAttribute('aria-describedby')}`);
    const r = Parse.parseTyped(input.value);
    const show = r.error && (finished || input.value.replace(/\D/g, '').length >= 8);
    input.setAttribute('aria-invalid', show ? 'true' : 'false');
    out.innerHTML = show ? `<span class="bad">${esc(r.error)}</span>` : r.date ? dayLabel(r.date) : '';
    out.hidden = !out.innerHTML;
    return r;
  }

  // 점을 넣어 주되 커서 자리와 지우기를 방해하지 않는다
  function typeExpiry(e) {
    const input = e.target;
    if (!/^delete/.test(e.inputType || '')) {
      const before = input.value.slice(0, input.selectionStart).replace(/\D/g, '').length;
      const atEnd = input.selectionStart === input.value.length;
      input.value = Parse.formatTyping(input.value);
      let at = input.value.length, seen = 0;
      if (!atEnd) for (at = 0; at < input.value.length && seen < before; at++) if (/\d/.test(input.value[at])) seen++;
      input.setSelectionRange(at, at);
    }
    checkExpiry(input, false);
  }

  // 화면을 다시 그리기 전에 입력하던 값을 보관
  function keepInputs() {
    const f = $('#confirm'), draft = drafts[tab];
    if (!f || !draft) return;
    for (const k of ['name', 'barcode', 'min', 'shown']) if (f.elements[k]) draft[k] = f.elements[k].value;
    for (const el of f.querySelectorAll('[data-row]')) for (const k of ['expiry', 'qty']) rowOf(el)[k] = el.querySelector(`[name=${k}]`).value;
  }
  const isBlank = d => !['name', 'barcode', 'shown', 'category'].some(k => d[k]) && d.rows.every(r => isBlankRow(r) && !r.shot) && d.min === String(DEFAULT_MIN) && !Object.keys(d.shots).length;

  // 다른 상품이 되면 앞 상품에서 고른 품목은 버린다. 등록된 상품은 저장된 품목을 쓴다.
  function setKnown(draft, p) {
    const id = p ? p.id : '';
    if (id !== draft.known) draft.category = '';
    draft.known = id;
  }

  async function applyBarcode(draft, code) {
    draft.barcode = code;
    const p = await Store.findByBarcode(code);
    const wasKnown = draft.known;
    setKnown(draft, p);
    if (p) {
      draft.name = p.name;
      draft.min = String(p.min);
      draft.names = [];
      draft.notes.name = { text: `등록된 상품이에요. ${p.unchecked ? '재고 미파악' : `지금 재고 ${Store.total(p)}개`}` };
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
    unsure: { text: '글자가 또렷하지 않아 틀렸을 수 있어요. 사진과 숫자를 하나씩 꼭 비교해 주세요.', warn: true },
  };
  function applyExpiry(row, r) {
    row.expiry = niceDate(r.date);
    row.note = EXPIRY_NOTE[r.unsure || r.fixed ? 'unsure' : r.source];
  }

  // 이름을 바로잡을 때 견줄 이름들: 내가 저장한 과자 + 자주 팔리는 과자
  const knownNames = async () => [...(await Store.list()).map(p => p.name), ...window.Snacks];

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
    const d = drafts[tab] = newDraft();
    d.shots.whole = canvas;

    $('#loading-text').textContent = '바코드 찾는 중…';
    await paint();
    let angle = 0;
    try {
      const hit = await Reader.readBarcode(canvas);
      if (stale()) return;
      angle = hit.angle;
      if (hit.code) await applyBarcode(d, hit.code);
      else d.notes.barcode = { text: '바코드를 읽지 못했어요. ‘바코드 스캔’을 누르거나 숫자를 입력해 주세요.', warn: true };
    } catch (e) {
      console.warn(e);
      d.notes.barcode = { text: '바코드 인식 기능을 불러오지 못했어요. 인터넷을 확인하거나 숫자를 입력해 주세요.', warn: true };
    }
    if (stale()) return;

    try {
      const r = await Reader.readPackage(canvas, angle, today(), d.known ? null : await knownNames(), m => { if (!stale()) progress(m); }, stale);
      if (stale()) return;
      d.shots.whole = r.photo;
      if (r.expiry) applyExpiry(d.rows[0], r.expiry);
      else d.rows[0].note = { text: '날짜를 찾지 못했어요. ‘날짜 가까이 찍기’를 누르거나 직접 입력해 주세요.', warn: true };
      if (!d.known) {
        // 바코드를 못 읽었어도 이미 등록한 과자 이름이 보이면 먼저 권한다
        const flat = r.text.replace(/\s/g, '');
        const saved = (await Store.list()).map(p => p.name).filter(n => n.length >= 3 && flat.includes(n.replace(/\s/g, '')));
        if (stale()) return;
        d.names = [...new Set([...saved, ...r.names])].slice(0, 5);
        d.name = d.names[0] || '';
        d.notes.name = d.name
          ? { text: '사진에서 짐작한 이름이에요. 틀리면 고쳐 주세요. 한 번 저장하면 다음부터는 바코드로 자동 입력돼요.', warn: true }
          : { text: '이름을 찾지 못했어요. ‘이름 가까이 찍기’를 누르거나 직접 입력해 주세요.', warn: true };
      }
    } catch (e) {
      if (stale()) return;
      console.warn(e);
      d.rows[0].note = { text: '글자 인식 기능을 불러오지 못했어요. 인터넷을 확인하거나 직접 입력해 주세요.', warn: true };
    }
    hideLoading();
    render();
    window.scrollTo(0, 0);
  }

  /** 카메라로 바로 스캔. 첫 화면에서 부르면 새로 등록을 시작한다. */
  async function onScan() {
    keepInputs();
    const r = await Scanner.open();
    if (!r) return;
    if (!drafts[tab]) drafts[tab] = newDraft();
    if (r.file) return onBarcodePhoto(r.file);
    await gotBarcode(drafts[tab], r.code);
    render();
    window.scrollTo(0, 0);
  }

  async function gotBarcode(d, code) {
    d.notes.barcode = { text: '바코드를 읽었어요.' };
    const p = await applyBarcode(d, code);
    if (!p && !d.name) d.notes.name = { text: '처음 보는 바코드예요. 이름을 한 번만 넣어 두면 다음부터 자동으로 나와요.' };
  }

  async function onBarcodePhoto(file) {
    const my = ++job;
    keepInputs();
    const d = drafts[tab];
    showLoading('바코드 찾는 중…');
    await paint();
    let message;
    try {
      const { code } = await Reader.readBarcode(await Reader.loadPhoto(file));
      if (my !== job) return;
      if (code) await gotBarcode(d, code);
      else message = '바코드를 읽지 못했어요. 더 가까이, 빛 반사 없이 찍어 보세요.';
    } catch (e) {
      console.warn(e);
      message = '바코드를 읽지 못했어요. 숫자를 직접 입력해 주세요.';
    }
    if (my !== job) return;
    hideLoading();
    render();
    if (message) toast(message);
  }

  /** 날짜나 이름만 가까이 찍은 사진. 날짜는 단추를 누른 줄(row)에 들어간다 */
  async function onCloseUp(kind, file, row) {
    keepInputs();
    const d = drafts[tab], my = ++job;
    showLoading('사진 여는 중…');
    await paint();
    let shot;
    try {
      shot = await Reader.loadPhoto(file, true);
    } catch (e) {
      if (my !== job) return;
      hideLoading();
      toast('이 사진은 열 수 없어요. 다시 찍어 주세요.');
      return;
    }
    if (my !== job) return;
    if (row) row.shot = shot;
    else d.shots[kind] = shot;
    await readPart(kind, shot, d, my, null, row);
  }

  async function onCrop(kind, row) {
    keepInputs();
    const d = drafts[tab], shot = (row ? row.shot : d.shots[kind]) || d.shots.whole;
    const box = await pickBox(shot, kind === 'date' ? '날짜와 ‘까지’가 들어가게 손가락으로 네모를 그려 주세요' : '과자 이름만 들어가게 손가락으로 네모를 그려 주세요');
    if (box && drafts[tab] === d) await readPart(kind, shot, d, ++job, box, row);
  }

  // shot(또는 그 안의 box)에서 날짜를 읽어 row에, 이름을 읽어 d에 넣는다
  async function readPart(kind, shot, d, my, box, row) {
    const stale = () => my !== job;
    const onProg = m => { if (!stale()) progress(m); };
    showLoading('글자 읽는 중…');
    await paint();
    let message;
    try {
      const part = box ? Reader.cut(shot, box) : shot;
      if (kind === 'date') {
        let r = await Reader.readDateShot(part, today(), onProg, stale);
        if (!r && box && !stale()) r = await Reader.readDateBox(shot, box, today(), onProg, stale);
        if (stale()) return;
        if (r) {
          applyExpiry(row, r);
          message = `${niceDate(r.date)}(으)로 읽었어요. 맞는지 확인해 주세요.`;
        } else message = '날짜를 읽지 못했어요. 더 가까이 밝은 곳에서 다시 찍거나 직접 입력해 주세요.';
      } else {
        let names = await Reader.readNameShot(part, await knownNames(), onProg, stale);
        if (!names.length && box && !stale()) names = await Reader.readNameBox(shot, box, d.names, onProg, stale);
        if (stale()) return;
        if (names.length) {
          d.name = names[0];
          d.names = [...new Set([...names, ...d.names])].slice(0, 6);
          d.notes.name = { text: '사진에서 읽은 이름이에요. 틀리면 아래 후보를 누르거나 고쳐 주세요.', warn: true };
        } else message = '이름을 읽지 못했어요. 장식 글씨는 잘 안 읽혀요. 다시 찍거나 직접 입력해 주세요.';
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
    const draft = drafts[tab], incoming = !isStock();
    const name = cleanName(draft.name);
    const barcode = Parse.normalizeBarcode(draft.barcode);
    const min = Number(draft.min), shown = incoming ? 0 : Number(draft.shown);
    const stop = (id, msg) => { toast(msg); $(id).focus(); };

    if (!name) return stop('#f-name', '과자 이름을 입력해 주세요.');
    const least = incoming ? 1 : 0; // 기존 재고는 0개(상품 등록만)도 된다
    const many = draft.rows.length > 1, dates = [];
    for (const [i, r] of draft.rows.entries()) {
      // 아무것도 안 쓴 줄은 없는 것으로 본다. 모두 비었으면 첫 줄에서 알려 준다.
      if (many && isBlankRow(r) && (i || !draft.rows.every(isBlankRow))) continue;
      const n = i ? `-${i}` : '', which = many ? `유통기한 ${i + 1}: ` : '';
      const { date, error } = checkExpiry($(`#f-expiry${n}`), true);
      if (error) return stop(`#f-expiry${n}`, which + error);
      const q = Number(r.qty);
      if (r.qty === '' || !Number.isInteger(q) || q < least || q > 99999) return stop(`#f-qty${n}`, `${which}수량을 ${least} 이상으로 입력해 주세요.`);
      dates.push({ expiry: date, qty: q, unknown: !incoming && isUnchecked(r.qty) });
    }
    const qty = sumBy(dates, d => d.qty), unchecked = !qty && dates.some(d => d.unknown);
    if (qty > 99999) return stop('#f-qty', '수량을 모두 더해 99999개까지 넣을 수 있어요.');
    if (!Number.isInteger(shown) || shown < 0 || (qty && shown > qty)) return stop('#f-shown', `진열한 수는 추가할 수량(${qty}개)보다 많을 수 없어요.`);
    if (draft.min === '' || !Number.isInteger(min) || min < 0 || min > 99999) return stop('#f-min', '최소 수량을 0 이상으로 입력해 주세요.');
    if (barcode && !Parse.validBarcode(barcode) && !confirm('바코드 숫자가 맞지 않는 것 같아요. 그대로 저장할까요?')) return;
    const noDate = sumBy(dates.filter(d => !d.expiry), d => d.qty), past = [...new Set(dates.map(d => d.expiry).filter(x => x && x < today()))];
    if (noDate && !confirm(`${many ? `${noDate}개는 ` : ''}유통기한 없이 저장할까요? 임박 알림에 나오지 않아요.`)) return;
    if (past.length && !confirm(`유통기한(${past.map(niceDate).join(', ')})이 이미 지났어요. 그대로 저장할까요?`)) return;

    const saved = await Store.add({ barcode, name, category: draft.category, dates, min, incoming, shown });
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    drafts[tab] = null;
    render();
    window.scrollTo(0, 0);
    toast((qty ? WORDS[tab].done(name, qty, shown)
      : saved.unchecked ? `${name} 상품만 등록했어요 (재고 미파악${shown ? `, 평소 진열 ${shown}개` : ''})`
      : unchecked ? `${name}은(는) 이미 재고가 ${Store.total(saved)}개 있어서 재고는 그대로 뒀어요`
      : `${name} 상품을 등록했어요 (추가한 재고 0개${shown ? `, 평소 진열 ${shown}개` : ''})`)
      + (!qty && dates.some(d => d.expiry) ? '. 유통기한은 남겼어요' : '')
      + (saved.ending ? '. 판매 종료 예정이라 부족 목록에는 계속 안 나와요' : ''));
  }

  /* ---------- 사진에서 네모 고르기 ---------- */

  function pickBox(photo, text) {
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
    if (screen !== 'list') return { add: renderReceive, count: renderCount, review: renderReview, sales: renderSales }[screen]();
    const n = Object.keys((await Store.countDraft()).items).length;
    if (!isStock() || screen !== 'list') return;
    view.innerHTML = `<div class="row stock-top"><button class="btn primary" data-act="open-count">재고 실사${n ? `<small>이어서 하기 · ${n}종 입력함</small>` : '<small>남은 개수 세기</small>'}</button>
      <button class="btn" data-act="open-sales">판매 추정<small>몇 개 팔렸나</small></button></div>
      <button class="btn fill-all" data-act="fill-all">전체 진열 완료<small>모든 과자를 보관에서 꺼내 평소 진열 수까지</small></button><div id="fill-result"></div>
      <button class="btn stock-add" data-act="add-stock">＋ 기존 재고 추가 (입고 아님)${drafts.stock ? `<small>이어서 쓰기 · ${esc(drafts.stock.name) || '이름 없음'}</small>` : ''}</button><input type="search" class="search" id="search" placeholder="이름 또는 바코드 찾기" aria-label="재고 찾기" value="${esc(search)}">
      <p class="hint">1개 팔릴 때마다 <b>진열 −1</b>, 보관에서 꺼내 채우면 <b>채우기</b>를 누르세요. 못 누른 판매는 ‘재고 실사’ 때 계산돼요.</p><div id="list"></div>`;
    await renderStockList();
  }

  const grouped = items => Category.names
    .map(name => ({ name, items: items.filter(p => p.category === name) }))
    .filter(g => g.items.length);
  const query = () => search.replace(/\s/g, '').toLowerCase();
  const foldedNow = () => (query() ? foldedInSearch : folded);

  async function renderStockList() {
    const all = await Store.list(), sales = await Store.todaySales(), filled = await Store.lastFill();
    const list = $('#list');
    if (!list) return;
    $('#fill-result').innerHTML = filled ? `<div class="sale-undo fill-undo"><span>${niceClock(filled.at)} 전체 진열 · <b>${filled.move}종 ${filled.qty}개</b> 옮김</span><button class="btn" data-act="undo-fill">되돌리기</button></div>` : '';
    const q = query();
    const items = all.filter(p => !q || p.name.replace(/\s/g, '').toLowerCase().includes(q) || p.barcode.includes(q));
    if (!items.length) {
      list.innerHTML = `<p class="hint">${all.length ? '찾는 과자가 없어요.' : '아직 등록한 과자가 없어요. 매장에 이미 있는 과자는 위의 ‘기존 재고 추가’로, 새로 들어온 과자는 입고에서 등록해 주세요.'}</p>`;
      return;
    }
    const groups = grouped(items);
    if (!groups.some(g => g.name === filter)) filter = ''; // 고른 품목이 비면 전체로
    const chip = (value, text, n) => `<button data-act="filter" data-category="${value}" aria-pressed="${filter === value}">${text} ${n}</button>`;
    list.innerHTML = `<div class="filters" role="group" aria-label="품목 골라 보기">${chip('', '전체', items.length)}${groups.map(g => chip(g.name, g.name, g.items.length)).join('')}</div>`
      + groups.filter(g => !filter || g.name === filter).map(g => {
        const shut = foldedNow().has(g.name);
        return `<section class="group" data-category="${g.name}">
          <h2><button class="group-head" data-act="fold" data-category="${g.name}" aria-expanded="${!shut}"><span>${g.name}</span>
            <span class="count">${g.items.length}종 · ${g.items.reduce((s, p) => s + Store.total(p), 0)}개</span></button></h2>
          ${shut ? '' : productCards(g.items, sales)}</section>`;
      }).join('');
  }

  const productCards = (items, sales) => items.map(p => {
    const sum = Store.total(p);
    const first = p.batches.find(hasDate) || p.batches.find(b => b.note);
    const open = openId === p.id;
    const form = { ...p, ...edits.get(p.id) };
    const id = `data-id="${esc(p.id)}"`;
    return `<section class="card">
      <h3>${esc(p.name)}</h3>
      <p class="hint">${p.unchecked ? '<span class="ending">재고 미파악</span> ' : sum ? '' : '재고 없음 '}${first ? `${sum && first.qty ? '가장 빠른 기한' : '적어 둔 기한'} ${niceDate(esc(first.expiry))} ${dayLabel(first.expiry)}${first.note === 'unknown' && !p.unchecked ? ' <span class="ending">수량 미파악</span>' : ''}` : ''}${p.ending ? ' <span class="ending">판매 종료 예정</span>' : isShort(p) ? ' <span class="bad">부족</span>' : ''}</p>
      ${p.unchecked ? '<p class="hint">재고를 아직 안 셌어요. ‘재고 실사’로 세거나 ‘자세히’에서 총 재고를 넣어 주세요.</p>' : splitLine(p)}
      ${shelfControl(p, id, sales[p.id])}
      <div class="row shelf"><button class="btn" data-act="place" ${id}>진열 수 정하기</button>
        <button class="btn" data-act="toggle" ${id} aria-expanded="${open}">${open ? '접기' : `자세히${edits.has(p.id) ? '<small>저장 안 한 변경 있음</small>' : ''}`}</button></div>
      ${open ? `<div class="detail">
        <div class="batch"><b>총 재고 바로잡기</b>
          <p class="hint">기록이 틀렸을 때만 고치세요. 판매로 세지 않아요. 보관이 바뀌고, 줄이면 유통기한이 빠른 것부터 빠져요.</p>
          <div class="qty">${qtyControl('total', id, p.unchecked ? '' : sum, '총 재고')}</div></div>
        ${p.batches.map(b => {
          const ids = `${id} data-batch="${esc(b.id)}"`;
          const unknown = b.note === 'unknown';
          return `<div class="batch"><b>${niceDate(esc(b.expiry))}</b> ${dayLabel(b.expiry)}${unknown ? ' <span class="ending">수량 미파악</span>' : ''}
            <div class="qty">${qtyControl('batch', ids, unknown ? '' : b.qty, niceDate(esc(b.expiry)))}
            <button class="btn danger" data-act="del-batch" ${ids}>삭제</button></div>
            ${dating === b.id ? dateForm(ids, b) : `<button class="btn discard" data-act="date-edit" ${ids}>${b.expiry ? '날짜 고치기' : '유통기한 넣기'}</button>`}${discardControl(p.id, b)}</div>`;
        }).join('')}
        <div class="batch">${dating === 'new' ? dateForm(id) : `<button class="btn" data-act="date-edit" ${id} data-batch="new">＋ 유통기한 추가</button>`}</div>
        <p class="hint">버린 과자는 ‘폐기’로 남겨 주세요. ‘삭제’는 잘못 등록한 것을 지울 때 써요.</p>
        <div class="batch"><button class="btn" data-act="ending" data-on="${p.ending ? '' : '1'}" ${id}>${p.ending ? '판매 종료 예정 취소<small>부족 목록에 다시 나와요</small>' : '판매 종료 예정으로 표시<small>재고가 떨어져도 부족 목록에 안 나와요</small>'}</button></div>
        <form data-form="product" ${id}${edits.has(p.id) && edits.get(p.id).category ? ` data-category="${form.category}"` : ''} class="batch">
          ${edits.has(p.id) ? '<p class="warn">아직 저장하지 않은 변경이 있어요. ‘변경 저장’을 눌러 주세요. ‘접기’를 누르면 지워져요.</p>' : ''}
          <div class="field"><label>이름<input type="text" name="name" maxlength="60" value="${esc(form.name)}"></label></div>
          <div class="field"><b>품목</b>${categoryPicker(form.category)}</div>
          <div class="field"><label>최소 수량<input type="number" name="min" inputmode="numeric" min="0" step="1" value="${esc(form.min)}"></label></div>
          <p class="hint">바코드 ${esc(p.barcode) || '없음'}</p>
          <div class="row"><button class="btn danger" type="button" data-act="del-product" ${id}>과자 삭제</button><button class="btn primary">변경 저장</button></div>
        </form></div>` : ''}
    </section>`;
  }).join('');

  const backOf = p => Store.total(p) - p.shown; // 보관
  const splitLine = p => `<p class="split"><span>총 <b>${Store.total(p)}</b></span> · <span>진열 <b>${p.shown}</b></span> · <span>보관 <b>${backOf(p)}</b></span></p>`;

  /** 진열 −1, 채우기, 되돌리기. 진열 수를 정한 적이 없으면 안내만, 정하는 중이면 입력칸이 나온다 */
  function shelfControl(p, id, sale) {
    const undo = sale ? `<div class="sale-undo"><span>오늘 <b>${sale.qty}개</b> 팔림</span>${sale.undoId
      ? `<button class="btn" data-act="unsell" data-id="${esc(sale.undoId)}">1개 되돌리기</button>` : ''}</div>` : '';
    if (placing === p.id) {
      return `<form data-form="place" ${id} class="place-box" novalidate>
        <label>진열한 수 (총 ${Store.total(p)}개 중)<input type="text" name="qty" inputmode="numeric" pattern="[0-9]*" maxlength="5" autocomplete="off" value="${p.shown || p.usual || ''}"></label>
        <p class="hint">나머지는 보관이 돼요. 총 재고는 그대로이고 판매로 세지 않아요.</p>
        <label class="check"><input type="checkbox" name="remember" checked><span>‘채우기’도 이 수까지 채우기</span></label>
        <div class="row"><button class="btn" type="button" data-act="place-cancel">취소</button><button class="btn primary">진열 저장</button></div></form>${undo}`;
    }
    if (!p.usual && !p.shown) return undo;
    const back = backOf(p), full = p.shown >= p.usual;
    const fill = p.usual ? `<button class="btn" data-act="fill" ${id}${full || !back ? ' disabled' : ''}>채우기<small>${full ? '다 찼어요' : back ? `${Math.min(p.usual, p.shown + back)}개로` : '보관 없음'}</small></button>` : '';
    return `<div class="row shelf"><button class="btn primary" data-act="sell" ${id}${p.shown ? '' : ' disabled'}>진열 −1<small>${p.shown ? '1개 팔림' : '진열 없음'}</small></button>${fill}</div>${undo}`;
  }

  /** ‘자세히’에서 유통기한을 고치거나(b) 새로 적는 칸. 새로 적을 때는 수량을 비워 둘 수 있다 */
  const dateForm = (ids, b) => `<form data-form="date" ${ids} class="place-box" novalidate autocomplete="off">
      <label>유통기한<input type="text" name="expiry" inputmode="numeric" placeholder="2026.01.01" autocomplete="off" aria-describedby="date-check" value="${b && b.expiry ? niceDate(esc(b.expiry)) : ''}"></label>
      <p id="date-check" role="status" aria-live="polite" hidden></p>
      ${b ? '<p class="hint">같은 날짜가 이미 있으면 합쳐져요. 수량은 그대로예요.</p>' : `<label>수량<input type="text" name="qty" inputmode="numeric" pattern="[0-9]*" maxlength="5" autocomplete="off"></label>
      <p class="hint">넣은 수량만큼 총 재고가 늘어요. 모르면 비워 두세요. ‘수량 미파악’으로 날짜만 남아요.</p>`}
      <div class="row"><button class="btn" type="button" data-act="date-cancel">취소</button><button class="btn primary">날짜 저장</button></div></form>`;

  /** 위 칸을 저장한다. 잘못 썼거나 그만두면 false */
  async function saveDate(f) {
    const stop = (input, msg) => { toast(msg); input.focus(); return false; };
    const input = f.elements.expiry, qty = f.elements.qty && f.elements.qty.value.trim();
    const { date, error } = checkExpiry(input, true);
    if (error || !date) return stop(input, error || '유통기한을 입력해 주세요.');
    if (qty && !/^\d{1,5}$/.test(qty)) return stop(f.elements.qty, '수량을 숫자로 입력해 주세요. 모르면 비워 두세요.');
    if (date < today() && date !== (f.dataset.batch ? Parse.parseTyped(input.defaultValue).date : '') && !confirm(`유통기한(${niceDate(date)})이 이미 지났어요. 그대로 저장할까요?`)) return false;
    if (f.dataset.batch) await Store.setBatchExpiry(f.dataset.id, f.dataset.batch, date);
    else await Store.addDate(f.dataset.id, { expiry: date, qty: Number(qty), unknown: !qty || isUnchecked(qty) });
    dating = '';
    return true;
  }

  /** 폐기 단추. 누르면 수량을 확인하는 칸이 나온다 */
  function discardControl(productId, b) {
    if (b.qty < 1) return '';
    const ids = `data-id="${esc(productId)}" data-batch="${esc(b.id)}"`;
    if (discarding !== b.id) return `<button class="btn discard" data-act="discard" ${ids}>폐기</button>`;
    return `<form data-form="discard" ${ids} class="discard-box" novalidate>
      <label>폐기할 수량 (이 묶음 ${b.qty}개)<input type="text" name="qty" inputmode="numeric" pattern="[0-9]*" maxlength="5" autocomplete="off" value="${b.qty}"></label>
      <p class="hint">재고에서 빠지고, 판매로 세지 않아요. 보관에서 먼저 빠지니, 진열에 있던 것이면 ‘진열 수 정하기’로 맞춰 주세요.</p>
      <div class="row"><button class="btn" type="button" data-act="discard-cancel">취소</button><button class="btn danger">폐기 저장</button></div></form>`;
  }

  /* ---------- 재고 실사 ---------- */

  const backButton = '<button class="btn" data-act="stock-back">재고 목록으로 돌아가기</button>';
  const niceDay = ms => { const d = new Date(ms); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
  const niceTime = ms => `${niceDay(ms)} ${niceClock(ms)}`;
  const niceClock = ms => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const sumBy = (items, f) => items.reduce((s, x) => s + f(x), 0);

  async function renderCount() {
    const all = await Store.list(), draft = await Store.countDraft();
    if (!isStock() || screen !== 'count') return;
    if (!all.length) { view.innerHTML = `<p>아직 등록한 과자가 없어요. 먼저 재고를 등록해 주세요.</p>${backButton}`; return; }
    const groups = grouped(all), entered = Object.values(draft.items);
    if (!groups.some(g => g.name === countFilter)) countFilter = '';
    const chip = (value, text, k) => `<button data-act="count-filter" data-category="${value}" aria-pressed="${countFilter === value}">${text} ${k}</button>`;
    view.innerHTML = `
      <p><b>매장에 남은 개수를 세어 넣어 주세요.</b></p>
      <p class="hint">진열과 보관을 따로 세요. 기록과 같으면 ‘그대로’만 누르세요. 안 센 과자는 바뀌지 않아요. ‘채우기’를 안 누르고 진열을 채웠다면 보관도 꼭 세어 주세요. 새로 들어온 과자는 입고, 버린 과자는 폐기로 먼저 등록해야 판매가 맞게 나와요.</p>
      ${entered.length && !sameDay(draft.startedAt) ? `<p class="warn">${niceDay(draft.startedAt)}에 입력하던 실사예요. 그 뒤에 팔렸을 수 있으니, 오래됐으면 지우고 다시 세어 주세요.</p>` : ''}
      <div class="filters" role="group" aria-label="품목 골라 보기">${chip('', '전체', all.length)}${groups.map(g => chip(g.name, g.name, g.items.length)).join('')}</div>
      ${groups.filter(g => !countFilter || g.name === countFilter).map(g => `<section class="group"><h2 class="group-title">${g.name}</h2>
        ${g.items.map(p => countCard(p, draft.items[p.id])).join('')}</section>`).join('')}
      ${backButton}
      <button class="btn danger" id="count-clear" style="margin-top:8px" data-act="count-clear">입력 모두 지우기</button>
      <div class="count-bar"><span id="count-n" role="status"></span><button class="btn primary" id="count-review" data-act="count-review">확인하고 저장</button></div>`;
    showCounted(entered);
  }
  const sameDay = ms => new Date(ms).toDateString() === new Date().toDateString();

  function countCard(p, c) {
    const name = esc(p.name);
    const row = (key, label, record) => `<div class="qty"><b>${label}</b><button data-act="count-step" data-step="-1" aria-label="${name} ${label} 1개 빼기">−</button>
        <input type="text" inputmode="numeric" pattern="[0-9]*" maxlength="5" autocomplete="off" data-count="${key}" placeholder="${record}" value="${c && c[key] !== null ? c[key] : ''}" aria-label="${name} ${label} 개수">
        <button data-act="count-step" data-step="1" aria-label="${name} ${label} 1개 더하기">+</button></div>`;
    return `<section class="card count" data-id="${esc(p.id)}" data-system="${Store.total(p)}" data-shown="${p.shown}"${p.unchecked ? ' data-unchecked="1"' : ''}>
      <h3>${name}</h3>
      <p class="hint">${p.unchecked ? '재고 미파악' : `기록 총 <b>${Store.total(p)}개</b>`} · ${p.countedAt ? `지난 실사 ${niceDay(p.countedAt)}` : '실사한 적 없음'}</p>
      ${row('shown', '진열', p.shown)}${row('back', '보관', backOf(p))}
      <div class="count-state">${countState(recordOf(p), c)}</div></section>`;
  }
  const recordOf = p => ({ system: Store.total(p), shown: p.shown, unchecked: p.unchecked });

  /** 카드 아래의 설명과 단추. now는 지금 기록 { system, shown } */
  function countState(now, c) {
    const btn = (act, text) => `<button class="btn count-btn" data-act="${act}">${text}</button>`;
    const say = (cls, text) => `<p class="count-note ${cls}">${text}</p>`;
    if (!c) return say('hint', '아직 안 셌어요') + btn('count-same', now.unchecked ? '둘 다 0개' : '둘 다 그대로');
    if (c.changed) {
      const diff = (label, a, b) => (a === b ? '' : ` ${label} ${a}개 → ${b}개`);
      return say('bad', `센 뒤에 재고 기록이 바뀌었어요 (${(diff('총', c.system, now.system) + diff('진열', c.systemShown, now.shown)).trim()}). 다시 세어 보고, 넣은 개수가 맞으면 ‘맞아요’를 눌러 주세요.`) + btn('count-keep', '맞아요');
    }
    if (c.shown === null) return say('warn', '진열도 세어 주세요') + btn('count-same', `진열 ${now.shown}개 그대로`);
    if (c.back === null) return say('warn', '보관도 세어 주세요') + btn('count-same', `보관 ${now.system - now.shown}개 그대로`);
    const diff = now.system - c.shown - c.back;
    return (diff > 0 ? say('sold', `총 ${diff}개 줄었어요 → 판매 추정`)
      : diff < 0 ? say('warn', `총 ${-diff}개 더 많아요 → 재고만 바로잡아요`)
        : c.shown !== now.shown ? say('ok', '총 개수는 같아요 → 진열 수만 바꿔요') : say('ok', '기록과 같아요')) + btn('count-drop', '지우기');
  }

  const isCounted = c => c.value !== null;
  function showCounted(entered) {
    const n = entered.filter(isCounted).length, half = entered.length - n;
    $('#count-n').innerHTML = (n ? `${n}종 셌어요` : '0종 셌어요') + (half ? `<small>${half}종은 하나만 셈</small>` : '');
    $('#count-review').disabled = !n;
    $('#count-clear').hidden = !entered.length;
  }

  /** 입력칸의 개수를 바로 저장해 두고 설명만 다시 그린다 (키보드가 닫히지 않게 입력칸은 그대로 둔다) */
  async function saveCounted(card) {
    const value = key => { const v = countInput(card, key).value; return v === '' ? null : Number(v); };
    const now = { system: Number(card.dataset.system), shown: Number(card.dataset.shown), unchecked: Boolean(card.dataset.unchecked) };
    const c = { shown: value('shown'), back: value('back') };
    await Store.setCount(card.dataset.id, { ...c, system: now.system, systemShown: now.shown });
    card.querySelector('.count-state').innerHTML = countState(now, c.shown === null && c.back === null ? null : c);
    const entered = Object.values((await Store.countDraft()).items);
    if ($('#count-n')) showCounted(entered);
  }
  const countInput = (card, key) => card.querySelector(`[data-count=${key}]`);
  const countRecord = (card, key) => Number(key === 'shown' ? card.dataset.shown : card.dataset.system - card.dataset.shown);

  async function renderReview() {
    const all = await Store.list(), { items } = await Store.countDraft();
    if (!isStock() || screen !== 'review') return;
    const rows = all.filter(p => items[p.id]).map(p => ({ name: p.name, ...items[p.id] }));
    if (!rows.length) { screen = 'count'; return render(); }
    const ready = rows.filter(x => !x.changed && isCounted(x)), half = rows.filter(x => !x.changed && !isCounted(x)), changed = rows.filter(x => x.changed);
    const less = ready.filter(x => x.value < x.system), more = ready.filter(x => x.value > x.system);
    const moved = ready.filter(x => x.value === x.system && x.shown !== x.systemShown);
    const same = ready.length - less.length - more.length - moved.length;
    const split = x => `<small>진열 ${x.systemShown} → ${x.shown} · 보관 ${x.system - x.systemShown} → ${x.back}</small>`;
    const part = (title, list, hint, f, sub = () => '') => (list.length ? `<section class="card"><h2>${title}</h2><p class="hint">${hint}</p>${list.map(x =>
      `<div class="line"><span>${esc(x.name)}${sub(x)}</span><b>${f(x)}</b></div>`).join('')}</section>` : '');
    view.innerHTML = `
      <p><b>저장하기 전에 확인해 주세요.</b></p>
      ${part(`판매 추정 ${sumBy(less, x => x.system - x.value)}개`, less, '줄어든 만큼 팔린 것으로 봐요. 유통기한이 빠른 것부터 빠져요.', x => `${x.system} → ${x.value} <span class="sold">−${x.system - x.value}</span>`, split)}
      ${part('기록보다 많은 것', more, '재고만 바로잡고, 판매에서 빼지 않아요.', x => `${x.system} → ${x.value} <span class="warn">+${x.value - x.system}</span>`, split)}
      ${part('진열 수만 바뀌는 것', moved, '총 개수는 그대로예요. 판매로 세지 않아요.', x => `총 ${x.system}`, split)}
      ${part('하나만 센 것 (저장 안 됨)', half, '진열과 보관을 모두 세어야 저장돼요. 돌아가서 마저 세어 주세요.', x => (x.shown === null ? '진열 안 셈' : '보관 안 셈'))}
      ${part('이번 저장에서 빠지는 것', changed, '센 뒤에 재고 기록이 바뀌었어요. 돌아가서 다시 세어 주세요.', x => (isCounted(x) ? `입력 ${x.value}` : '하나만 셈'))}
      <p>${same ? `기록과 같은 것 ${same}종. ` : ''}${all.length > rows.length ? `안 센 것 ${all.length - rows.length}종은 바뀌지 않아요.` : '모든 과자를 셌어요.'}</p>
      <button class="btn big primary" data-act="count-save"${ready.length ? '' : ' disabled'}>실사 저장</button>
      <button class="btn" data-act="open-count">돌아가서 고치기</button>`;
  }

  /* ---------- 판매 추정 ---------- */

  const PERIODS = { day: '오늘', week: '최근 7일', month: '이번 달' };
  function periodStart() {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), period === 'month' ? 1 : d.getDate() - (period === 'week' ? 6 : 0)).getTime();
  }
  const outOf = e => -sumBy(e.moves, m => m.qty); // 폐기하거나 판 수량
  const sold = x => Math.max(0, x.system - x.counted);

  /** 같은 상품끼리 더해 많은 것부터. rows: [{ productId, name, deleted, qty, at, prevAt, tapped }] tapped는 qty 중 진열 −1로 누른 수 */
  function byProduct(rows) {
    const map = new Map();
    for (const x of rows) {
      const t = map.get(x.productId);
      if (!t) map.set(x.productId, { ...x });
      else {
        t.qty += x.qty;
        t.tapped = (t.tapped || 0) + (x.tapped || 0);
        if (x.prevAt !== undefined) t.prevAt = t.prevAt === undefined ? x.prevAt : Math.min(t.prevAt, x.prevAt);
        t.at = Math.max(t.at, x.at);
      }
    }
    return [...map.values()].sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ko'));
  }
  const nameOf = x => esc(x.name) + (x.deleted ? ' <span class="hint">(삭제한 과자)</span>' : '');

  async function renderSales() {
    const log = await Store.history();
    if (!isStock() || screen !== 'sales') return;
    const from = periodStart(), live = log.filter(e => !e.undone && e.at >= from);
    const counts = live.filter(e => e.type === 'count');
    const items = counts.flatMap(e => e.items.map(x => ({ ...x, at: e.at })));
    const taps = live.filter(e => e.type === 'sale').map(e => ({ ...e, qty: outOf(e), tapped: outOf(e) }));
    const sales = byProduct([...items.filter(sold).map(x => ({ ...x, qty: sold(x) })), ...taps]);
    const basis = x => [x.tapped ? `진열 −1 ${x.tapped}개` : '', x.prevAt === undefined ? ''
      : `${x.tapped ? `실사 ${x.qty - x.tapped}개 · ` : ''}${x.prevAt ? `${niceDay(x.prevAt)} 실사 뒤` : '첫 실사 · 등록한 뒤'} ~ ${niceDay(x.at)}`].filter(Boolean).join('<br>');
    const over = sumBy(items, x => Math.max(0, x.counted - x.system));
    const thrown = byProduct(live.filter(e => e.type === 'discard').map(e => ({ ...e, qty: outOf(e) })));
    const last = log.find(e => e.type === 'count' && !e.undone);
    const cards = historyCards(log);
    const line = (x, sub) => `<div class="line"><span>${nameOf(x)}${sub ? `<small>${sub}</small>` : ''}</span><b>${x.qty}개</b></div>`;
    view.innerHTML = `
      <div class="filters" role="group" aria-label="기간">${Object.entries(PERIODS).map(([k, t]) => `<button data-act="period" data-period="${k}" aria-pressed="${k === period}">${t}</button>`).join('')}</div>
      <section class="card" id="sales"><h2>판매 추정 ${sumBy(sales, x => x.qty)}개${sales.length ? ` · ${sales.length}종` : ''}</h2>
        <p class="hint">실제 판매 기록이 아니라 <b>추정</b>이에요. ‘진열 −1’로 누른 것에 실사에서 더 줄어든 것을 더해요. 잃어버린 것도 들어가고, 실사에서 줄어든 것은 모두 실사한 날에 잡혀요.</p>
        ${sales.map(x => line(x, basis(x))).join('')
          || `<p>${counts.length ? '실사에서 줄어든 과자가 없어요.' : '이 기간에 한 실사가 없어서 알 수 없어요.'}</p>`}
        ${over ? `<p class="hint">기록보다 많아서 바로잡은 ${over}개는 판매에서 빼지 않았어요.</p>` : ''}
        <p class="hint">${last ? `마지막 실사: ${niceTime(last.at)}` : '아직 재고 실사를 한 적이 없어요.'}</p></section>
      <section class="card" id="discards"><h2>폐기 ${sumBy(thrown, x => x.qty)}개</h2>
        <p class="hint">판매 추정에 들어가지 않아요.</p>${thrown.map(x => line(x)).join('')}</section>
      <h2 class="section">기록</h2>
      ${log.length ? `<p class="hint">약 3개월(100일) 동안 남아요. 실사는 마지막 것부터 취소할 수 있어요.</p>${cards.slice(0, historyShown).map(historyCard).join('')}` : '<p class="hint">아직 기록이 없어요.</p>'}
      ${cards.length > historyShown ? '<button class="btn" style="margin-bottom:12px" data-act="history-more">더 보기</button>' : ''}
      ${backButton}`;
  }

  /** 진열 −1 기록은 하루치를 카드 하나로 모은다 */
  function historyCards(log) {
    const days = new Map(), cards = [];
    for (const e of log) {
      const day = new Date(e.at).toDateString();
      if (e.type !== 'sale') cards.push(e);
      else if (days.has(day)) days.get(day).sales.push(e);
      else {
        const card = { type: 'sales', at: e.at, sales: [e] };
        days.set(day, card);
        cards.push(card);
      }
    }
    return cards;
  }

  function historyCard(e) {
    if (e.type === 'sales') return `<section class="card log"><details${openDays.has(niceDay(e.at)) ? ' open' : ''} data-day="${niceDay(e.at)}"><summary>${niceDay(e.at)} <b>진열 −1</b><br>${sumBy(e.sales, outOf)}개 팔림</summary>
      ${e.sales.map(x => `<div class="line"><span>${nameOf(x)}<small>${outOf(x)}개</small></span>${x.canUndo ? `<button class="btn" data-act="unsell" data-id="${esc(x.id)}">1개 되돌리기</button>` : ''}</div>`).join('')}</details></section>`;
    const undone = e.undone ? ' <span class="bad">취소함</span>' : '';
    const undo = e.canUndo ? `<button class="btn danger" data-act="undo" data-id="${esc(e.id)}">이 ${e.type === 'count' ? '실사' : '폐기'} 취소</button>` : '';
    if (e.type !== 'count') return `<section class="card log"><p>${niceTime(e.at)} <b>폐기</b>${undone}<br>${nameOf(e)} ${outOf(e)}개</p>${undo}</section>`;
    return `<section class="card log"><details><summary>${niceTime(e.at)} <b>실사</b>${undone}<br>${e.items.length + e.same.length}종 셈 · 판매 추정 ${sumBy(e.items, sold)}개</summary>
      ${e.items.map(x => `<div class="line"><span>${nameOf(x)}${x.shownFrom === undefined ? '' : `<small>진열 ${x.shownFrom} → ${x.shownTo}</small>`}</span><b>${x.system} → ${x.counted}</b></div>`).join('')}
      ${e.same.length ? `<p class="hint">기록과 같은 것 ${e.same.length}종</p>` : ''}</details>${undo}</section>`;
  }

  /* ---------- 부족 / 유통기한 ---------- */

  const isShort = p => !p.ending && !p.unchecked && Store.total(p) <= p.min;
  const hasDate = b => b.qty > 0 || b.note === 'unknown'; // 남아 있거나, 남았을지 모르는 것
  const shortItems = products => products.filter(isShort);
  const soonBatches = products => products
    .flatMap(p => p.batches.map(b => ({ name: p.name, productId: p.id, ...b })))
    .filter(b => hasDate(b) && b.expiry && Parse.daysUntil(b.expiry, today()) <= SOON_DAYS)
    .sort((a, b) => a.expiry.localeCompare(b.expiry));

  const endingRow = (p, on, text) => `<div class="line"><span>${esc(p.name)}<small>${p.unchecked ? '재고 미파악' : `${Store.total(p)}개 남음 (최소 ${p.min}개)`}</small></span><button class="btn" data-act="ending" data-on="${on}" data-id="${esc(p.id)}" aria-label="${esc(p.name)} ${text}">${text}</button></div>`;
  function excludedCard(all) {
    const ending = all.filter(p => p.ending), open = $('#excluded') && $('#excluded').open;
    return ending.length ? `<section class="card"><details id="excluded"${open ? ' open' : ''}><summary>제외한 상품 ${ending.length}종 (판매 종료 예정)</summary>${ending.map(p => endingRow(p, '', '다시 알림')).join('')}</details></section>` : '';
  }
  function shortText(items) {
    const [, m, d] = today().split('-').map(Number);
    return `[과자 재고 부족] ${m}월 ${d}일` + grouped(items).map(g => `\n\n■ ${g.name}\n`
      + g.items.map(p => `- ${p.name}: ${Store.total(p)}개 남음 (최소 ${p.min}개)`).join('\n')).join('');
  }

  async function renderShort() {
    const all = await Store.list(), items = shortItems(all);
    if (tab !== 'short') return;
    view.innerHTML = (items.length ? `<pre id="short-text">${esc(shortText(items))}</pre><button class="btn big primary" data-act="copy">복사</button>
      <section class="card"><h2>부족 목록에서 제외</h2><p class="hint">남은 재고만 팔고 그만둘 과자는 ‘제외’를 누르세요. 판매 종료 예정으로 표시되고, 재고는 그대로예요.</p>${items.map(p => endingRow(p, '1', '제외')).join('')}</section>`
      : '<p class="hint">부족한 과자가 없어요.</p>') + excludedCard(all);
  }

  function expiryCard(b) {
    const ids = `data-id="${esc(b.productId)}" data-batch="${esc(b.id)}"`;
    return `<section class="card"><h2>${esc(b.name)}</h2><p>${niceDate(esc(b.expiry))} ${dayLabel(b.expiry)} · ${b.qty ? `${b.qty}개` : '<span class="ending">수량 미파악</span>'}</p>${b.qty ? discardControl(b.productId, b)
      : `<div class="row shelf"><button class="btn" data-act="date-gone" ${ids}>남은 것 없음<small>목록에서 빼기</small></button><button class="btn" data-act="show" ${ids}>수량 넣기<small>재고에서 열기</small></button></div>`}</section>`;
  }
  const expiryCards = items => `<p class="hint">${SOON_DAYS}일 안에 끝나거나 이미 지난 과자예요.</p>${items.map(expiryCard).join('') || '<p>해당하는 과자가 없어요.</p>'}`;

  async function renderExpiry() {
    const items = soonBatches(await Store.list());
    if (tab === 'expiry') view.innerHTML = expiryCards(items);
  }

  /* ---------- 현황: 오늘 입고, 부족, 유통기한을 한 화면에 ---------- */

  async function renderNow() {
    const all = await Store.list(), incoming = await Store.todayIncoming();
    if (tab !== 'now') return;
    const items = shortItems(all), soon = soonBatches(all), past = soon.filter(b => b.expiry < today()).length;
    const part = (key, title, count, body) => `<details class="part" data-part="${key}"${shutParts.has(key) ? '' : ' open'}><summary><span>${title}</span><span class="count">${count}</span></summary>${body}</details>`;
    const short = items.length ? `<pre id="short-text" hidden>${esc(shortText(items))}</pre><section class="card">${items.map(p => endingRow(p, '1', '제외')).join('')}</section><button class="btn primary" data-act="copy">부족 목록 복사</button>` : '<p class="hint">부족한 과자가 없어요.</p>';
    view.innerHTML = part('today', '오늘 입고', `${todayGroups(incoming).length}건`, todayCards(incoming))
      + part('short', '재고 부족', `${items.length}종`, short + excludedCard(all))
      + part('expiry', '유통기한', soon.length ? [past && `지남 ${past}`, soon.length - past && `임박 ${soon.length - past}`].filter(Boolean).join(' · ') : '0건', expiryCards(soon));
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
    const stockMode = isStock() && screen === 'add';
    $('#title').textContent = (isStock() && { add: '기존 재고 추가', count: '재고 실사', review: '실사 확인', sales: '판매 추정' }[screen]) || TITLES[tab];
    document.body.classList.toggle('stock-mode', stockMode);
    for (const b of document.querySelectorAll('#tabs button')) {
      if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    updateBadges();
    return { receive: renderReceive, stock: renderStock, short: renderShort, expiry: renderExpiry, now: renderNow }[tab]();
  }

  // 저장 공간 부족 등으로 실패하면 조용히 넘기지 않는다
  const guard = fn => async (...args) => {
    try { await fn(...args); } catch (e) {
      console.error(e);
      toast('저장하지 못했어요. 휴대폰 저장 공간이나 브라우저 설정을 확인해 주세요.');
    }
  };
  const refreshStock = async () => { await ({ short: renderShort, expiry: renderExpiry, now: renderNow }[tab] || renderStockList)(); updateBadges(); };
  const go = async to => { screen = to; discarding = placing = dating = ''; await render(); window.scrollTo(0, 0); };

  const actions = {
    scan: onScan,
    manual() { job++; drafts[tab] = newDraft(); render(); },
    async 'resume-draft'() { parked = false; await render(); window.scrollTo(0, 0); },
    'cancel-draft'() { if (confirm('입력한 내용을 지울까요?')) { drafts[tab] = null; parked = false; render(); } },
    'add-stock': () => go('add'),
    'stock-back': () => go('list'),
    'open-count': () => go('count'),
    'open-sales': () => { historyShown = HISTORY_STEP; return go('sales'); },
    'count-review': () => go('review'),
    'count-filter'(b) { countFilter = b.dataset.category; return renderCount(); },
    'count-step'(b) {
      const card = b.closest('.count'), input = b.parentElement.querySelector('[data-count]');
      const from = input.value === '' ? countRecord(card, input.dataset.count) : Number(input.value);
      input.value = Math.max(0, Math.min(99999, from + Number(b.dataset.step)));
      return saveCounted(card);
    },
    // 아직 비어 있는 칸만 기록과 같다고 넣는다
    'count-same'(b) {
      const card = b.closest('.count');
      for (const key of ['shown', 'back']) {
        const input = countInput(card, key);
        if (input.value === '') input.value = countRecord(card, key);
      }
      return saveCounted(card);
    },
    'count-keep': b => saveCounted(b.closest('.count')),
    'count-drop'(b) {
      const card = b.closest('.count');
      countInput(card, 'shown').value = countInput(card, 'back').value = '';
      return saveCounted(card);
    },
    async 'count-clear'() {
      if (!confirm('실사에 입력한 개수를 모두 지울까요? 재고는 바뀌지 않아요.')) return;
      await Store.clearCount();
      await go('count');
    },
    async 'count-save'() {
      const r = await Store.saveCount();
      const left = r.skipped ? ` 재고 기록이 바뀐 ${r.skipped}종은 다시 세어 주세요.` : r.unfinished ? ` 하나만 센 ${r.unfinished}종은 저장하지 않았어요.` : '';
      if (!r.saved) { await go('count'); return toast(`저장한 것이 없어요.${left}`); }
      period = 'day';
      historyShown = HISTORY_STEP;
      await go('sales');
      toast(`실사를 저장했어요. 판매 추정 ${r.sold}개.${left}`);
    },
    period(b) { period = b.dataset.period; return renderSales(); },
    'history-more'() { historyShown += HISTORY_STEP; return renderSales(); },
    async undo(b) {
      const e = (await Store.history()).find(x => x.id === b.dataset.id);
      if (!e) return;
      let text;
      if (e.type === 'discard') text = `${niceTime(e.at)} 폐기를 취소하고 ${e.name} ${outOf(e)}개를 재고에 되돌릴까요?`;
      else {
        const moved = e.items.filter(x => !x.deleted && x.now !== x.counted).length;
        text = `${niceTime(e.at)} 실사를 취소할까요?\n판매 추정 ${sumBy(e.items, sold)}개가 없어지고, 그만큼 재고가 돌아와요.`
          + (moved ? `\n실사 뒤에 수량이 바뀐 과자 ${moved}종은 그 변경을 그대로 두고 실사한 만큼만 되돌려요. 취소한 뒤 수량을 확인해 주세요.` : '');
      }
      if (!confirm(text)) return;
      const ok = await Store.undo(e.id);
      await render();
      toast(ok ? '취소했어요. 재고를 되돌렸어요.' : '지금은 취소할 수 없어요.');
    },
    async discard(b) { discarding = b.dataset.batch; await refreshStock(); },
    async 'discard-cancel'() { discarding = ''; await refreshStock(); },
    'pick-name'(b) { $('#f-name').value = b.dataset.name; explainShown(); return suggestCategory(); },
    filter(b) {
      filter = b.dataset.category;
      foldedNow().delete(filter); // 접어 둔 품목을 고르면 펼쳐서 보여 준다
      return renderStockList();
    },
    fold(b) {
      const set = foldedNow(), c = b.dataset.category;
      if (!set.delete(c)) set.add(c);
      return renderStockList();
    },
    'crop-name': () => onCrop('name'),
    'crop-date': b => onCrop('date', rowOf(b)),
    'add-row'() {
      keepInputs();
      const rows = drafts[tab].rows;
      rows.push(newRow());
      render();
      $(`[data-row="${rows.length - 1}"]`).scrollIntoView({ block: 'center' });
    },
    'del-row'(b) {
      keepInputs();
      const d = drafts[tab], r = rowOf(b);
      if (!(isBlankRow(r) && !r.shot) && !confirm(`이 유통기한${r.expiry ? `(${r.expiry})` : ''}과 수량을 지울까요?`)) return;
      d.rows = d.rows.filter(x => x !== r);
      render();
    },
    async 'date-edit'(b) {
      dating = b.dataset.batch;
      await refreshStock();
      const input = $('[data-form=date] [name=expiry]');
      if (input) input.focus();
    },
    async 'date-cancel'() { dating = ''; await refreshStock(); },
    async 'date-gone'(b) {
      if (!confirm('이 유통기한의 과자가 매장에 하나도 없나요?\n수량을 0개로 적고 유통기한 목록에서 빼요.')) return;
      await Store.setBatchQty(b.dataset.id, b.dataset.batch, 0);
      await refreshStock();
      toast('0개로 적고 유통기한 목록에서 뺐어요.');
    },
    /** 재고 탭에서 그 과자를 펼쳐 보여 준다 */
    async show(b) {
      const id = b.dataset.id, p = (await Store.list()).find(x => x.id === id);
      if (!p) return;
      tab = 'stock';
      screen = 'list';
      search = filter = discarding = placing = dating = '';
      folded.delete(p.category);
      openId = id;
      await render();
      const card = view.querySelector(`[data-act=toggle][data-id="${id}"]`);
      if (card) card.closest('.card').scrollIntoView({ block: 'start' });
    },
    async toggle(b) {
      const id = b.dataset.id;
      dating = '';
      if (openId === id) edits.delete(id);
      openId = openId === id ? null : id;
      await renderStockList();
    },
    async sell(b) {
      if (!await Store.sell(b.dataset.id)) toast('진열된 것이 없어요. 먼저 채우기를 눌러 주세요.');
      await refreshStock();
    },
    async unsell(b) {
      const ok = await Store.unsell(b.dataset.id);
      await (screen === 'sales' ? render() : refreshStock());
      toast(ok ? '판매 1개를 되돌렸어요.' : '지금은 되돌릴 수 없어요.');
    },
    async fill(b) {
      const n = await Store.fill(b.dataset.id);
      await refreshStock();
      toast(n ? `보관에서 ${n}개를 진열로 옮겼어요. 총 재고는 그대로예요.` : '보관에서 옮길 것이 없어요.');
    },
    async 'fill-all'() {
      const plan = await Store.fillPlan();
      const howTo = '각 과자의 ‘진열 수 정하기’에서 정하면 다음부터 채워져요.';
      if (!plan.move) {
        return toast('지금 채울 것이 없어요.' + (plan.full ? ` ${plan.full}종은 이미 다 찼어요.` : '') + (plan.empty ? ` ${plan.empty}종은 보관이 없어요.` : '')
          + (plan.unset ? ` ${plan.unset}종은 평소 진열 수를 안 정했어요. ${howTo}` : ''));
      }
      if (!confirm([
        `보관에서 ${plan.move}종 ${plan.qty}개를 꺼내 진열을 채울까요?`,
        '총 재고는 그대로이고 판매로 세지 않아요.',
        search || filter ? '지금 안 보이는 과자도 모두 채워요.' : '',
        plan.partial ? `· ${plan.partial}종은 보관이 모자라 있는 만큼만 채워요` : '',
        plan.empty ? `· ${plan.empty}종은 보관이 없어 못 채워요` : '',
        plan.full ? `· ${plan.full}종은 이미 다 찼어요` : '',
        plan.unset ? `· ${plan.unset}종은 평소 진열 수를 안 정해서 건너뛰어요. ${howTo}` : '',
        plan.recount ? `· 입력하던 실사 ${plan.recount}종은 진열 기록이 바뀌어 다시 확인해야 해요` : '',
      ].filter(Boolean).join('\n'))) return;
      const r = await Store.fillAll();
      await refreshStock();
      toast(`${r.move}종 ${r.qty}개를 진열로 옮겼어요.${plan.partial + plan.empty ? ` ${plan.partial + plan.empty}종은 보관이 모자라 다 못 채웠어요.` : ''}${plan.unset ? ` ${plan.unset}종은 평소 진열 수가 없어 건너뛰었어요.` : ''}`);
    },
    async 'undo-fill'() {
      const r = await Store.undoFill();
      await refreshStock();
      toast(r.move ? `${r.move}종을 전체 진열 전으로 되돌렸어요.${r.kept ? ` 그 뒤에 수량이 바뀐 ${r.kept}종은 그대로 뒀어요.` : ''}` : '지금은 되돌릴 수 없어요.');
    },
    async place(b) {
      placing = placing === b.dataset.id ? '' : b.dataset.id;
      await refreshStock();
      const input = $('[data-form=place] [name=qty]');
      if (input) { input.focus(); input.select(); }
    },
    async 'place-cancel'() { placing = ''; await refreshStock(); },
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
    async ending(b) {
      const on = Boolean(b.dataset.on);
      await Store.setEnding(b.dataset.id, on);
      await refreshStock();
      toast(on ? '판매 종료 예정으로 표시했어요. 부족 목록에 나오지 않아요.' : '판매 종료 예정을 취소했어요. 부족하면 다시 알려 드려요.');
    },
    async 'del-product'(b) {
      if (!confirm('이 과자를 재고에서 완전히 삭제할까요?')) return;
      await Store.removeProduct(b.dataset.id);
      edits.delete(b.dataset.id);
      openId = null;
      await refreshStock();
    },
    async copy() { toast(await copyText($('#short-text').textContent) ? '복사했어요. 메시지에 붙여 넣으세요.' : '복사하지 못했어요. 글자를 길게 눌러 복사해 주세요.'); },
  };

  view.addEventListener('click', guard(async e => {
    const b = e.target.closest('[data-act]');
    if (b) await actions[b.dataset.act](b);
    // change와 달리 click은 이미 골라진 품목을 다시 눌러도 온다. 그것도 직접 고른 것으로 친다.
    if (e.target.name === 'category') {
      const f = e.target.form;
      if (f.id === 'confirm') drafts[tab].category = e.target.value;
      else { f.dataset.category = e.target.value; keepEdit(f); }
    }
  }));

  function keepEdit(f) {
    edits.set(f.dataset.id, { name: f.elements.name.value, min: f.elements.min.value, ...(f.dataset.category && { category: f.dataset.category }) });
  }

  /** ‘자세히’의 수량 칸에 직접 쓴 값을 저장한다. 잘못된 값이면 false */
  async function saveQty(t) {
    const n = Number(t.value);
    if (t.value === '' || !Number.isInteger(n) || n < 0 || n > 99999) {
      toast('수량은 0 이상의 숫자로 입력해 주세요.');
      return false;
    }
    if (t.dataset.change === 'total') await Store.setTotal(t.dataset.id, n);
    else await Store.setBatchQty(t.dataset.id, t.dataset.batch, n);
    return true;
  }

  // toggle은 위로 전달되지 않으므로 내려올 때 받는다
  view.addEventListener('toggle', e => {
    const { day, part } = e.target.dataset;
    if (part) shutParts[e.target.open ? 'delete' : 'add'](part);
    if (day) openDays[e.target.open ? 'add' : 'delete'](day);
  }, true);

  view.addEventListener('change', guard(async e => {
    const t = e.target;
    if (t.dataset.file) {
      const file = t.files[0];
      t.value = '';
      if (file) await ({ photo: onPhoto, barcode: onBarcodePhoto }[t.dataset.file] || (f => onCloseUp(t.dataset.file, f, t.dataset.file === 'date' ? rowOf(t) : undefined)))(file);
    } else if (t.dataset.change) {
      await saveQty(t);
      // 숫자를 쓰고 바로 다른 단추를 누른 것일 수 있다. 그 단추가 눌린 다음에 다시 그린다.
      await new Promise(r => setTimeout(r, 0));
      await refreshStock();
    } else if (t.id === 'f-barcode') {
      const code = Parse.normalizeBarcode(t.value);
      const p = await Store.findByBarcode(code);
      const f = $('#confirm'), draft = drafts[tab];
      if (!f || !draft) return;
      // 다음 칸을 누른 직후라, 화면을 다시 그리지 않고 값만 채운다 (키보드가 닫히지 않게)
      if (p) {
        f.elements.name.value = p.name;
        f.elements.min.value = p.min;
        toast(`등록된 상품이에요: ${p.name}`);
      } else if (draft.known) f.elements.name.value = '';
      setKnown(draft, p);
      explainShown();
      await suggestCategory();
    } else if (t.name === 'expiry') checkExpiry(t, true);
  }));

  view.addEventListener('input', guard(async e => {
    if ('count' in e.target.dataset) {
      const t = e.target, digits = t.value.replace(/\D/g, '');
      if (digits !== t.value) t.value = digits;
      await saveCounted(t.closest('.count'));
    }
    if (e.target.id === 'search') {
      search = e.target.value;
      filter = ''; // 찾기는 모든 품목에서
      foldedInSearch.clear();
      await renderStockList();
    }
    const inForm = e.target.form && e.target.form.id === 'confirm', { name } = e.target;
    if (inForm && isStock() && ['shown', 'qty'].includes(name)) e.target.value = e.target.value.replace(/\D/g, '');
    if (name === 'expiry') typeExpiry(e);
    if (inForm && ['name', 'barcode', 'qty', 'shown', 'expiry'].includes(name)) explainShown();
    if (e.target.form && e.target.form.dataset.form === 'product') keepEdit(e.target.form);
    if (e.target.id === 'f-name') await suggestCategory();
  }));

  view.addEventListener('submit', guard(async e => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'confirm') return saveDraft();
    if (f.dataset.form === 'date') {
      const unknown = f.elements.qty && !Number(f.elements.qty.value);
      if (!await saveDate(f)) return;
      await refreshStock();
      const p = (await Store.list()).find(x => x.id === f.dataset.id);
      return toast(`유통기한을 저장했어요.${unknown && p && p.unchecked ? ' 재고 미파악이라 부족 목록에는 안 나와요.' : ''}`);
    }
    if (f.dataset.form === 'discard') {
      const qty = f.elements.qty.value.trim();
      if (!/^\d+$/.test(qty) || !await Store.discard(f.dataset.id, f.dataset.batch, Number(qty))) return toast('폐기할 수량을 묶음에 남은 수량 안에서 입력해 주세요.');
      discarding = '';
      await refreshStock();
      return toast(`${Number(qty)}개를 폐기했어요. 판매로 세지 않아요.`);
    }
    if (f.dataset.form === 'place') {
      const qty = f.elements.qty.value.trim();
      const p = (await Store.list()).find(x => x.id === f.dataset.id);
      if (!p) return;
      if (!/^\d+$/.test(qty)) return toast('진열한 수를 숫자로 입력해 주세요.');
      if (!await Store.setShown(p.id, Number(qty), f.elements.remember.checked)) return toast(`총 재고가 ${Store.total(p)}개라 그보다 많이 진열할 수 없어요.`);
      placing = '';
      await refreshStock();
      return toast(`진열 ${Number(qty)}개, 보관 ${Store.total(p) - Number(qty)}개로 정했어요.`);
    }
    const name = f.elements.name.value.trim(), min = Number(f.elements.min.value);
    if (!name || f.elements.min.value === '' || !Number.isInteger(min) || min < 0) return toast('이름과 최소 수량을 확인해 주세요.');
    // 수량 칸에 쓴 값이 아직 저장되지 않았으면 같이 저장한다
    for (const t of f.closest('.detail').querySelectorAll('[data-change]')) if (t.value !== t.defaultValue && !await saveQty(t)) return;
    // 쓰다 만 유통기한도 같이 저장한다. 아무것도 안 바꿨으면 그냥 닫는다
    const dateBox = f.closest('.detail').querySelector('[data-form=date]');
    if (dateBox && [...dateBox.querySelectorAll('input')].some(t => t.value !== t.defaultValue) && !await saveDate(dateBox)) return;
    dating = '';
    const category = async () => ((await Store.list()).find(p => p.id === f.dataset.id) || {}).category;
    const before = await category();
    await Store.updateProduct(f.dataset.id, { name, min, category: f.dataset.category });
    const after = await category();
    if (after !== before) folded.delete(after); // 옮겨 간 품목이 접혀 있으면 펼친다
    edits.delete(f.dataset.id);
    openId = null;
    discarding = '';
    await refreshStock();
    // 펼친 부분이 없어져 화면이 밀리므로, 고친 과자가 보이게 한다
    const card = view.querySelector(`[data-act=toggle][data-id="${f.dataset.id}"]`);
    if (card) card.closest('.card').scrollIntoView({ block: 'nearest' });
    toast(after !== before ? `‘${after}’ 품목으로 옮겼어요` : '변경했어요');
  }));

  /** 이미 열린 탭을 다시 누르면 그 탭의 첫 화면으로. 쓰던 내용은 버리지 않고 이어서 쓸 수 있게 둔다. */
  function goHome() {
    if (drafts[tab] && isBlank(drafts[tab])) drafts[tab] = null;
    if (tab === 'receive') parked = Boolean(drafts.receive);
    if (tab === 'stock') {
      screen = 'list';
      openId = null;
    }
  }

  $('#tabs').addEventListener('click', guard(async e => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    keepInputs();
    if (b.dataset.tab === tab) goHome();
    tab = b.dataset.tab;
    discarding = placing = dating = '';
    await render();
    window.scrollTo(0, 0);
  }));

  $('#loading-skip').addEventListener('click', () => {
    job++;
    hideLoading();
    if (!drafts[tab]) drafts[tab] = newDraft();
    render();
  });

  // 입력하던 화면은 건드리지 않고, 목록만 새로 그린다
  function refresh() {
    updateBadges();
    if (tab === 'receive') return renderToday();
    if (tab === 'stock' && screen === 'list') return renderStockList();
    // 실사 개수를 입력하는 중이면 키보드가 닫히지 않게 둔다. 기록이 달라졌으면 저장할 때 걸러진다.
    if (tab === 'stock' && (screen === 'add' || (screen === 'count' && document.activeElement.matches('[data-count]')))) return null;
    return render();
  }
  Store.onExternalChange(refresh);

  // 앱을 켜 둔 채 자정이 지나거나, 다음 날 다시 열었을 때 오늘 입고와 남은 날짜를 새로 계산한다
  let shownDay = today();
  function checkDay() {
    if (document.hidden || shownDay === today()) return;
    shownDay = today();
    refresh();
  }
  setInterval(checkDay, 15000);
  document.addEventListener('visibilitychange', checkDay);
  window.addEventListener('pageshow', checkDay);
  window.addEventListener('focus', checkDay);

  render();
})();
