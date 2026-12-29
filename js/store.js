/*
 * 저장소. 앱의 다른 부분은 localStorage를 직접 쓰지 않고 여기 함수만 부른다.
 * 나중에 여러 명이 함께 쓰려면 이 파일의 read/write와 함수들을 서버용으로 바꾸면 된다.
 * (그래서 지금도 모두 async 함수로 되어 있다.)
 *
 * 상품: { id, barcode, name, min, batches: [{ id, expiry: 'YYYY-MM-DD' | '', qty }] }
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

  function read() {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    try {
      const data = JSON.parse(raw);
      if (Array.isArray(data.products)) return data.products;
    } catch (e) { /* 아래에서 처리 */ }
    // 망가진 데이터를 덮어써서 잃지 않도록 따로 남겨 둔다
    localStorage.setItem(KEY + '-broken', raw);
    return [];
  }

  function write(products) {
    localStorage.setItem(KEY, JSON.stringify({ products }));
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
      return read().sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    },

    async findByBarcode(barcode) {
      return (barcode && read().find(p => p.barcode === barcode)) || null;
    },

    /** 입고. 같은 바코드(없으면 같은 이름)는 기존 상품에, 같은 유통기한은 기존 묶음에 더한다. */
    async receive({ barcode, name, expiry, qty, min }) {
      const products = read();
      let p = barcode
        ? products.find(x => x.barcode === barcode) || products.find(x => !x.barcode && sameName(x.name, name))
        : products.find(x => sameName(x.name, name));
      if (!p) {
        p = { id: newId(), barcode, name, min: int(min), batches: [] };
        products.push(p);
      }
      if (barcode) p.barcode = barcode;
      p.name = name;
      p.min = int(min);
      p.batches = p.batches.filter(b => b.qty > 0);
      const same = p.batches.find(b => b.expiry === expiry);
      if (same) same.qty = int(same.qty + int(qty));
      else p.batches.push({ id: newId(), expiry, qty: int(qty) });
      sortBatches(p);
      write(products);
    },

    async updateProduct(id, { name, min }) {
      return change(id, p => { p.name = name; p.min = int(min); });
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
