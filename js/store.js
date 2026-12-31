/*
 * 저장소. 앱의 다른 부분은 localStorage를 직접 쓰지 않고 여기 함수만 부른다.
 * 나중에 여러 명이 함께 쓰려면 이 파일의 read/write와 함수들을 서버용으로 바꾸면 된다.
 * (그래서 지금도 모두 async 함수로 되어 있다.)
 *
 * 상품: { id, barcode, name, min, category, countedAt, batches: [{ id, expiry: 'YYYY-MM-DD' | '', qty }] }
 *   category가 없는 예전 상품은 읽을 때 이름으로 짐작한다 (category.js)
 *   countedAt은 마지막 재고 실사 시각(밀리초). 실사한 적이 없으면 없다.
 * 입고 기록: incoming [{ id, productId, name, qty, expiry, at(밀리초) }] — 오늘 것만 남긴다.
 * 실사·폐기 기록: log, 오래된 것부터. LOG_DAYS가 지나면 지운다. 취소한 기록은 undone(밀리초)이 붙고 계산에서 빠진다.
 *   실사 { id, type: 'count', at, items: [{ productId, name, system, counted, prevAt, moves }], same: [{ productId, prevAt }] }
 *     system은 실사 전 기록, counted는 센 개수, prevAt은 그 상품의 지난 실사 시각. 개수가 맞은 상품은 same에만 둔다.
 *     moves [{ batchId, expiry, qty }]는 묶음마다 더하거나(+) 뺀(-) 수량. 취소할 때 거꾸로 적용한다.
 *   폐기 { id, type: 'discard', at, productId, name, moves }
 * 저장 전 실사 입력은 다른 키(DRAFT_KEY)에 둔다: { startedAt, items: { 상품id: { value, system } } }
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

  const dayOf = ms => new Date(ms).toDateString(); // 휴대폰 시간 기준 날짜
  const isToday = e => dayOf(e.at) === dayOf(Date.now());

  const list = v => (Array.isArray(v) ? v : []);

  function readAll() {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { products: [], incoming: [], log: [] };
    try {
      const data = JSON.parse(raw);
      // incoming이나 log가 없는 예전 데이터도 그대로 쓴다
      if (Array.isArray(data.products)) return { ...data, incoming: list(data.incoming), log: list(data.log) };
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

  /** n개를 남아 있는 가장 빠른 묶음에 더한다 */
  function putIn(p, n) {
    let b = p.batches.find(x => x.qty > 0) || p.batches[p.batches.length - 1];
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
      if (d && d.items && typeof d.items === 'object') return d;
    } catch (e) { /* 망가진 입력은 버린다 */ }
    return { startedAt: 0, items: {} };
  }
  function writeDraft(d) {
    if (Object.keys(d.items).length) localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    else localStorage.removeItem(DRAFT_KEY);
  }

  const lastCount = log => log.filter(e => e.type === 'count' && !e.undone).pop();
  // 폐기한 뒤에 실사를 했다면 센 개수가 우선이므로, 폐기만 따로 취소할 수 없다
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

    /** 오늘(0시부터) 입고한 기록, 최근 것부터 */
    async todayIncoming() {
      const { products, incoming } = readAll();
      return incoming.filter(isToday).sort((a, b) => b.at - a.at)
        .map(e => ({ ...e, name: (products.find(p => p.id === e.productId) || e).name }));
    },

    /**
     * 재고에 더한다. 같은 바코드(없으면 같은 이름)는 기존 상품에, 같은 유통기한은 기존 묶음에 더한다.
     * incoming이 true면 입고(오늘 입고 목록에 남음), false면 원래 있던 재고 등록(목록에 남지 않음)
     * category는 직접 고른 품목. 비어 있으면 저장된 품목을 그대로 두고, 그것도 없으면 이름으로 짐작한다.
     */
    async add({ barcode, name, category, expiry, qty, min, incoming }) {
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
      p.batches = p.batches.filter(b => b.qty > 0);
      const same = p.batches.find(b => b.expiry === expiry);
      if (same) same.qty = int(same.qty + int(qty));
      else p.batches.push({ id: newId(), expiry, qty: int(qty) });
      sortBatches(p);
      if (incoming) data.incoming.push({ id: newId(), productId: p.id, name, qty: int(qty), expiry, at: Date.now() });
      write(data);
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
      });
    },

    async setBatchQty(id, batchId, qty) {
      return change(id, p => {
        const b = p.batches.find(x => x.id === batchId);
        if (b) b.qty = int(qty);
      });
    },

    async removeBatch(id, batchId) {
      return change(id, p => { p.batches = p.batches.filter(b => b.id !== batchId); });
    },

    async removeProduct(id) {
      const data = readAll();
      write({ ...data, products: data.products.filter(p => p.id !== id) });
    },

    /** 저장 전 실사 입력. items의 changed는 입력한 뒤에 재고 기록이 바뀌었다는 뜻 (다시 세어야 한다) */
    async countDraft() {
      const { startedAt, items } = readDraft();
      const found = read().filter(p => items[p.id]).map(p => [p.id, { ...items[p.id], changed: items[p.id].system !== total(p) }]);
      return { startedAt, items: Object.fromEntries(found) };
    },

    /** value는 센 개수(null이면 입력을 지운다), system은 셀 때 화면에 보인 재고 기록 */
    async setCount(id, value, system) {
      const d = readDraft();
      if (value === null) delete d.items[id];
      else {
        if (!Object.keys(d.items).length) d.startedAt = Date.now();
        d.items[id] = { value: int(value), system };
      }
      writeDraft(d);
    },

    async clearCount() { localStorage.removeItem(DRAFT_KEY); },

    /**
     * 실사 입력을 재고에 반영한다. 줄어든 만큼은 판매 추정, 늘어난 만큼은 바로잡기로 남긴다.
     * 센 뒤에 기록이 바뀐 상품은 반영하지 않고 입력에 남겨 둔다(skipped).
     */
    async saveCount() {
      const data = readAll(), d = readDraft(), at = Date.now();
      const entry = { id: newId(), type: 'count', at, items: [], same: [] };
      const left = {};
      let sold = 0;
      for (const p of data.products) {
        const c = d.items[p.id];
        if (!c) continue;
        const system = total(p), prevAt = p.countedAt || 0;
        if (c.system !== system) { left[p.id] = c; continue; }
        if (c.value === system) entry.same.push({ productId: p.id, prevAt });
        else {
          const moves = c.value < system ? takeOut(p, system - c.value) : putIn(p, c.value - system);
          entry.items.push({ productId: p.id, name: p.name, system, counted: c.value, prevAt, moves });
          sold += Math.max(0, system - c.value);
        }
        p.countedAt = at;
      }
      const saved = entry.items.length + entry.same.length;
      if (saved) {
        data.log.push(entry);
        write(data); // 실패하면 여기서 멈추고 입력은 그대로 남는다
        writeDraft({ ...d, items: left });
      }
      return { saved, sold, skipped: Object.keys(left).length };
    },

    /** 묶음에서 qty개를 폐기한다. 판매로 세지 않는다. 수량이 맞지 않으면 false */
    async discard(id, batchId, qty) {
      const data = readAll();
      const p = data.products.find(x => x.id === id);
      const b = p && p.batches.find(x => x.id === batchId);
      if (!b || !Number.isInteger(qty) || qty < 1 || qty > b.qty) return false;
      b.qty -= qty;
      data.log.push({ id: newId(), type: 'discard', at: Date.now(), productId: id, name: p.name, moves: [{ batchId, expiry: b.expiry, qty: -qty }] });
      write(data);
      return true;
    },

    /** 실사·폐기 기록, 최근 것부터. 이름은 지금 이름으로, 삭제한 상품은 그때 이름과 deleted로 */
    async history() {
      const data = readAll();
      const named = e => {
        const p = data.products.find(x => x.id === e.productId);
        return { ...e, name: p ? p.name : e.name, deleted: !p, now: p ? total(p) : 0 };
      };
      return data.log.map(e => ({ ...(e.type === 'count' ? { ...e, items: e.items.map(named) } : named(e)), canUndo: canUndo(e, data) })).reverse();
    },

    /** 마지막 실사나 폐기 하나를 취소한다. 빠지거나 더해진 만큼만 되돌리고, 그 뒤의 입고·수정은 그대로 둔다. */
    async undo(entryId) {
      const data = readAll();
      const e = data.log.find(x => x.id === entryId);
      if (!e || !canUndo(e, data)) return false;
      for (const x of e.type === 'count' ? [...e.items, ...e.same] : [e]) {
        const p = data.products.find(y => y.id === x.productId);
        if (!p) continue;
        if (x.moves) reverse(p, x.moves);
        if (e.type === 'count' && p.countedAt === e.at) p.countedAt = x.prevAt;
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
