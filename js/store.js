/*
 * 저장소. 앱의 다른 부분은 localStorage를 직접 쓰지 않고 여기 함수만 부른다.
 * 나중에 여러 명이 함께 쓰려면 이 파일의 read/write와 함수들을 서버용으로 바꾸면 된다.
 * (그래서 지금도 모두 async 함수로 되어 있다.)
 *
 * 상품: { id, barcode, name, min, category, batches: [{ id, expiry: 'YYYY-MM-DD' | '', qty }] }
 *   category가 없는 예전 상품은 읽을 때 이름으로 짐작한다 (category.js)
 * 입고 기록: incoming [{ id, productId, name, qty, expiry, at(밀리초) }] — 오늘 것만 남긴다.
 */
(function () {
  'use strict';
  const KEY = 'snack-stock-v1';

  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const int = v => Math.max(0, Math.min(99999, Math.floor(Number(v)) || 0));
  const sameName = (a, b) => a.replace(/\s/g, '').toLowerCase() === b.replace(/\s/g, '').toLowerCase();
  const total = p => p.batches.reduce((s, b) => s + b.qty, 0);
  // 유통기한 빠른 순, 날짜 없는 묶음은 맨 뒤
  const sortBatches = p => p.batches.sort((a, b) => (a.expiry || '9999').localeCompare(b.expiry || '9999'));

  const dayOf = ms => new Date(ms).toDateString(); // 휴대폰 시간 기준 날짜
  const isToday = e => dayOf(e.at) === dayOf(Date.now());

  function readAll() {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { products: [], incoming: [] };
    try {
      const data = JSON.parse(raw);
      // incoming이 없는 예전 데이터도 그대로 쓴다
      if (Array.isArray(data.products)) return { products: data.products, incoming: Array.isArray(data.incoming) ? data.incoming : [] };
    } catch (e) { /* 아래에서 처리 */ }
    // 망가진 데이터를 덮어써서 잃지 않도록 따로 남겨 둔다
    localStorage.setItem(KEY + '-broken', raw);
    return { products: [], incoming: [] };
  }

  const read = () => readAll().products;
  const withCategory = p => p && { ...p, category: Category.of(p) };

  // 같은 바코드, 없으면 같은 이름의 상품
  const findMatch = (products, barcode, name) => (barcode
    ? products.find(x => x.barcode === barcode) || products.find(x => !x.barcode && sameName(x.name, name))
    : products.find(x => sameName(x.name, name)));

  function write(products, incoming = readAll().incoming) {
    localStorage.setItem(KEY, JSON.stringify({ products, incoming: incoming.filter(isToday) }));
  }

  async function change(id, fn) {
    const products = read();
    const p = products.find(x => x.id === id);
    if (!p) return;
    fn(p);
    write(products);
  }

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
      const { products, incoming: log } = readAll();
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
      if (incoming) log.push({ id: newId(), productId: p.id, name, qty: int(qty), expiry, at: Date.now() });
      write(products, log);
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
        let diff = int(qty) - total(p);
        if (diff > 0) {
          let b = p.batches.find(x => x.qty > 0) || p.batches[p.batches.length - 1];
          if (!b) p.batches.push(b = { id: newId(), expiry: '', qty: 0 });
          b.qty += diff;
        }
        for (const b of p.batches) {
          if (diff >= 0) break;
          const take = Math.min(b.qty, -diff);
          b.qty -= take;
          diff += take;
        }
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
      write(read().filter(p => p.id !== id));
    },

    /** 다른 탭에서 바뀌었을 때 알려 준다 */
    onExternalChange(fn) {
      window.addEventListener('storage', e => { if (e.key === KEY) fn(); });
    },
  };
})();
