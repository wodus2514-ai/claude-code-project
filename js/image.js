/*
 * 사진에서 글자 줄을 찾아 반듯하게 잘라 내는 계산 모음 (글자 인식 앞 단계).
 * 회색조 그림은 { w, h, d: Uint8Array } 로 다룬다. 화면이나 네트워크는 건드리지 않는다.
 */
(function (root) {
  'use strict';

  // 누적합으로 창 크기와 상관없이 빠르게 구하는 둘레 평균
  function boxMean(g, r) {
    const { w, h, d } = g, W = w + 1;
    const sum = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) {
        row += d[y * w + x];
        sum[(y + 1) * W + x + 1] = sum[y * W + x + 1] + row;
      }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        out[y * w + x] = (sum[y1 * W + x1] - sum[y0 * W + x1] - sum[y1 * W + x0] + sum[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
      }
    }
    return out;
  }

  // 네모 평균 두 번 ≒ 가우시안 흐림. 도트로 찍힌 글자를 이어 준다.
  function blur(g, r) {
    if (r < 1) return g;
    let cur = g;
    for (let i = 0; i < 2; i++) cur = { w: g.w, h: g.h, d: Uint8Array.from(boxMean(cur, r)) };
    return cur;
  }

  function percentile(d, q) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i++) hist[d[i]]++;
    let left = d.length * q, v = 0;
    while (v < 255 && (left -= hist[v]) > 0) v++;
    return v;
  }

  /** 둘레보다 어둡거나(sign=1) 밝은(sign=-1) 점의 덩어리들 */
  function components(g, mean, sign, cut) {
    const { w, h, d } = g;
    const on = new Uint8Array(w * h);
    for (let i = 0; i < on.length; i++) on[i] = (mean[i] - d[i]) * sign > cut ? 1 : 0;
    const out = [], stack = [];
    for (let start = 0; start < on.length; start++) {
      if (on[start] !== 1) continue;
      let x0 = w, x1 = 0, y0 = h, y1 = 0, n = 0, sx = 0, sy = 0;
      stack.push(start);
      on[start] = 2;
      while (stack.length) {
        const i = stack.pop(), x = i % w, y = (i - x) / w;
        n++; sx += x; sy += y;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
          for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
            const j = yy * w + xx;
            if (on[j] === 1) { on[j] = 2; stack.push(j); }
          }
        }
      }
      out.push({ x0, x1: x1 + 1, y0, y1: y1 + 1, n, cx: sx / n, cy: sy / n });
    }
    return out;
  }

  // 글자 조각이 될 만한 크기만 (포장 가장자리, 긴 줄, 먼지 제외)
  function letterLike(c, g) {
    const w = c.x1 - c.x0, h = c.y1 - c.y0, side = Math.max(g.w, g.h);
    return c.n >= 4 && Math.max(w, h) >= side * 0.006 && w < g.w * 0.5 && h < g.h * 0.75
      && Math.max(w, h) < 14 * Math.min(w, h) + 6
      && c.x0 > 0 && c.y0 > 0 && c.x1 < g.w && c.y1 < g.h;
  }

  // 어두운 곳에서 찍은 사진의 자글자글한 잡음보다는 확실히 진해야 글자로 본다
  function noiseCut(g) {
    const m = boxMean(g, 1);
    const grain = percentile(Uint8Array.from(g.d, (v, i) => Math.min(255, Math.abs(v - m[i]) * 8)), 0.5) / 8;
    return Math.max(5, grain * 5, (percentile(g.d, 0.98) - percentile(g.d, 0.02)) * 0.1);
  }

  /** 글줄이 기운 각도(-90~90). 줄 방향으로 눌러 봤을 때 줄과 빈칸이 가장 또렷한 각도를 고른다. */
  function textAngle(g) {
    const mean = boxMean(g, Math.round(Math.max(g.w, g.h) / 25));
    const cut = noiseCut(g);
    const points = [];
    for (const sign of [1, -1]) for (const c of components(g, mean, sign, cut)) if (letterLike(c, g)) points.push(c);
    if (points.length < 3) return 0;
    const side = Math.ceil(Math.hypot(g.w, g.h));
    const score = deg => {
      const s = Math.sin(deg * Math.PI / 180), k = Math.cos(deg * Math.PI / 180);
      const bins = new Float32Array(2 * side + 2);
      // 덩어리의 네 귀퉁이 안쪽을 대표점으로 쓴다
      for (const c of points) {
        const weight = Math.min(c.n, 400);
        const w4 = (c.x1 - c.x0) / 4, h4 = (c.y1 - c.y0) / 4;
        for (const [dx, dy] of [[0, 0], [-w4, -h4], [w4, -h4], [-w4, h4], [w4, h4]]) {
          bins[Math.round(-(c.cx + dx) * s + (c.cy + dy) * k) + side] += weight;
        }
      }
      let sum = 0;
      for (let i = 2; i < bins.length; i++) sum += (bins[i] + bins[i - 1] + bins[i - 2]) ** 2;
      return sum;
    };
    let best = 0, top = score(0) * 1.03; // 비슷하면 돌리지 않는다
    for (let a = -88; a <= 90; a += 2) { const v = score(a) / (Math.abs(a) > 45 ? 1.25 : 1); if (v > top) { top = v; best = a; } }
    if (Math.abs(best) > 45) top *= 1.25;
    const near = best;
    for (let a = near - 1.5; a <= near + 1.5; a += 0.5) { const v = score(a); if (v > top) { top = v; best = a; } }
    return best;
  }

  const heightOf = l => l.y1 - l.y0;

  function absorb(to, l) {
    to.x0 = Math.min(to.x0, l.x0); to.x1 = Math.max(to.x1, l.x1);
    to.y0 = Math.min(to.y0, l.y0); to.y1 = Math.max(to.y1, l.y1);
    to.parts.push(...l.parts);
  }

  const sideBySide = (l, m, gapLimit) => {
    const over = Math.min(l.y1, m.y1) - Math.max(l.y0, m.y0);
    const gap = Math.max(l.x0, m.x0) - Math.min(l.x1, m.x1);
    return over > Math.min(heightOf(l), heightOf(m)) * 0.5 && gap < gapLimit * Math.max(heightOf(l), heightOf(m));
  };

  function group(comps) {
    let lines = comps.map(c => ({ x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, parts: [c] })).sort((a, b) => a.x0 - b.x0);
    // 높이가 비슷한 것끼리 먼저 잇는다
    for (let count = 0; count !== lines.length;) {
      count = lines.length;
      const next = [];
      for (const l of lines) {
        const to = next.find(m => Math.min(heightOf(l), heightOf(m)) > Math.max(heightOf(l), heightOf(m)) * 0.45 && sideBySide(l, m, 1.1));
        if (to) absorb(to, l); else next.push(l);
      }
      lines = next;
    }
    // 마침표나 자음 같은 작은 조각은 이미 이어진 줄에만 붙인다 (포장 가장자리가 글자를 삼키지 않게)
    lines.sort((a, b) => b.parts.length - a.parts.length || heightOf(b) - heightOf(a));
    const out = [];
    for (const l of lines) {
      const to = out.find(m => m.parts.length > 1 && heightOf(l) < heightOf(m) && sideBySide(l, m, 0.35));
      if (to) absorb(to, l); else out.push(l);
    }
    return out;
  }

  // 굵고 큰 한글은 받침이 아랫줄처럼 떨어져 잡힌다. 거의 붙어 있는 위아래 줄은 합친 것도 후보로 넣는다.
  function withFinals(lines) {
    const many = lines.filter(l => l.parts.length > 1);
    const out = [];
    for (const a of many) for (const b of many) {
      if (a.y0 >= b.y0) continue;
      const over = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), gap = b.y0 - a.y1, low = Math.min(heightOf(a), heightOf(b));
      if (over < 0.7 * Math.max(a.x1 - a.x0, b.x1 - b.x0) || gap > low * 0.2 || gap < -low * 0.6 || heightOf(b) > heightOf(a) * 1.1) continue;
      const both = { ...a, parts: [...a.parts] };
      absorb(both, b);
      out.push(both);
    }
    return [...lines, ...out.slice(0, 20)];
  }

  // 사진 전체를 돌린 뒤에도 남은 한 줄의 기울기 (큰 조각들의 가운데를 잇는 직선)
  function tiltOf(l) {
    const tall = l.parts.filter(c => c.y1 - c.y0 > heightOf(l) * 0.35);
    if (tall.length < 3 || l.x1 - l.x0 < heightOf(l) * 2) return 0;
    const mid = c => (c.y0 + c.y1) / 2, mx = tall.reduce((s, c) => s + c.cx, 0) / tall.length, my = tall.reduce((s, c) => s + mid(c), 0) / tall.length;
    let a = 0, b = 0;
    for (const c of tall) { a += (c.cx - mx) * (mid(c) - my); b += (c.cx - mx) ** 2; }
    const slope = b ? a / b : 0;
    return Math.abs(slope) < 0.02 || Math.abs(slope) > 0.35 ? 0 : slope;
  }

  /**
   * 글자 줄 찾기. 크기를 바꿔 가며 찾아서 도트 글자(점이 떨어진 글자)와 큰 제목을 모두 잡는다.
   * @param at 회색조 그림을 주는 함수: at(긴 변 크기) → {w,h,d}
   * @returns [{x,y,w,h,dark,tilt}] 0~1 비율 좌표, dark: 어두운 글자인지, tilt: 줄의 기울기
   */
  function findLines(at, sizes, limit) {
    const found = [];
    for (const size of sizes) {
      const g = at(size);
      const cut = noiseCut(g);
      // 넓은 창은 큰 제목을, 좁은 창은 빛 반사 위의 작은 글자를 찾는다
      for (const [mean, sign, k] of [18, 45].flatMap(k => { const m = boxMean(g, Math.round(size / k)); return [[m, 1, k], [m, -1, k]]; })) {
        const comps = components(g, mean, sign, cut).filter(c => letterLike(c, g));
        if (comps.length > 1500) continue;
        for (const l of withFinals(group(comps))) {
          const w = l.x1 - l.x0, h = l.y1 - l.y0;
          if (h < 9 || w < h * 1.1 || l.parts.length < 2) continue;
          const ink = l.parts.reduce((s, c) => s + c.n, 0) / (w * h);
          if (ink < 0.06 || ink > 0.75) continue;
          // 진짜 글줄은 줄 높이만 한 글자가 가로로 이어진다. 잡음이나 무늬는 자잘한 조각만 모여 있다.
          const wide = l.parts.reduce((s, c) => s + (c.y1 - c.y0 > h * 0.4 ? c.x1 - c.x0 : 0), 0) / w;
          if (wide < 0.25) continue;
          let diff = 0;
          for (const c of l.parts) { const i = Math.round(c.cy) * g.w + Math.round(c.cx); diff += Math.abs(mean[i] - g.d[i]); }
          found.push({
            x: l.x0 / g.w, y: l.y0 / g.h, w: w / g.w, h: h / g.h, dark: sign === 1, tilt: tiltOf(l),
            score: (k === 45 ? 0.7 : 1) * Math.min(w / h, 5) * Math.sqrt(h / size) * (diff / l.parts.length / cut) * Math.min(1, l.parts.length / 5) * Math.min(1, wide * 1.5),
          });
        }
      }
    }
    found.sort((a, b) => b.score - a.score);
    const keep = [];
    for (const l of found) {
      const same = keep.some(k => {
        const ox = Math.min(l.x + l.w, k.x + k.w) - Math.max(l.x, k.x), oy = Math.min(l.y + l.h, k.y + k.h) - Math.max(l.y, k.y);
        return Math.max(l.h, k.h) < 1.35 * Math.min(l.h, k.h) && ox > 0 && oy > 0 && ox * oy > 0.5 * Math.min(l.w * l.h, k.w * k.h);
      });
      if (!same) keep.push(l);
      if (keep.length >= limit) break;
    }
    return keep.sort((a, b) => a.y - b.y);
  }

  /**
   * 잘라 낸 한 줄을 흰 바탕 검은 글씨로 고르게 만든다.
   * @param dark 어두운 글자인지, soft 흐림 정도(글자 높이 대비)
   */
  function clean(g, dark, lineHeight, soft) {
    let src = g;
    if (!dark) src = { w: g.w, h: g.h, d: g.d.map(v => 255 - v) };
    src = blur(src, Math.round(lineHeight * soft));
    // 빛 반사나 그늘로 바탕 밝기가 달라진 것을 편다
    const back = boxMean(src, Math.round(lineHeight * 0.9));
    const diff = new Float32Array(src.d.length), hist = new Uint32Array(512);
    for (let i = 0; i < diff.length; i++) { diff[i] = src.d[i] - back[i]; hist[Math.round(diff[i]) + 256]++; }
    const at = q => { let left = diff.length * q, v = 0; while (v < 511 && (left -= hist[v]) > 0) v++; return v - 256; };
    const lo = at(0.03), hi = Math.max(lo + 8, at(0.7));
    return { w: g.w, h: g.h, d: Uint8Array.from(diff, v => Math.max(0, Math.min(255, (v - lo) * 255 / (hi - lo)))) };
  }

  /** 흐린 바코드 줄무늬를 또렷하게 */
  function sharpen(g, r, amount) {
    const m = boxMean(blur(g, 1), r);
    return { w: g.w, h: g.h, d: Uint8Array.from(g.d, (v, i) => Math.max(0, Math.min(255, 128 + (v - m[i]) * amount))) };
  }

  const api = { sharpen, boxMean, blur, textAngle, findLines, clean };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Imaging = api;
})(typeof window !== 'undefined' ? window : globalThis);
