/* OCR 글자에서 유통기한과 과자 이름 후보를 골라내는 순수 함수 모음 */
(function (root) {
  'use strict';

  const pad = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

  function toISO(date) {
    return iso(date.getFullYear(), date.getMonth() + 1, date.getDate());
  }

  function validDate(y, m, d, today) {
    if (y < 100) y += 2000;
    const now = Number(today.slice(0, 4));
    if (y < now - 3 || y > now + 6 || m < 1 || m > 12 || d < 1) return null;
    if (d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
    return iso(y, m, d);
  }

  // 숫자 사이에 끼어 잘못 읽힌 글자를 바로잡는다 (O→0, l→1)
  function fixDigits(text) {
    return text
      .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/(^|[\d.,/\-\s])([OoQDlI|])(?=\d)/gm, (_, a, c) => a + (/[lI|]/.test(c) ? '1' : '0'))
      .replace(/(\d)([OoQlI|])(?=[\d.,/])/g, (_, a, c) => a + (/[lI|]/.test(c) ? '1' : '0'));
  }

  const SEP = '[ \\t]*[.,·ㆍ/\\-][ \\t]*';
  const PATTERNS = [
    // 2027년 4월 19일
    [new RegExp('(20\\d{2}|\\d{2})[ \\t]*년[ \\t]*(\\d{1,2})[ \\t]*월[ \\t]*(\\d{1,2})[ \\t]*일?(?!\\d)', 'g'), 'ymd'],
    // 2027.04.19, 27.04.19, 27/04/19
    [new RegExp(`(20\\d{2}|\\d{2})${SEP}(\\d{1,2})${SEP}(\\d{1,2})(?!\\d)`, 'g'), 'ymd'],
    // 19.04.2027 (일부 수입 과자)
    [new RegExp(`(\\d{1,2})${SEP}(\\d{1,2})${SEP}(20\\d{2})(?!\\d)`, 'g'), 'dmy'],
    // 20270419
    [/(20\d{2})(\d{2})(\d{2})(?!\d)/g, 'ymd'],
    // 구분점을 못 읽은 경우: 뒤에 '까지'가 있을 때만 인정
    [/(20\d{2}|\d{2})[^\d\n]{0,2}(\d{2})[^\d\n]{0,2}(\d{2})(?=[^\d\n]{0,3}[까가][ \t]*[지치저])/g, 'ymd'],
  ];

  /**
   * 유통기한을 고른다.
   * 확실하지 않으면 틀린 날짜를 주느니 null을 준다.
   * 순서: '까지'가 붙은 날짜 → '소비기한/유통기한' 뒤의 날짜 → 가장 늦은 날짜(추정)
   * @returns {{date:string, source:'until'|'label'|'latest'}|null}
   */
  function findExpiry(rawText, today) {
    const text = fixDigits(rawText || '');
    const found = [];
    for (const [re, order] of PATTERNS) {
      let m;
      // "16:02 / 27.04.19"처럼 앞 숫자와 엉켜도 놓치지 않게 한 글자씩 옮겨 가며 찾는다
      for (re.lastIndex = 0; (m = re.exec(text)); re.lastIndex = m.index + 1) {
        if (m.index && /\d/.test(text[m.index - 1])) continue;
        const n = [m[1], m[2], m[3]].map(Number);
        const date = order === 'ymd' ? validDate(n[0], n[1], n[2], today) : validDate(n[2], n[1], n[0], today);
        if (!date) continue;
        const after = text.slice(m.index + m[0].length, m.index + m[0].length + 8);
        const line = text.slice(text.lastIndexOf('\n', m.index - 1) + 1, m.index);
        // 한 줄에 날짜가 둘이면 바로 앞 날짜 다음부터만 본다
        const before = line.split(/\d{1,2}[.,/\-]\d{1,2}/).pop();
        found.push({
          date,
          until: /^[^\d\n]{0,4}[까가][ \t]*[지치저]/.test(after),
          label: /(소비|유통)[ \t]*기[ \t]*한|EXP/i.test(before),
          made: /제조[ \t]*(일|년|:|$)|MFG|PROD/i.test(before) || /^[^\d\n]{0,3}제조/.test(after),
        });
      }
    }
    const latest = list => list.map(f => f.date).sort().pop();
    const until = found.filter(f => f.until);
    if (until.length) return { date: latest(until), source: 'until' };
    const label = found.filter(f => f.label);
    if (label.length) return { date: latest(label), source: 'label' };
    // '까지' 앞 날짜가 깨져 읽혔으면(예: "7.04.19 까지") 남은 날짜는 제조일일 테니 쓰지 않는다
    if (/\d[^\d\n]{0,4}[까가][ \t]*[지치저]/.test(text)) return null;
    // 이미 지난 날짜만 있으면 제조일일 가능성이 높다
    const rest = found.filter(f => !f.made && f.date >= today);
    if (rest.length) return { date: latest(rest), source: 'latest' };
    return null;
  }

  // 과자 이름 끝에 자주 오는 말. 특정 상품명이 아니라 일반적인 과자 종류만 둔다.
  const SNACK = '(?:칩|칩스|깡|콘|스낵|쿠키|파이|비스킷|비스켓|크래커|샌드|웨하스|웨이퍼|스틱|젤리|캔디|초코|초콜릿|링|와플|약과|강정|전병)';
  const SNACK_WORD = new RegExp(`([가-힣A-Za-z0-9]{1,12}?${SNACK})(?:을|를|은|는|이|가|의|과|와|로|으로|도)?(?![가-힣A-Za-z0-9])`, 'g');
  const GENERIC = /^(감자|옥수수|팝|스위트|프리|시리얼|아이스|바닐라|밀크|다크|화이트)?(칩|칩스|콘|스낵|쿠키|초코|초콜릿|젤리|캔디|파이|크래커|비스킷)$/;
  const LABEL = /제[ \t]*품[ \t]*명|상[ \t]*품[ \t]*명/;
  const NOISE = /내용[량향]|식품[ \t]*유형|원재료|영양|나트륨|탄수화물|소비기한|유통기한|보관|고객|반품|함유|kcal|HACCP|기준치|제조원|판매원|유탕|처리제/i;

  function cleanName(s) {
    return s
      .replace(/[|ㅣ\[\]{}<>_"'`“”‘’*~^=\\—:;!?]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[^가-힣A-Za-z0-9]+|[^가-힣A-Za-z0-9)%]+$/g, '')
      .slice(0, 40)
      .trim();
  }

  const looksLikeName = s => (s.match(/[가-힣]/g) || []).length >= 2 || /[A-Za-z]{3,}/.test(s);

  // 표의 '제품명' 칸 값
  function labelName(line) {
    const m = line.match(LABEL);
    if (!m) return null;
    const rest = line.slice(m.index + m[0].length).split(/내[ \t]*용|식품|[|ㅣ]/).find(p => looksLikeName(cleanName(p)));
    return rest ? cleanName(rest) : null;
  }

  function snackWords(text) {
    return snackHits(text).map(h => h.word);
  }

  // cut: 바로 앞에 기호가 붙어 있으면 앞 글자를 잘못 읽은 토막일 수 있다 (예: "276/버터칩")
  function snackHits(text) {
    return [...text.matchAll(SNACK_WORD)]
      .map(m => ({ word: m[1], cut: m.index > 0 && /[^\s가-힣A-Za-z0-9(\[|ㅣ]/.test(text[m.index - 1]) }))
      .filter(({ word: w }) => w => w.length >= 3 && !GENERIC.test(w));
  }

  /** 사진 전체를 읽은 글자에서 이름 후보를 확실한 순서대로 */
  function nameCandidates(text) {
    const score = new Map();
    const add = (w, s) => score.set(w, (score.get(w) || 0) + s);
    for (const line of (text || '').split('\n')) {
      const label = labelName(line);
      if (label) add(label, 5);
      for (const w of snackWords(line)) add(w, 1);
    }
    return [...score].sort((a, b) => b[1] - a[1]).map(([w]) => w).slice(0, 4);
  }

  function similarity(a, b) {
    if (a === b) return 1;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return 1 - prev[b.length] / Math.max(a.length, b.length, 1);
  }

  /**
   * 상자로 고른 부분을 여러 방법으로 읽은 결과를 서로 비교해 후보를 정한다.
   * reads: [{lines:[{text,height,confidence}]}], hints: 사진 전체에서 얻은 후보
   */
  function voteNames(reads, hints) {
    const sets = reads.map(r => {
      const tallest = Math.max(1, ...r.lines.map(l => l.height));
      const out = [];
      for (const l of r.lines) {
        const w = (l.height / tallest) * (0.3 + l.confidence / 100);
        const label = labelName(l.text);
        const words = snackHits(l.text);
        if (label) out.push({ text: label, w: w * 1.5 });
        for (const s of words) out.push({ text: s.word, w: s.cut ? w * 0.7 : w * 1.5 });
        const whole = cleanName(l.text);
        if (!label && looksLikeName(whole) && !NOISE.test(whole)) out.push({ text: whole, w: words.length || whole.includes('/') ? w * 0.5 : w });
      }
      return out;
    }).filter(s => s.length);
    const voters = hints.length ? [...sets, hints.map(text => ({ text, w: 1 }))] : sets;
    const score = new Map();
    for (const set of sets) {
      for (const c of set) {
        const agree = voters.reduce((sum, v) => sum + Math.max(...v.map(o => similarity(c.text, o.text) ** 2)), 0);
        score.set(c.text, Math.max(score.get(c.text) || 0, agree * c.w));
      }
    }
    // 상자에서 읽은 것과 비슷한 전체 사진 후보도 함께 견준다
    for (const h of hints) {
      const agree = sets.reduce((sum, v) => sum + Math.max(...v.map(o => similarity(h, o.text) ** 2 * o.w)), 0);
      if (sets.length && agree / sets.length > 0.3) score.set(h, Math.max(score.get(h) || 0, agree + 1));
    }
    // "버터칩"보다 그것을 품은 온전한 이름 "○○버터칩"을 앞세운다
    const base = [...score];
    for (const [long] of base) {
      if (/[\s/\d]/.test(long)) continue;
      const tail = base.filter(([t]) => t !== long && long.endsWith(t)).map(([, s]) => s);
      if (tail.length) score.set(long, score.get(long) + Math.max(...tail) * 0.5);
    }
    return [...score].sort((a, b) => b[1] - a[1]).map(([w]) => w).slice(0, 4);
  }

  /** 상품 바코드(EAN-13, EAN-8, UPC-A) 검사 숫자 확인 */
  function validBarcode(code) {
    if (!/^(\d{8}|\d{12}|\d{13})$/.test(code)) return false;
    const d = [...code].map(Number);
    const check = d.pop();
    const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 ? 1 : 3), 0);
    return (10 - (sum % 10)) % 10 === check;
  }

  // 같은 상품이 12자리/13자리로 따로 저장되지 않게 맞춘다
  const normalizeBarcode = code => {
    const c = String(code || '').replace(/\D/g, '');
    return c.length === 12 ? '0' + c : c;
  };

  function daysUntil(date, today) {
    return Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
  }

  const api = { toISO, findExpiry, nameCandidates, voteNames, validBarcode, normalizeBarcode, daysUntil, similarity };
  if (typeof module !== 'undefined') module.exports = api;
  else root.Parse = api;
})(typeof window !== 'undefined' ? window : globalThis);
