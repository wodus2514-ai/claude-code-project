/* 사진 → 바코드 / 유통기한 / 이름. 모든 처리는 휴대폰 안에서 하고 사진을 어디에도 보내지 않는다. */
(function () {
  'use strict';
  const CDN = 'https://cdn.jsdelivr.net/npm/';
  const TESSERACT = CDN + 'tesseract.js@7.0.0/dist/';
  const TESSERACT_CORE = CDN + 'tesseract.js-core@7.0.0';
  const ZXING = CDN + 'zxing-wasm@3.1.9/dist/';

  const MAX_SIDE = 2600;   // 메모리와 바코드 인식 사이의 절충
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
  async function loadPhoto(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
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
    const c = makeCanvas(photo.width * cos + photo.height * sin, photo.width * sin + photo.height * cos);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#888';
    g.fillRect(0, 0, c.width, c.height);
    g.imageSmoothingQuality = 'high';
    g.translate(c.width / 2, c.height / 2);
    g.rotate(r);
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
    await loadScript(ZXING + 'iife/reader/index.js');
    window.ZXingWASM.prepareZXingModule({
      overrides: { locateFile: (path, prefix) => path.endsWith('.wasm') ? ZXING + 'reader/' + path : prefix + path },
    });
    const scan = async canvas => {
      const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      const found = await window.ZXingWASM.readBarcodes(data, { formats: ['EAN13', 'EAN8', 'UPCA'], tryHarder: true });
      return pickBarcode(found.filter(b => b.isValid).map(b => {
        const p = b.position;
        return { code: b.text, size: Math.hypot(p.topRight.x - p.topLeft.x, p.topRight.y - p.topLeft.y), angle: angleOf(p.topLeft, p.topRight) };
      }));
    };
    const whole = { x: 0, y: 0, w: photo.width, h: photo.height };
    const hit = await scan(photo);
    return hit.code ? hit : scan(prepare(photo, whole, 1.5, true, 0));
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
  function ocr(canvas, lang, psm, deskew) {
    const job = queue.then(async () => {
      const worker = await getWorker();
      if (workerLang !== lang) {
        await worker.reinitialize(lang.split('+'), 1);
        workerLang = lang;
      }
      await worker.setParameters({ tessedit_pageseg_mode: String(psm) });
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

  /** 사진 전체에서 날짜와 이름 후보. 기울어진 사진은 바로 세워 photo로 돌려준다. */
  async function readWhole(original, today, wantName, progress, isCancelled) {
    let photo = original, expiry = null, names = [], text = '';
    for (const pass of PASSES) {
      if (isCancelled() || (expiry && (names.length || !wantName || pass.dateOnly))) break;
      onProgress = progress;
      const scale = Math.min(1.5, pass.side / Math.max(original.width, original.height));
      const image = prepare(original, { x: 0, y: 0, w: original.width, h: original.height }, scale, false, 0);
      const read = await ocr(image, 'kor+eng', pass.psm, true);
      text += read.text + '\n';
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
    return { expiry, names, text, photo };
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

  window.Reader = { loadPhoto, rotate, readBarcode, readWhole, readDateBox, readNameBox };
})();
