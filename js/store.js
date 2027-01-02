/*
 * 저장소. 앱의 다른 부분은 localStorage를 직접 쓰지 않고 여기 함수만 부른다.
 * 나중에 여러 명이 함께 쓰려면 이 파일의 read/write와 함수들을 서버용으로 바꾸면 된다.
 * (그래서 지금도 모두 async 함수로 되어 있다.)
 *
 * 상품: { id, barcode, name, min, category, countedAt, shown, usual, ending, unchecked, batches: [{ id, expiry: 'YYYY-MM-DD' | '', qty }] }
 *   총 재고는 batches 수량의 합, shown은 그중 진열한 수(언제나 0 이상 총 재고 이하), 보관은 총 재고 - shown.
 *   usual은 평소 진열하는 수. ‘채우기’가 이 수까지 채운다. 둘 다 없는 예전 상품은 0으로 본다.
 *   ending이 true면 판매 종료 예정: 재고가 떨어지면 그만 파는 상품이라 부족 목록에서 뺀다. 입고해도 풀리지 않는다.
 *   unchecked가 true면 재고 미파악: 상품만 등록하고 아직 안 셌다. 총 재고가 0일 때만 있고, 부족으로 보지 않는다. 재고를 넣거나 세면 없어진다.
 *   묶음의 note는 수량 없이 유통기한만 적어 둔 것: 'unknown'은 수량 미파악(임박 목록에 나온다), 'zero'는 정말 0개(카드에만 나온다).
 *     qty가 0일 때만 있고, 수량이 들어오면 없어진다. 총 재고에는 더하지 않는다.
 *   category가 없는 예전 상품은 읽을 때 이름으로 짐작한다 (category.js)
 *   countedAt은 마지막 재고 실사 시각(밀리초). 실사한 적이 없으면 없다.
 * 입고 기록: incoming [{ id, productId, name, qty, expiry, at(밀리초) }] — 오늘 것만 남긴다.
 * 판매·실사·폐기 기록: log, 오래된 것부터. LOG_DAYS가 지나면 지운다. 취소한 기록은 undone(밀리초)이 붙고 계산에서 빠진다.
 *   실사 { id, type: 'count', at, items: [{ productId, name, system, counted, prevAt, moves }], same: [{ productId, prevAt }] }
 *     실사 전에 재고 미파악이었으면 items와 same에 unchecked: true를 둔다 (취소할 때 되살린다)
 *     실사 전에 수량 없이 적어 둔 유통기한은 notes: { 묶음id: note }에 둔다 (취소할 때 되살린다)
 *     system은 실사 전 기록, counted는 센 개수, prevAt은 그 상품의 지난 실사 시각. 개수가 맞은 상품은 same에만 둔다.
 *     shownFrom, shownTo는 실사 전과 후의 진열 수. 총 개수는 맞고 진열만 달라도 items에 둔다 (moves는 빈 배열).
 *     moves [{ batchId, expiry, qty }]는 묶음마다 더하거나(+) 뺀(-) 수량. 취소할 때 거꾸로 적용한다.
 *   폐기 { id, type: 'discard', at, productId, name, shownFrom, shownTo, moves }
 *   판매(진열 −1) { id, type: 'sale', at, productId, name, moves } — 같은 날 같은 상품은 한 기록에 모은다. at은 마지막으로 누른 시각.
 * 전체 진열: lastFill { at, moves: [{ productId, from, to, total }] } — 마지막 한 번만. from, to는 전과 후의 진열 수, total은 그때의 총 재고.
 * 저장 전 실사 입력은 다른 키(DRAFT_KEY)에 둔다: { startedAt, items: { 상품id: { shown, back, system, systemShown } } }
 *     shown, back은 센 진열·보관 수(안 셌으면 null), system과 systemShown은 셀 때의 총 재고와 진열 기록
 */
(function () {
  'use strict';
  const KEY = 'snack-stock-v1';
  const DRAFT_KEY = 'snack-stock-count-draft';
  const LOG_DAYS = 100;

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const int = v => Math.max(0, Math.min(99999, Math.floor(Number(v)) || 0));
  const sameName = (a, b) => a.replace(/\s/g, '').toLowerCase() === b.replace(/\s/g, '').toLowerCase();
  const total = p => p.batches.reduce((s, b) => s + b.qty, 0);
  // 유통기한 빠른 순, 날짜 없는 묶음은 맨 뒤
  const sortBatches = p => p.batches.sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999'));

  // 진열 수를 0 이상 총 재고 이하로 맞춘다. 재고가 줄면 보관이 먼저 줄고, 보관이 없을 때만 진열이 준다.
  const settle = p => {
    p.shown = Math.min(int(p.shown), total(p));
    p.usual = int(p.usual);
    if (total(p)) delete p.unchecked;
    for (const b of p.batches) if (b.qty > 0) delete b.note;
    return p;
  };

  const unknownDates = p => p.batches.filter(b => !b.qty && b.note === 'unknown');
  /** 수량 없이 적어 둔 유통기한을 모두 수량 미파악(unknown)이나 0개(zero)로 바꾼다 */
  const markDates = (p, note) => { for (const b of p.batches) if (!b.qty && b.note) b.note = note; };

  /** 유통기한 하나를 넣는다. 같은 유통기한이 있으면 거기에 더한다. 수량이 0이면 날짜만 남긴다(총 재고는 그대로). */
  function putDate(p, { expiry, qty, unknown }) {
    let b = p.batches.find(x => x.expiry === expiry);
    if (!b) {
      if (!qty && !expiry) return;
      p.batches.push(b = { id: newId(), expiry, qty: 0 });
    }
    b.qty = int(b.qty + qty);
    if (!b.qty && expiry) b.note = unknown ? 'unknown' : 'zero';
    sortBatches(p);
  }

  const dayOf = ms => new Date(ms).toDateString(); // 휴대폰 시간 기준 날짜
  const isToday = e => dayOf(e.at) === dayOf(Date.now());

  const list = v => (Array.isArray(v) ? v : []);

  function readAll() {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { products: [], incoming: [], log: [] };
    try {
      const data = JSON.parse(raw);
      // incoming이나 log가 없는 예전 데이터도 그대로 쓴다
      if (Array.isArray(data.products)) {
        data.products.forEach(settle);
        return { ...data, incoming: list(data.incoming), log: list(data.log) };
      }
    } catch (e) { /* 아래에서 처리 */ }
    // 망가진 데이터를 덮어써서 잃지 않도록 따로 남겨 둔다
    localStorage.setItem(KEY + '-broken', raw);
    return { products: [], incoming: [], log: [] };
  }

  const read = () => readAll().products;
  const withCategory = p => p && { ...p, category: Category.of(p) };

  // 같은 바코드, 없으면 같은 이름의 상품
  const findMatch = (products, barcode, name) => (barcode
    ? products.find(x => x.barcode === barcode) || products.find(x => !x.barcode && sameName(x.name, name))
    : products.find(x => sameName(x.name, name)));

  function write(data) {
    data.products.forEach(settle);
    const oldest = Date.now() - LOG_DAYS * 86400000;
    localStorage.setItem(KEY, JSON.stringify({ ...data, incoming: data.incoming.filter(isToday), log: data.log.filter(e => e.at >= oldest) }));
  }

  async function change(id, fn) {
    const data = readAll();
    const p = data.products.find(x => x.id === id);
    if (!p) return;
    fn(p);
    write(data);
  }

  /** n개를 유통기한이 빠른 묶음부터 뺀다. 뺀 내역을 돌려준다. */
  function takeOut(p, n) {
    const moves = [];
    sortBatches(p);
    for (const b of p.batches) {
      const take = Math.min(b.qty, n);
      if (take <= 0) continue;
      b.qty -= take;
      n -= take;
      moves.push({ batchId: b.id, expiry: b.expiry, qty: -take });
    }
    return moves;
  }

  /** n개를 남아 있는 가장 빠른 묶음에 더한다. 남은 것이 없으면 날짜만 적어 둔 유통기한 중 가장 빠른 것에. */
  function putIn(p, n) {
    sortBatches(p);
    let b = p.batches.find(x => x.qty > 0) || unknownDates(p)[0] || p.batches.find(x => x.note) || p.batches[p.batches.length - 1];
    if (!b) p.batches.push(b = { id: newId(), expiry: '', qty: 0 });
    b.qty += n;
    return [{ batchId: b.id, expiry: b.expiry, qty: n }];
  }

  /** moves를 거꾸로 적용한다. 그 뒤에 바뀐 수량은 건드리지 않는다. 묶음이 없어졌으면 같은 유통기한으로 되살린다. */
  function reverse(p, moves) {
    for (const m of moves) {
      let b = p.batches.find(x => x.id === m.batchId) || p.batches.find(x => x.expiry === m.expiry);
      if (m.qty < 0) {
        if (!b) p.batches.push(b = { id: m.batchId, expiry: m.expiry, qty: 0 });
        b.qty -= m.qty;
      } else {
        const take = b ? Math.min(b.qty, m.qty) : 0;
        if (take) b.qty -= take;
        takeOut(p, m.qty - take); // 그 묶음에 모자라면 다른 묶음에서. 재고는 0 아래로 내려가지 않는다
      }
    }
    sortBatches(p);
  }

  function readDraft() {
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY));
      if (d && d.items && typeof d.items === 'object') {
        // 진열을 나누기 전에 입력하던 것은 총 개수 하나뿐이다. 그때는 모두 보관이었다.
        for (const c of Object.values(d.items)) if ('value' in c) { Object.assign(c, { shown: 0, back: c.value, systemShown: 0 }); delete c.value; }
        return d;
      }
    } catch (e) { /* 망가진 입력은 버린다 */ }
    return { startedAt: 0, items: {} };
  }
  function writeDraft(d) {
    if (Object.keys(d.items).length) localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    else localStorage.removeItem(DRAFT_KEY);
  }

  const counted = c => c.shown !== null && c.back !== null; // 진열과 보관을 모두 세었다
  const stale = (c, p) => c.system !== total(p) || c.systemShown !== p.shown;

  // 평소 진열 수까지 보관에서 더 꺼낼 수 있는 수
  const canFill = p => Math.max(0, Math.min(p.usual, total(p)) - p.shown);

  /** 지금 되돌릴 수 있는 전체 진열 내역. 그 뒤에 팔거나 고치거나 실사한 상품은 지금 수량이 맞으므로 뺀다. */
  const fillUndoable = ({ products, lastFill }) => (lastFill && isToday(lastFill) ? lastFill.moves : []).filter(m => {
    const p = products.find(x => x.id === m.productId);
    return p && p.shown === m.to && total(p) === m.total && !(p.countedAt >= lastFill.at);
  });

  const lastCount = log => log.filter(e => e.type === 'count' && !e.undone).pop();
  // 폐기나 판매 뒤에 실사를 했다면 센 개수가 우선이므로, 그것만 따로 취소할 수 없다
  const canUndo = (e, { products, log }) => {
    if (e.undone) return false;
    if (e.type === 'count') return e === lastCount(log);
    const p = products.find(x => x.id === e.productId);
    return Boolean(p) && !(p.countedAt >= e.at);
  };

  window.Store = {
    total,

    async list() {
      return read().map(withCategory).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    },

    async findByBarcode(barcode) {
      return withCategory(barcode && read().find(p => p.barcode === barcode)) || null;
    },

    /** 이 바코드·이름으로 저장하면 들어갈 품목: 이미 있는 상품이면 그 품목, 아니면 이름으로 짐작 */
    async categoryFor({ barcode, name }) {
      return Category.of({ ...findMatch(read(), barcode, name), name });
    },

    /** 이 바코드·이름으로 저장하면 더해질 상품. 없으면 null */
    async match({ barcode, name }) {
      return withCategory(findMatch(read(), barcode, name)) || null;
    },

    /** 오늘(0시부터) 입고한 기록, 최근 것부터 */
    async todayIncoming() {
      const { products, incoming } = readAll();
      return incoming.filter(isToday).sort((a, b) => b.at - a.at)
        .map(e => ({ ...e, name: (products.find(p => p.id === e.productId) || e).name }));
    },

    /**
     * 재고에 더한다. 같은 바코드(없으면 같은 이름)는 기존 상품에, 같은 유통기한은 기존 묶음에 더한다.
     * dates는 [{ expiry, qty, unknown }]. 유통기한마다 하나씩이고, 같은 날짜는 합친다. unknown이면 수량을 모르고 날짜만 안다.
     *   수량이 0이어도 유통기한은 남긴다.
     * incoming이 true면 입고(오늘 입고 목록에 남음), false면 원래 있던 재고 등록(목록에 남지 않음)
     * category는 직접 고른 품목. 비어 있으면 저장된 품목을 그대로 두고, 그것도 없으면 이름으로 짐작한다.
     * shown은 이번에 더하는 것(모두 더한 수) 중 바로 진열한 수(나머지는 보관). 진열이 그만큼 늘고, 평소 진열 수도 그보다 적으면 늘린다.
     *   더하는 수가 0이면 진열할 것이 없으므로 평소 진열 수만 그 수로 정한다.
     * 더하는 수가 0이고 unknown인 것이 있으면 상품만 등록한다(재고 미파악). 이미 재고가 있는 상품이면 재고도 표시도 그대로 둔다.
     */
    async add({ barcode, name, category, dates, min, incoming, shown = 0 }) {
      const merged = new Map();
      for (const d of dates) {
        const m = merged.get(d.expiry) || { expiry: d.expiry, qty: 0, unknown: false };
        merged.set(d.expiry, { ...m, qty: int(m.qty + int(d.qty)), unknown: m.unknown || Boolean(d.unknown) });
      }
      const rows = [...merged.values()].sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999'));
      const qty = int(rows.reduce((s, d) => s + d.qty, 0));
      const data = readAll(), { products } = data;
      let p = findMatch(products, barcode, name);
      if (!p) {
        p = { id: newId(), barcode, name, min: int(min), batches: [] };
        products.push(p);
      }
      if (barcode) p.barcode = barcode;
      p.name = name;
      p.min = int(min);
      p.category = category || Category.of(p);
      p.batches = p.batches.filter(b => b.qty > 0 || b.note);
      for (const d of rows) putDate(p, d);
      delete p.unchecked;
      if (!total(p)) {
        if (rows.some(d => d.unknown)) p.unchecked = true;
        markDates(p, p.unchecked ? 'unknown' : 'zero'); // 0과 00은 상품 전체에 대한 말이다
      }
      if (int(shown)) {
        settle(p);
        if (qty) {
          p.shown += Math.min(int(shown), qty);
          p.usual = Math.max(p.usual, p.shown);
        } else p.usual = int(shown);
      }
      const at = Date.now(); // 한 번에 입고한 것은 시각이 같다
      if (incoming) for (const d of rows) data.incoming.push({ id: newId(), productId: p.id, name, qty: d.qty, expiry: d.expiry, at });
      write(data);
      return withCategory(p);
    },

    /** 판매 종료 예정(부족 알림 제외)을 켜거나 끈다 */
    async setEnding(id, on) {
      return change(id, p => {
        if (on) p.ending = true;
        else delete p.ending;
      });
    },

    async updateProduct(id, { name, min, category }) {
      return change(id, p => {
        p.name = name;
        p.min = int(min);
        if (category) p.category = category;
      });
    },

    /** 총 수량을 맞춘다. 줄일 때는 유통기한이 빠른 것부터, 늘릴 때는 남아 있는 가장 빠른 묶음에. */
    async setTotal(id, qty) {
      return change(id, p => {
        const diff = int(qty) - total(p);
        if (diff > 0) putIn(p, diff);
        else takeOut(p, -diff);
        delete p.unchecked; // 0으로 맞췄으면 정말 0개다
        if (!total(p)) markDates(p, 'zero');
      });
    },

    /** 진열 수를 정한다. 보관과 진열 사이에서 옮기는 것이라 총 재고는 그대로다. 총 재고보다 많으면 false */
    async setShown(id, qty, remember) {
      const data = readAll(), p = data.products.find(x => x.id === id);
      if (!p || !Number.isInteger(qty) || qty < 0 || qty > total(p)) return false;
      p.shown = qty;
      if (remember) p.usual = qty;
      write(data);
      return true;
    },

    /** 평소 진열 수까지 보관에서 꺼내 채운다. 옮긴 수를 돌려준다. */
    async fill(id) {
      let moved = 0;
      await change(id, p => {
        moved = canFill(p);
        p.shown += moved;
      });
      return moved;
    },

    /**
     * 전체 진열을 하면 어떻게 되는지 센다. 종 수: move(옮김), partial(그중 보관이 모자라 다 못 채움), empty(보관이 없음),
     * full(이미 참), unset(평소 진열 수를 안 정함), recount(옮기면 입력하던 실사를 다시 확인해야 함). qty는 옮길 개수.
     */
    async fillPlan() {
      const plan = { qty: 0, move: 0, partial: 0, empty: 0, full: 0, unset: 0, recount: 0 }, draft = readDraft().items;
      for (const p of read()) {
        const n = canFill(p);
        if (!p.usual) plan.unset++;
        else if (p.shown >= p.usual) plan.full++;
        else if (!n) plan.empty++;
        else {
          plan.qty += n;
          plan.move++;
          if (p.shown + n < p.usual) plan.partial++;
          if (draft[p.id]) plan.recount++;
        }
      }
      return plan;
    },

    /** 모든 상품을 평소 진열 수까지 채운다. 보관이 모자라면 있는 만큼만. 이동이라 판매 기록은 남지 않는다. */
    async fillAll() {
      const data = readAll(), moves = [];
      let qty = 0;
      for (const p of data.products) {
        const n = canFill(p);
        if (!n) continue;
        moves.push({ productId: p.id, from: p.shown, to: p.shown + n, total: total(p) });
        p.shown += n;
        qty += n;
      }
      if (moves.length) write({ ...data, lastFill: { at: Date.now(), moves } });
      return { move: moves.length, qty };
    },

    /** 오늘 한 마지막 전체 진열 중 되돌릴 수 있는 것. 없으면 null */
    async lastFill() {
      const data = readAll(), moves = fillUndoable(data);
      return moves.length ? { at: data.lastFill.at, move: moves.length, qty: moves.reduce((s, m) => s + m.to - m.from, 0) } : null;
    },

    /** 전체 진열을 되돌린다. kept는 그 뒤에 수량이 바뀌어 그대로 둔 종 수 */
    async undoFill() {
      const data = readAll(), moves = fillUndoable(data);
      if (!moves.length) return { move: 0, kept: 0 };
      for (const m of moves) data.products.find(p => p.id === m.productId).shown = m.from;
      const kept = data.lastFill.moves.length - moves.length;
      delete data.lastFill;
      write(data);
      return { move: moves.length, kept };
    },

    /** 진열에서 1개 팔림. 총 재고와 진열이 1씩 줄고, 유통기한이 가장 빠른 묶음에서 빠진다. */
    async sell(id) {
      const data = readAll(), p = data.products.find(x => x.id === id);
      if (!p || p.shown < 1) return false;
      const at = Date.now(), [move] = takeOut(p, 1);
      p.shown -= 1;
      // 실사한 뒤의 판매는 실사 전 기록에 섞지 않는다
      let e = data.log.find(x => x.type === 'sale' && x.productId === id && isToday(x) && !(p.countedAt >= x.at));
      if (!e) data.log.push(e = { id: newId(), type: 'sale', productId: id, moves: [] });
      e.at = at;
      e.name = p.name;
      const last = e.moves[e.moves.length - 1];
      if (last && last.batchId === move.batchId) last.qty -= 1;
      else e.moves.push(move);
      write(data);
      return true;
    },

    /** 진열 −1을 한 번 되돌린다. 마지막에 빠진 묶음으로 돌아간다. */
    async unsell(entryId) {
      const data = readAll(), e = data.log.find(x => x.id === entryId && x.type === 'sale');
      if (!e || !canUndo(e, data)) return false;
      const p = data.products.find(x => x.id === e.productId), last = e.moves[e.moves.length - 1];
      reverse(p, [{ ...last, qty: -1 }]);
      p.shown += 1;
      last.qty += 1;
      if (!last.qty) e.moves.pop();
      if (!e.moves.length) data.log = data.log.filter(x => x !== e);
      write(data);
      return true;
    },

    /** 오늘 진열 −1로 판 수. { 상품id: { qty, undoId } } undoId는 지금 되돌릴 수 있는 기록 */
    async todaySales() {
      const data = readAll(), map = {};
      for (const e of data.log) {
        if (e.type !== 'sale' || !isToday(e)) continue;
        const t = map[e.productId] || (map[e.productId] = { qty: 0, undoId: '' });
        t.qty -= e.moves.reduce((s, m) => s + m.qty, 0);
        if (canUndo(e, data)) t.undoId = e.id;
      }
      return map;
    },

    async setBatchQty(id, batchId, qty) {
      return change(id, p => {
        const b = p.batches.find(x => x.id === batchId);
        if (!b) return;
        b.qty = int(qty);
        if (b.note) b.note = 'zero';
        if (!unknownDates(p).length) delete p.unchecked; // 수량을 모르는 날짜가 더 있으면 아직 미파악
      });
    },

    /** 등록된 상품에 유통기한을 더 적는다. unknown이면 수량은 모르고 날짜만. 재고가 없던 상품이면 재고 미파악이 된다. */
    async addDate(id, { expiry, qty, unknown }) {
      return change(id, p => {
        putDate(p, { expiry, qty: int(qty), unknown });
        if (unknown && !total(p)) p.unchecked = true;
        else if (!unknownDates(p).length) delete p.unchecked;
      });
    },

    /** 묶음의 유통기한을 고친다. 같은 날짜의 묶음이 이미 있으면 합친다. 총 재고와 진열은 그대로다. */
    async setBatchExpiry(id, batchId, expiry) {
      const data = readAll(), p = data.products.find(x => x.id === id);
      const b = p && p.batches.find(x => x.id === batchId);
      if (!b || b.expiry === expiry) return;
      const before = b.expiry, to = p.batches.find(x => x !== b && x.expiry === expiry) || b;
      if (to !== b) {
        to.qty = int(to.qty + b.qty);
        if (!to.qty && (b.note || to.note)) to.note = [b.note, to.note].includes('unknown') ? 'unknown' : 'zero';
        p.batches = p.batches.filter(x => x !== b);
      }
      to.expiry = expiry;
      sortBatches(p);
      // 오늘 입고 목록과, 나중에 취소할 때 쓰는 기록도 고친 날짜를 따른다
      for (const e of data.incoming) if (e.productId === id && e.expiry === before) e.expiry = expiry;
      for (const e of data.log) {
        for (const x of e.type === 'count' ? [...e.items, ...e.same] : [e]) {
          for (const m of x.moves || []) if (m.batchId === batchId) Object.assign(m, { batchId: to.id, expiry });
          if (x.notes && x.notes[batchId]) x.notes[to.id] = x.notes[batchId];
        }
      }
      write(data);
    },

    async removeBatch(id, batchId) {
      return change(id, p => { p.batches = p.batches.filter(b => b.id !== batchId); });
    },

    async removeProduct(id) {
      const data = readAll();
      write({ ...data, products: data.products.filter(p => p.id !== id) });
    },

    /**
     * 저장 전 실사 입력. items의 value는 센 총 개수(진열이나 보관을 아직 안 셌으면 null),
     * changed는 입력한 뒤에 재고 기록이 바뀌었다는 뜻 (다시 세어야 한다)
     */
    async countDraft() {
      const { startedAt, items } = readDraft();
      const found = read().filter(p => items[p.id]).map(p => {
        const c = items[p.id];
        return [p.id, { ...c, value: counted(c) ? c.shown + c.back : null, changed: stale(c, p) }];
      });
      return { startedAt, items: Object.fromEntries(found) };
    },

    /** shown, back은 센 진열·보관 수(안 셌으면 null, 둘 다 null이면 입력을 지운다), system과 systemShown은 셀 때 화면에 보인 기록 */
    async setCount(id, { shown, back, system, systemShown }) {
      const d = readDraft(), value = v => (v === null ? null : int(v));
      if (shown === null && back === null) delete d.items[id];
      else {
        if (!Object.keys(d.items).length) d.startedAt = Date.now();
        d.items[id] = { shown: value(shown), back: value(back), system, systemShown };
      }
      writeDraft(d);
    },

    async clearCount() { localStorage.removeItem(DRAFT_KEY); },

    /**
     * 실사 입력을 재고에 반영한다. 줄어든 만큼은 판매 추정, 늘어난 만큼은 바로잡기로 남긴다.
     * 센 뒤에 기록이 바뀐 상품(skipped)과 진열·보관 중 하나만 센 상품(unfinished)은 반영하지 않고 입력에 남겨 둔다.
     * 진열 −1로 판 것은 이미 기록에서 빠져 있으므로 여기서 다시 세지 않는다.
     */
    async saveCount() {
      const data = readAll(), d = readDraft(), at = Date.now();
      const entry = { id: newId(), type: 'count', at, items: [], same: [] };
      const left = {};
      let sold = 0, skipped = 0, unfinished = 0;
      for (const p of data.products) {
        const c = d.items[p.id];
        if (!c) continue;
        const system = total(p), prevAt = p.countedAt || 0, notes = Object.fromEntries(p.batches.filter(b => b.note).map(b => [b.id, b.note]));
        const was = { ...(p.unchecked && { unchecked: true }), ...(Object.keys(notes).length && { notes }) };
        if (stale(c, p) || !counted(c)) {
          left[p.id] = c;
          if (stale(c, p)) skipped++;
          else unfinished++;
          continue;
        }
        const value = c.shown + c.back, shownFrom = p.shown;
        if (value === system && c.shown === shownFrom) entry.same.push({ productId: p.id, prevAt, ...was });
        else {
          const moves = value < system ? takeOut(p, system - value) : value > system ? putIn(p, value - system) : [];
          p.shown = c.shown;
          entry.items.push({ productId: p.id, name: p.name, system, counted: value, shownFrom, shownTo: c.shown, prevAt, moves, ...was });
          sold += Math.max(0, system - value);
        }
        p.countedAt = at;
        delete p.unchecked;
        if (!total(p)) markDates(p, 'zero');
      }
      const saved = entry.items.length + entry.same.length;
      if (saved) {
        data.log.push(entry);
        write(data); // 실패하면 여기서 멈추고 입력은 그대로 남는다
        writeDraft({ ...d, items: left });
      }
      return { saved, sold, skipped, unfinished };
    },

    /** 묶음에서 qty개를 폐기한다. 판매로 세지 않는다. 수량이 맞지 않으면 false */
    async discard(id, batchId, qty) {
      const data = readAll();
      const p = data.products.find(x => x.id === id);
      const b = p && p.batches.find(x => x.id === batchId);
      if (!b || !Number.isInteger(qty) || qty < 1 || qty > b.qty) return false;
      const shownFrom = p.shown;
      b.qty -= qty;
      settle(p);
      data.log.push({ id: newId(), type: 'discard', at: Date.now(), productId: id, name: p.name, shownFrom, shownTo: p.shown, moves: [{ batchId, expiry: b.expiry, qty: -qty }] });
      write(data);
      return true;
    },

    /** 판매·실사·폐기 기록, 최근 것부터. 이름은 지금 이름으로, 삭제한 상품은 그때 이름과 deleted로 */
    async history() {
      const data = readAll();
      const named = e => {
        const p = data.products.find(x => x.id === e.productId);
        return { ...e, name: p ? p.name : e.name, deleted: !p, now: p ? total(p) : 0 };
      };
      return data.log.map(e => ({ ...(e.type === 'count' ? { ...e, items: e.items.map(named) } : named(e)), canUndo: canUndo(e, data) }))
        .reverse().sort((a, b) => b.at - a.at); // 판매 기록은 누를 때마다 시각이 바뀐다
    },

    /** 마지막 실사나 폐기 하나를 취소한다 (판매는 unsell). 빠지거나 더해진 만큼만 되돌리고, 그 뒤의 입고·수정은 그대로 둔다. */
    async undo(entryId) {
      const data = readAll();
      const e = data.log.find(x => x.id === entryId);
      if (!e || e.type === 'sale' || !canUndo(e, data)) return false;
      for (const x of e.type === 'count' ? [...e.items, ...e.same] : [e]) {
        const p = data.products.find(y => y.id === x.productId);
        if (!p) continue;
        if (x.moves) reverse(p, x.moves);
        if (x.shownFrom !== undefined) p.shown = Math.max(0, p.shown + x.shownFrom - x.shownTo);
        if (e.type === 'count' && p.countedAt === e.at) p.countedAt = x.prevAt;
        for (const b of p.batches) if (!b.qty && x.notes && x.notes[b.id]) b.note = x.notes[b.id];
        if (x.unchecked) p.unchecked = true; // 재고가 남아 있으면 settle이 지운다
      }
      e.undone = Date.now();
      write(data);
      return true;
    },

    /** 다른 탭에서 바뀌었을 때 알려 준다 */
    onExternalChange(fn) {
      window.addEventListener('storage', e => { if (e.key === KEY || e.key === DRAFT_KEY) fn(); });
    },
  };
})();
