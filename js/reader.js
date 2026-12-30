/* 사진 → 바코드 / 유통기한 / 이름. 모든 처리는 휴대폰 안에서 하고 사진을 어디에도 보내지 않는다. */
(function () {
  'use strict';
  const CDN = 'https://cdn.jsdelivr.net/npm/';
  const TESSERACT = CDN + 'tesseract.js@7.0.0/dist/';
  const TESSERACT_CORE = CDN + 'tesseract.js-core@7.0.0';
  const ZXING = CDN + 'zxing-wasm@3.1.9/dist/';

  // 아이폰 Safari는 캔버스 하나가 약 1677만 화소를 넘으면 빈 그림이 된다. 1200만 화소 사진은 줄이지 않고 쓴다.
  const MAX_AREA = 12.6e6;
  const CLOSE_SIDE = 2400; // 가까이 찍은 사진은 글자가 커서 이 정도면 충분하다
  const OCR_SIDE = 2016;   // 전체 사진 글자 인식 크기
  const START_TIMEOUT = 90000;

  const scripts = {};
  function loadScript(src) {
    if (!scripts[src]) {
      scripts[src] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = () => { delete scripts[src]; s.remove(); reject(new Error('불러오기 실패: ' + src)); };
        document.head.append(s);
      });
    }
    return scripts[src];
  }

  /* ---------- 사진 준비 ---------- */

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  // <img>를 거치면 브라우저가 EXIF 회전을 적용해 준다
  // (아이폰 HEIC는 Safari가 직접 열거나 JPG로 바꿔서 넘겨준다)
  async function loadPhoto(file, closeUp) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('사진 열기 실패')); });
      const w = img.naturalWidth, h = img.naturalHeight;
      const scale = Math.min(1, Math.sqrt(MAX_AREA / (w * h)), closeUp ? CLOSE_SIDE / Math.max(w, h) : 1);
      const c = makeCanvas(img.naturalWidth * scale, img.naturalHeight * scale);
      const g = c.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, c.width, c.height);
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // 일부를 잘라 확대하고 흑백으로. stretch면 명암도 넓힌다.
  function prepare(photo, box, scale, stretch, margin) {
    const w = Math.round(box.w * scale), h = Math.round(box.h * scale);
    const c = makeCanvas(w + margin * 2, h + margin * 2);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(photo, box.x, box.y, box.w, box.h, margin, margin, w, h);
    const image = g.getImageData(margin, margin, w, h);
    const a = image.data;
    const hist = new Array(256).fill(0);
    for (let i = 0; i < a.length; i += 4) {
      const v = (a[i] * 0.299 + a[i + 1] * 0.587 + a[i + 2] * 0.114) | 0;
      a[i] = a[i + 1] = a[i + 2] = v;
      hist[v]++;
    }
    if (stretch) {
      const n = a.length / 4;
      let lo = 0, hi = 255;
      for (let sum = hist[0]; sum < n * 0.02 && lo < 254; sum += hist[++lo]);
      for (let sum = hist[255]; sum < n * 0.3 && hi > lo + 1; sum += hist[--hi]);
      for (let i = 0; i < a.length; i += 4) {
        a[i] = a[i + 1] = a[i + 2] = Math.max(0, Math.min(255, (a[i] - lo) * 255 / (hi - lo)));
      }
    }
    g.putImageData(image, margin, margin);
    return c;
  }

  /** 사진을 degrees만큼 시계 방향으로 돌린 새 사진 */
  function rotate(photo, degrees) {
    const r = degrees * Math.PI / 180;
    const cos = Math.abs(Math.cos(r)), sin = Math.abs(Math.sin(r));
    const w = photo.width * cos + photo.height * sin, h = photo.width * sin + photo.height * cos;
    const fit = Math.min(1, Math.sqrt(MAX_AREA * 1.25 / (w * h)));
    const c = makeCanvas(w * fit, h * fit);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#888';
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.translate(c.width / 2, c.height / 2);
    g.rotate(r);
    g.scale(fit, fit);
    g.drawImage(photo, -photo.width / 2, -photo.height / 2);
    return c;
  }

  /* ---------- 바코드 ---------- */

  const NOTHING = { code: '', angle: 0 };
  const angleOf = (from, to) => Math.atan2(to.y - from.y, to.x - from.x) * 180 / Math.PI;

  // 배경의 다른 상품이 함께 찍힐 수 있으니 가장 크게 찍힌 바코드를 고른다
  function pickBarcode(list) {
    const ok = list
      .map(b => ({ code: Parse.normalizeBarcode(b.code), size: b.size, angle: b.angle }))
      .filter(b => Parse.validBarcode(b.code))
      .sort((a, b) => b.size - a.size);
    return ok[0] || NOTHING;
  }

  async function loadZXing() {
    await loadScript(ZXING + 'iife/reader/index.js');
    window.ZXingWASM.prepareZXingModule({
      overrides: { locateFile: (path, prefix) => path.endsWith('.wasm') ? ZXING + 'reader/' + path : prefix + path },
    });
  }

  async function scan(canvas, options) {
    const data = canvas instanceof ImageData ? canvas : canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const found = await window.ZXingWASM.readBarcodes(data, { formats: ['EAN13', 'EAN8', 'UPCA'], tryHarder: true, ...options });
    return pickBarcode(found.filter(b => b.isValid).map(b => {
      const p = b.position;
      return { code: b.text, size: Math.hypot(p.topRight.x - p.topLeft.x, p.topRight.y - p.topLeft.y), angle: angleOf(p.topLeft, p.topRight) };
    }));
  }

  /** 카메라 화면 한 장에서 바코드. turn번째마다 다른 방법을 써서 빠르게 여러 번 시도한다. */
  async function readFrame(canvas, turn) {
    const whole = { x: 0, y: 0, w: canvas.width, h: canvas.height };
    const way = turn % 4;
    if (way === 1) return (await scan(prepare(canvas, whole, 1, true, 0))).code;
    if (way === 3) return (await scan(rotate(canvas, turn % 8 === 3 ? 25 : -25))).code;
    return (await scan(canvas)).code;
  }

  /** @returns {{code:string, angle:number}} angle은 바코드가 놓인 방향(도) */
  async function readBarcode(photo) {
    if ('BarcodeDetector' in window) {
      try {
        const want = ['ean_13', 'ean_8', 'upc_a'];
        const have = await window.BarcodeDetector.getSupportedFormats();
        const formats = want.filter(f => have.includes(f));
        if (formats.length) {
          const found = await new window.BarcodeDetector({ formats }).detect(photo);
          const hit = pickBarcode(found.map(b => ({
            code: b.rawValue,
            size: b.boundingBox.width + b.boundingBox.height,
            angle: b.cornerPoints && b.cornerPoints.length > 1 ? angleOf(b.cornerPoints[0], b.cornerPoints[1]) : 0,
          })));
          if (hit.code) return hit;
        }
      } catch (e) {
        console.warn('BarcodeDetector 실패, ZXing으로 다시 시도', e);
      }
    }
    await loadZXing();
    const whole = { x: 0, y: 0, w: photo.width, h: photo.height };
    const k = Math.min(1, 2000 / Math.max(photo.width, photo.height));
    const small = () => prepare(photo, whole, k, true, 0);
    // 비스듬한 것은 돌려서, 흐린 것은 또렷하게 해서 다시 찾는다
    const tries = [
      () => scan(photo),
      () => scan(k < 1 ? small() : prepare(photo, whole, 1.5, true, 0)),
      ...[22, -22, 45].map(deg => async () => {
        const hit = await scan(rotate(small(), deg));
        return hit.code ? { ...hit, angle: hit.angle - deg } : hit;
      }),
      ...[[1500, 12], [1500, 5], [2400, 8]].map(([side, r]) => () => {
        const g = Imaging.sharpen(smaller(photo)(side), r, 4);
        const image = new ImageData(g.w, g.h);
        for (let i = 0; i < g.d.length; i++) { image.data.fill(g.d[i], i * 4, i * 4 + 3); image.data[i * 4 + 3] = 255; }
        return scan(image, { binarizer: 'GlobalHistogram' });
      }),
    ];
    for (const attempt of tries) {
      const hit = await attempt();
      if (hit.code) return hit;
    }
    return NOTHING;
  }

  /* ---------- 글자 인식 ---------- */

  let workerPromise = null;
  let workerLang = '';
  let onProgress = () => {};
  let queue = Promise.resolve();

  function getWorker() {
    if (!workerPromise) {
      let fail;
      const failed = new Promise((_, reject) => { fail = reject; });
      const starting = (async () => {
        await loadScript(TESSERACT + 'tesseract.min.js');
        return window.Tesseract.createWorker(['kor', 'eng'], 1, {
          workerPath: TESSERACT + 'worker.min.js',
          corePath: TESSERACT_CORE,
          logger: m => onProgress(m),
          // 준비 중 실패는 createWorker가 끝나지 않고 여기로만 온다
          errorHandler: e => { console.warn('글자 인식 오류', e); fail(e instanceof Error ? e : new Error(String(e))); },
        });
      })();
      // 인터넷이 끊기면 끝나지 않을 수 있어 시간 제한을 둔다
      workerPromise = Promise.race([
        starting,
        failed,
        new Promise((_, reject) => setTimeout(() => reject(new Error('글자 인식 준비 시간 초과')), START_TIMEOUT)),
      ]);
      workerLang = 'kor+eng';
      workerPromise.catch(() => { workerPromise = null; });
    }
    return workerPromise;
  }

  // 작업자는 하나라서 차례대로 쓴다 (설정이 섞이지 않게)
  function ocr(canvas, lang, psm, deskew, only) {
    const job = queue.then(async () => {
      const worker = await getWorker();
      if (workerLang !== lang) {
        await worker.reinitialize(lang.split('+'), 1);
        workerLang = lang;
      }
      await worker.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: only || '' });
      const { data } = await worker.recognize(canvas, { rotateAuto: !!deskew }, { text: true, blocks: true });
      const lines = (data.blocks || []).flatMap(b => b.paragraphs).flatMap(p => p.lines)
        .map(l => ({ text: l.text.trim(), confidence: l.confidence, height: l.bbox.y1 - l.bbox.y0, bbox: l.bbox }));
      return { text: data.text, lines, degrees: (data.rotateRadians || 0) * 180 / Math.PI };
    });
    queue = job.catch(() => {});
    return job;
  }

  // 크기만 조금 달라도 읽히는 글자가 달라져서, 못 찾은 것이 있을 때만 다음 방법으로 다시 읽는다
  const PASSES = [{ side: OCR_SIDE, psm: 3 }, { side: 1800, psm: 3 }, { side: OCR_SIDE, psm: 11, dateOnly: true }];

  /**
   * 사진 전체에서 날짜와 이름 후보. 기울어진 사진은 바로 세워 photo로 돌려준다.
   * known: 이미 아는 이름들. 이름이 필요 없으면(등록된 바코드) null.
   */
  async function readWhole(original, today, known, progress, isCancelled, passes = PASSES) {
    const wantName = !!known, reads = [];
    let photo = original, expiry = null, names = [], text = '';
    for (const pass of passes) {
      if (isCancelled() || (expiry && (names.length || !wantName || pass.dateOnly))) break;
      onProgress = progress;
      const scale = Math.min(1.5, pass.side / Math.max(original.width, original.height));
      const image = prepare(original, { x: 0, y: 0, w: original.width, h: original.height }, scale, false, 0);
      const read = await ocr(image, 'kor+eng', pass.psm, true);
      text += read.text + '\n';
      reads.push({ lines: read.lines });
      // 엔진이 스스로 기울기를 고쳐 읽었다면 다시 읽을 사진도 똑같이 돌린다 (중심은 같고 여백만 늘어난다)
      const upright = read.degrees ? rotate(original, read.degrees) : original;
      const growX = (upright.width - original.width) / 2, growY = (upright.height - original.height) / 2;
      const toBox = b => ({ x: b.x0 / scale + growX, y: b.y0 / scale + growY, w: (b.x1 - b.x0) / scale, h: (b.y1 - b.y0) / scale });

      if (!expiry) {
        expiry = Parse.findExpiry(read.text, today) || await rereadDate(upright, read.lines, toBox, today, progress, isCancelled);
        if (expiry) photo = upright;
      }
      if (wantName && !names.length) {
        names = Parse.nameCandidates(read.text);
        const at = names.length && !isCancelled() && read.lines.find(l => l.text.includes(names[0]));
        if (at) {
          // 이름이 있는 줄을 찾았으면 그 줄만 확대해서 다시 읽는다
          const better = await readNameBox(upright, toBox(at.bbox), names, progress, isCancelled);
          names = [...new Set([...better.filter(n => Parse.similarity(n, names[0]) >= 0.5), ...names])].slice(0, 4);
        }
      }
    }
    if (wantName && !isCancelled()) {
      const picked = { lines: names.slice(0, 3).map((text, i) => ({ text, height: 10 - i })) }; // 여러 번 읽어 고른 것이라 두 표로 친다
      names = Parse.mergeNames(names, Parse.knownNames([...reads, picked, picked], known));
    }
    return { expiry, names, text, photo };
  }

  /**
   * 뒷면 전체 사진 읽기. angle은 바코드가 놓인 방향으로, 글자도 대개 그와 나란하거나 직각이다.
   */
  async function readPackage(photo, angle, today, known, progress, isCancelled) {
    const quarter = Math.round(angle / 90) * 90;
    const lean = angle - quarter;
    let turn = Math.abs(lean) > 6 ? lean : 0;
    if (Math.abs(quarter) === 180) turn += quarter;
    const read = (image, passes) => readWhole(image, today, known, progress, isCancelled, passes);
    // 바코드가 글자와 직각으로 인쇄된 봉지도 있어, 옆으로 누운 바코드면 먼저 그대로 한 번만 읽어 보고 돌려 읽는다
    const side = Math.abs(quarter) === 90;
    let r = await read(turn ? rotate(photo, -turn) : photo, side ? PASSES.slice(0, 1) : PASSES);
    if (side && !r.expiry && !isCancelled()) {
      const again = await read(rotate(photo, -angle));
      if (again.expiry || !r.names.length) r = again;
    }
    // 그래도 날짜가 없으면 가까이 찍은 사진처럼 글자 줄을 하나씩 찾아 읽는다
    if (!r.expiry && !isCancelled()) r.expiry = await readDateShot(r.photo, today, progress, isCancelled, 14);
    return r;
  }

  // 날짜가 일부만 읽힌 줄이 있으면 그 둘레를 확대해서 다시 읽는다
  async function rereadDate(photo, lines, toBox, today, progress, isCancelled) {
    const partial = lines.filter(l => /\d.{0,4}[까가]\s*[지치저]|\d{2}[.,]\d{2}/.test(l.text)).slice(-2);
    for (const l of partial) {
      if (isCancelled()) return null;
      const b = toBox(l.bbox);
      const x = Math.max(0, b.x - b.h * 8), y = Math.max(0, b.y - b.h * 1.5);
      const box = { x, y, w: Math.min(photo.width - x, b.w + b.h * 14), h: Math.min(photo.height - y, b.h * 4) };
      const hit = await readDateBox(photo, box, today, progress, isCancelled);
      if (hit) return hit;
    }
    return null;
  }

  // 손가락으로 그린 상자는 글자를 살짝 자르기 쉬워 조금 넓힌다
  function widen(photo, box) {
    const m = Math.max(photo.width, photo.height) * 0.002;
    const x = Math.max(0, box.x - m), y = Math.max(0, box.y - m);
    return { x, y, w: Math.min(photo.width, box.x + box.w + m) - x, h: Math.min(photo.height, box.y + box.h + m) - y };
  }
  /** 손가락으로 고른 부분을 가까이 찍은 사진처럼 쓰도록 잘라 낸다. 글자가 가장자리에 닿지 않게 둘레를 남긴다. */
  function cut(photo, box) {
    const m = Math.min(box.w, box.h) * 0.12 + Math.max(photo.width, photo.height) * 0.002;
    const x = Math.max(0, box.x - m), y = Math.max(0, box.y - m);
    const w = Math.min(photo.width, box.x + box.w + m) - x, h = Math.min(photo.height, box.y + box.h + m) - y;
    const c = makeCanvas(w, h);
    c.getContext('2d', { willReadFrequently: true }).drawImage(photo, x, y, w, h, 0, 0, c.width, c.height);
    return c;
  }
  const limitScale = (box, s) => Math.min(s, 2400 / Math.max(box.w, box.h));

  /** 상자 안 날짜만. 두 번 이상 같은 날짜가 나오면 끝낸다. */
  async function readDateBox(photo, box, today, progress, isCancelled) {
    onProgress = progress;
    const area = widen(photo, box);
    const unit = OCR_SIDE / Math.max(photo.width, photo.height);
    const votes = {};
    for (const [psm, zoom, stretch] of [[6, 2, false], [6, 3, true], [11, 2, true], [7, 2, false], [11, 3, false]]) {
      if (isCancelled()) return null;
      const { text } = await ocr(prepare(photo, area, limitScale(area, zoom * unit), stretch, 20), 'kor+eng', psm);
      const hit = Parse.findExpiry(text, today);
      if (!hit) continue;
      const v = votes[hit.date] = votes[hit.date] || { ...hit, count: 0 };
      if (hit.source === 'until') v.source = 'until';
      if (++v.count === 2) break;
    }
    return Object.values(votes).sort((a, b) => b.count - a.count || (b.source === 'until') - (a.source === 'until'))[0] || null;
  }

  /** 상자 안 이름만. 한글 전용으로 여러 번 읽고 서로 비교한다. */
  async function readNameBox(photo, box, hints, progress, isCancelled) {
    onProgress = progress;
    const area = widen(photo, box);
    const reads = [];
    for (const [psm, height, stretch, lang] of [
      [6, 80, false, 'kor'], [7, 80, true, 'kor'], [11, 120, false, 'kor'], [6, 200, true, 'kor'], [6, 120, false, 'kor+eng'],
    ]) {
      if (isCancelled()) return [];
      const scale = limitScale(area, Math.max(height / area.h, height / 80));
      reads.push(await ocr(prepare(photo, area, scale, stretch, 20), lang, psm));
    }
    return Parse.voteNames(reads, hints);
  }

  /* ---------- 가까이 찍은 사진: 글자 줄을 찾아 한 줄씩 읽기 ---------- */

  function grayOf(source, box, w, h) {
    const c = makeCanvas(w, h);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(source, box.x, box.y, box.w, box.h, 0, 0, c.width, c.height);
    const a = g.getImageData(0, 0, c.width, c.height).data;
    const d = new Uint8Array(c.width * c.height);
    for (let i = 0, j = 0; j < d.length; i += 4, j++) d[j] = a[i] * 0.299 + a[i + 1] * 0.587 + a[i + 2] * 0.114;
    const out = { w: c.width, h: c.height, d };
    c.width = c.height = 0; // 아이폰은 캔버스 메모리를 늦게 돌려줘서 바로 비운다
    return out;
  }

  const smaller = photo => size => {
    const k = Math.min(1, size / Math.max(photo.width, photo.height));
    return grayOf(photo, { x: 0, y: 0, w: photo.width, h: photo.height }, photo.width * k, photo.height * k);
  };

  // 줄 하나를 글자 높이 letter 픽셀로 맞춰 흰 바탕 검은 글씨로 만든다
  function strip(photo, line, letter, soft, slant) {
    const w = line.w * photo.width, full = line.h * photo.height;
    const h = Math.max(full * 0.45, full - w * Math.abs(line.tilt)), pad = h * 0.3;
    const k = Math.min(letter / h, 3000 / (w + pad * 3));
    const source = makeCanvas((w + pad * 3) * k, (h + pad * 2) * k);
    const s = source.getContext('2d', { willReadFrequently: true });
    s.imageSmoothingQuality = 'high';
    s.fillStyle = '#888';
    s.fillRect(0, 0, source.width, source.height);
    s.translate(source.width / 2, source.height / 2);
    s.rotate(-Math.atan(line.tilt));
    if (slant) s.transform(1, 0, slant, 1, 0, 0); // 오른쪽으로 누운 글씨를 세운다
    s.scale(k, k);
    // 필요한 둘레만 그려야 큰 사진에서도 빠르다
    const cx = line.x * photo.width + w / 2, cy = line.y * photo.height + full / 2, half = w / 2 + pad * 2, tall = full / 2 + pad * 2;
    const x0 = Math.max(0, cx - half), y0 = Math.max(0, cy - tall), x1 = Math.min(photo.width, cx + half), y1 = Math.min(photo.height, cy + tall);
    s.drawImage(photo, x0, y0, x1 - x0, y1 - y0, x0 - cx, y0 - cy, x1 - x0, y1 - y0);
    const g = Imaging.clean(grayOf(source, { x: 0, y: 0, w: source.width, h: source.height }, source.width, source.height), line.dark, h * k, soft);
    source.width = source.height = 0;
    const m = 12;
    const c = makeCanvas(g.w + m * 2, g.h + m * 2);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    const image = ctx.createImageData(g.w, g.h);
    for (let i = 0, j = 0; j < g.d.length; i += 4, j++) {
      image.data[i] = image.data[i + 1] = image.data[i + 2] = g.d[j];
      image.data[i + 3] = 255;
    }
    ctx.putImageData(image, m, m);
    return c;
  }

  // 글줄이 가로가 되게 사진을 세우고 줄을 찾는다
  function findText(photo, limit) {
    const angle = Imaging.textAngle(smaller(photo)(600));
    const upright = Math.abs(angle) >= 1 ? rotate(photo, -angle) : photo;
    return { upright, lines: Imaging.findLines(smaller(upright), [1000, 500, 250], limit) };
  }

  const turnLine = l => ({ ...l, x: 1 - l.x - l.w, y: 1 - l.y - l.h });

  // 거꾸로 찍었을 수 있으니 먼저 그대로, 안 되면 180도, 그래도 안 되면 90도씩 돌려 본다
  async function eachDirection(photo, limit, isCancelled, attempt) {
    const first = findText(photo, limit);
    let { upright, lines } = first;
    for (const turn of [0, 180, 90, 270]) {
      if (isCancelled()) return;
      if (turn === 180) { upright = rotate(first.upright, 180); lines = first.lines.map(turnLine).reverse(); }
      if (turn === 90 || turn === 270) {
        upright = rotate(first.upright, turn);
        lines = Imaging.findLines(smaller(upright), [1000, 500, 250], limit);
      }
      if (await attempt(upright, lines)) return;
    }
  }

  // 여러 방법으로 읽어 두 번 이상 같은 날짜가 나와야 믿는다. soft는 도트 인쇄를 이어 준다.
  const DATE_PASSES = [
    { lang: 'kor+eng', letter: 44, soft: 0.07 }, { lang: 'kor+eng', letter: 44, soft: 0 }, { lang: 'kor', letter: 44, soft: 0 },
    { lang: 'eng', letter: 44, soft: 0.05, digits: true }, { lang: 'eng', letter: 34, soft: 0.09, digits: true },
  ];

  /** 날짜만 가까이 찍은 사진에서 유통기한 */
  async function readDateShot(photo, today, progress, isCancelled, limit = 9) {
    onProgress = progress;
    const votes = {};
    await eachDirection(photo, limit, isCancelled, async (upright, lines) => {
      let list = lines, clear = false;
      for (const pass of DATE_PASSES) {
        const reads = [];
        for (const l of list) {
          if (isCancelled()) return true;
          const r = await ocr(strip(upright, l, pass.letter, pass.soft), pass.lang, 7, false, pass.digits ? '0123456789./-: ' : '');
          reads.push({ line: l, text: r.lines.map(x => x.text).join(' '), sure: r.lines.length ? r.lines[0].confidence : 0 });
        }
        const good = reads.filter(r => r.sure >= 25);
        if (good.some(r => r.sure >= 70 && r.text.replace(/[^가-힣0-9]/g, '').length >= 5)) clear = true;
        const hit = Parse.findExpiry(good.map(r => r.text).join('\n'), today);
        if (hit) {
          const v = votes[hit.date] = votes[hit.date] || { ...hit, count: 0 };
          v.count += hit.fixed ? 0.5 : 1;
          if (hit.source !== 'latest') v.source = hit.source;
          if (v.count >= 2) return true;
        }
        // 숫자가 보인 줄만 다시 읽는다
        const numeric = reads.filter(r => (r.text.match(/\d/g) || []).length >= 4 && r.sure >= 25).map(r => r.line);
        if (numeric.length) list = numeric;
      }
      return Object.keys(votes).length > 0 || clear;
    });
    if (isCancelled()) return null;
    const rank = v => v.count + (v.source === 'latest' ? 0 : 0.6);
    const best = Object.values(votes).sort((a, b) => rank(b) - rank(a));
    if (!best.length) return null;
    return { date: best[0].date, source: best[0].source, unsure: best[0].count < 2 || (best[1] && rank(best[1]) >= rank(best[0]) - 0.5) };
  }

  const NAME_PASSES = [
    { letter: 44, soft: 0 }, { letter: 64, soft: 0.03 }, { letter: 44, soft: 0.05, slant: 0.18 }, { letter: 36, soft: 0, slant: 0.1 },
  ];

  /** 과자 이름을 가까이 찍은 사진에서 이름 후보. known: 이미 아는 이름들 */
  async function readNameShot(photo, known, progress, isCancelled) {
    onProgress = progress;
    let names = [];
    await eachDirection(photo, 7, isCancelled, async (upright, lines) => {
      const reads = [];
      let clear = false, matches = [], labelled = [];
      for (const pass of NAME_PASSES) {
        const out = [];
        for (const l of lines) {
          if (isCancelled()) return true;
          const r = await ocr(strip(upright, l, pass.letter, pass.soft, pass.slant), 'kor', 7);
          for (const x of r.lines) out.push({ text: x.text, height: l.h * upright.height, confidence: x.confidence });
        }
        if (out.some(x => x.confidence >= 70 && (x.text.match(/[가-힣]/g) || []).length >= 3)) clear = true;
        reads.push({ lines: out });
        matches = Parse.knownNames(reads, known);
        if (matches[0] && matches[0].s > 0.76) clear = true;
        if (reads.length >= 2 && (!clear || matches[0] && matches[0].s > 0.93)) break;
      }
      // 줄이 많으면 뒷면 표를 찍은 것. '제품명' 칸은 줄보다 전체를 한꺼번에 읽는 편이 낫다.
      const readable = Math.max(...reads.map(x => x.lines.filter(l => l.confidence >= 40 && /[가-힣]{2}/.test(l.text)).length));
      if (readable >= 4 && !(matches[0] && matches[0].s > 0.85)) {
        const mid = lines.map(l => l.h * upright.height).sort((a, b) => a - b)[lines.length >> 1];
        const k = Math.min(40 / mid, 2200 / Math.max(upright.width, upright.height));
        const whole = await ocr(prepare(upright, { x: 0, y: 0, w: upright.width, h: upright.height }, k, true, 10), 'kor', 6);
        labelled = Parse.nameCandidates(whole.text);
        reads.push({ lines: whole.lines });
        matches = Parse.knownNames(reads, known);
        if (labelled.length || whole.lines.some(l => l.confidence >= 70 && /[가-힣]{3}/.test(l.text))) clear = true;
      }
      if (!clear && !(matches[0] && matches[0].s > 0.7)) return false;
      // 과자 이름은 대개 가장 큰 글씨다
      const sure = reads.map(r => ({ lines: r.lines.filter(l => l.confidence >= 15).map(l => ({ ...l, height: l.height ** 1.6 })) }));
      names = Parse.mergeNames([...new Set([...labelled, ...Parse.voteNames(sure, [])])], matches);
      return names.length > 0;
    });
    return names;
  }

  window.Reader = { loadZXing, readFrame, cut, readDateShot, readNameShot, loadPhoto, readBarcode, readPackage, readDateBox, readNameBox };
})();
