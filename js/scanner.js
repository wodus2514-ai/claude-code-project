/* 카메라로 바코드를 비추면 바로 읽는 화면. 영상은 휴대폰 안에서만 쓰고 저장하지 않는다. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const wrap = $('scan'), video = $('scan-video'), text = $('scan-text'), torch = $('scan-torch');
  const HINT = '바코드를 네모 안에 맞춰 주세요. 한 뼘쯤 떨어져서 천천히 다가가면 잘 읽혀요.';
  const SLOW_HINT = '잘 안 읽히나요? 빛 반사를 피하고 봉지를 펴 주세요. 아래 ‘사진으로 찍기’도 해 보세요.';

  let stop = null; // 열려 있으면 닫는 함수

  function explain(e) {
    if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) return '카메라가 막혀 있어요. 아이폰 설정 → 앱 → Safari → 카메라를 ‘허용’으로 바꾸거나, 아래 ‘사진으로 찍기’를 눌러 주세요.';
    if (e && e.message === 'zxing') return '바코드 인식 기능을 불러오지 못했어요. 인터넷을 확인해 주세요.';
    return '이 브라우저에서는 카메라로 바로 읽을 수 없어요. 아래 ‘사진으로 찍기’를 눌러 주세요.';
  }

  // 화면의 네모 안(조금 넉넉히)에 해당하는 영상 부분을 원래 해상도로 자른다
  function grab(canvas, wide) {
    const vw = video.videoWidth, vh = video.videoHeight;
    const shown = video.getBoundingClientRect(), guide = $('scan-guide').getBoundingClientRect();
    const k = Math.max(shown.width / vw, shown.height / vh); // object-fit: cover
    const w = Math.min(vw, guide.width / k * (wide ? 1.6 : 1.12)), h = Math.min(vh, guide.height / k * (wide ? 2.4 : 1.2));
    const cx = vw / 2 + (guide.left + guide.width / 2 - shown.left - shown.width / 2) / k;
    const cy = vh / 2 + (guide.top + guide.height / 2 - shown.top - shown.height / 2) / k;
    const x = Math.max(0, Math.min(vw - w, cx - w / 2)), y = Math.max(0, Math.min(vh - h, cy - h / 2));
    canvas.width = Math.round(w);
    canvas.height = Math.round(h);
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(video, x, y, w, h, 0, 0, canvas.width, canvas.height);
  }

  /** @returns {Promise<{code?:string, file?:File}|null>} 읽은 바코드, 대신 찍은 사진, 또는 닫으면 null */
  function open() {
    if (stop) stop(null);
    wrap.hidden = false;
    wrap.classList.remove('found');
    torch.hidden = true;
    text.textContent = '카메라 여는 중…';
    return new Promise(resolve => {
      let stream = null, alive = true;
      stop = result => {
        if (!alive) return;
        alive = false;
        stop = null;
        if (stream) stream.getTracks().forEach(t => t.stop());
        video.srcObject = null;
        wrap.hidden = true;
        resolve(result);
      };

      const run = async () => {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('no camera');
        const ready = Reader.loadZXing().then(() => null, () => new Error('zxing'));
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (!alive) { stream.getTracks().forEach(t => t.stop()); return; }
        video.srcObject = stream;
        await video.play();
        const failed = await ready;
        if (failed) throw failed;
        if (!alive) return;

        const track = stream.getVideoTracks()[0];
        const can = track.getCapabilities ? track.getCapabilities() : {};
        // 아이폰은 너무 가까우면 초점이 안 맞는다. 2배로 당겨 두면 떨어져서도 크게 보인다.
        if (can.zoom && can.zoom.max >= 2) track.applyConstraints({ advanced: [{ zoom: 2 }] }).catch(() => {});
        if (can.torch) {
          let on = false;
          torch.hidden = false;
          torch.textContent = '불 켜기';
          torch.onclick = () => {
            track.applyConstraints({ advanced: [{ torch: !on }] }).then(() => { on = !on; torch.textContent = on ? '불 끄기' : '불 켜기'; }).catch(() => { torch.hidden = true; });
          };
        }

        text.textContent = HINT;
        const canvas = document.createElement('canvas'), seen = {}, started = Date.now();
        for (let turn = 0; alive; turn++) {
          if (video.videoWidth && video.readyState >= 2) {
            grab(canvas, turn % 4 === 2);
            const code = await Reader.readFrame(canvas, turn);
            if (!alive) return;
            // 흔들린 화면을 잘못 읽는 일이 없게 같은 번호가 거듭 나와야 받아들인다 (짧은 8자리는 한 번 더)
            if (code && (seen[code] = (seen[code] || 0) + 1) >= (code.length === 8 ? 3 : 2)) {
              wrap.classList.add('found');
              text.textContent = code;
              await new Promise(r => setTimeout(r, 350));
              if (stop) stop({ code });
              return;
            }
          }
          if (Date.now() - started > 10000) text.textContent = SLOW_HINT;
          await new Promise(r => setTimeout(r, 40));
        }
      };
      run().catch(e => {
        console.warn('카메라 스캔 실패', e);
        if (stream) stream.getTracks().forEach(t => t.stop());
        if (alive) text.textContent = explain(e);
      });
    });
  }

  $('scan-close').addEventListener('click', () => stop && stop(null));
  $('scan-photo').addEventListener('change', e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file && stop) stop({ file });
  });
  // 다른 앱에 다녀오면 아이폰이 카메라를 멈춰 둘 수 있다
  document.addEventListener('visibilitychange', () => {
    if (!stop || document.hidden || !video.srcObject) return;
    if (video.srcObject.getVideoTracks()[0].readyState === 'ended') text.textContent = '카메라가 멈췄어요. 닫고 다시 열어 주세요.';
    else video.play().catch(() => {});
  });
  window.addEventListener('pagehide', () => stop && stop(null));

  window.Scanner = { open };
})();
