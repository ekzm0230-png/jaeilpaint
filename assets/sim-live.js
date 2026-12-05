/* 제일페인트 — 손님용 셀프 컬러 시뮬레이터 (sim-live)
 * 사진은 브라우저(휴대폰) 안에서만 처리합니다. 서버 전송 없음.
 * - 자동 선택(flood fill) / 브러시 / 지우개
 * - 원본 명암·질감을 보존하는 합성(국소 명도 비율 곱)
 * - 삼화·노루 경량 컬러 DB(assets/paint-db-lite.json) 검색
 */
(function () {
  'use strict';

  var MAX_DIM = 1400;                 // 편집용 최대 변 길이(px)
  var MAX_UNDO = 12;
  var DB_URL = './assets/paint-db-lite.json';

  function $(s, r) { return (r || document).querySelector(s); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function track(name, params) {
    if (typeof window.gtag !== 'function') return;
    try { window.gtag('event', name, params || {}); } catch (e) { /* 계측 실패는 기능에 영향 없음 */ }
  }

  var cv = $('#cv');
  var stage = $('#stage');
  var emptyEl = $('#empty');
  var busyEl = $('#busy');
  var toastEl = $('#toast');
  var ctx = cv.getContext('2d');

  var S = {
    has: false, W: 0, H: 0,
    base: null, baseData: null,
    paint: null, paintCtx: null, paintData: null,
    luma: null, mean: null,
    mask: null, maskA: null, scratch: null,
    color: { r: 236, g: 231, b: 219, hex: '#ECE7DB' },
    opacity: 0.85,
    mode: 'auto',
    tol: 20,
    brush: 36,
    undo: [],
    hold: false,
    drawing: false,
    last: null,
    strokeBox: null,
    tap: null
  };

  /* ---------------- 토스트 ---------------- */
  var toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, 3200);
  }

  function showBusy(v) { busyEl.hidden = !v; }

  /* ---------------- 이미지 준비 ---------------- */
  function loadSrc(src) {
    showBusy(true);
    setTimeout(function () {
      var img = new Image();
      img.onload = function () {
        try { setupImage(img); } catch (e) { showBusy(false); toast('사진을 준비하지 못했습니다. 다른 사진으로 시도해 주세요.'); return; }
        showBusy(false);
      };
      img.onerror = function () { showBusy(false); toast('사진을 불러오지 못했습니다. 다른 사진으로 시도해 주세요.'); };
      img.src = src;
    }, 30);
  }

  function setupImage(img) {
    var nw = img.naturalWidth || img.width;
    var nh = img.naturalHeight || img.height;
    var sc = Math.min(1, MAX_DIM / Math.max(nw, nh));
    var W = Math.max(1, Math.round(nw * sc));
    var H = Math.max(1, Math.round(nh * sc));

    var base = document.createElement('canvas');
    base.width = W; base.height = H;
    var bctx = base.getContext('2d', { willReadFrequently: true });
    bctx.drawImage(img, 0, 0, W, H);

    var paint = document.createElement('canvas');
    paint.width = W; paint.height = H;
    var pctx = paint.getContext('2d');

    S.W = W; S.H = H;
    S.base = base;
    S.baseData = bctx.getImageData(0, 0, W, H);
    S.paint = paint;
    S.paintCtx = pctx;
    S.paintData = pctx.createImageData(W, H);
    S.mask = new Uint8Array(W * H);
    S.maskA = new Uint8Array(W * H);
    S.scratch = new Uint8Array(W * H);
    S.undo = [];
    S.hold = false;

    cv.width = W; cv.height = H;
    ctx = cv.getContext('2d');

    buildShadeMap();

    S.has = true;
    stage.classList.remove('is-empty');
    stage.classList.add('has-img');
    compareBtn.disabled = false;
    saveBtn.disabled = false;
    changeBtn.disabled = false;
    undoBtn.disabled = true;
    clearBtn.disabled = true;
    compareBtn.setAttribute('aria-pressed', 'false');
    updateNote();
    render();
  }

  /* 명도(luma)와 국소 평균 명도 → 원본의 그림자·질감을 보존하기 위한 맵 */
  function buildShadeMap() {
    var W = S.W, H = S.H, d = S.baseData.data, n = W * H;
    var luma = new Uint8Array(n);
    var i, p;
    for (i = 0, p = 0; i < n; i++, p += 4) {
      luma[i] = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8;
    }
    var r = clamp(Math.round(Math.min(W, H) / 28), 6, 40);
    var iw = W + 1;
    var integral = new Uint32Array(iw * (H + 1));
    var y, x, row, acc;
    for (y = 0; y < H; y++) {
      acc = 0;
      row = (y + 1) * iw;
      var src = y * W;
      for (x = 0; x < W; x++) {
        acc += luma[src + x];
        integral[row + x + 1] = integral[row - iw + x + 1] + acc;
      }
    }
    var mean = new Uint8Array(n);
    for (y = 0; y < H; y++) {
      var y0 = y - r < 0 ? 0 : y - r;
      var y1 = y + r > H - 1 ? H - 1 : y + r;
      for (x = 0; x < W; x++) {
        var x0 = x - r < 0 ? 0 : x - r;
        var x1 = x + r > W - 1 ? W - 1 : x + r;
        var sum = integral[(y1 + 1) * iw + (x1 + 1)] - integral[y0 * iw + (x1 + 1)]
                - integral[(y1 + 1) * iw + x0] + integral[y0 * iw + x0];
        var cnt = (y1 - y0 + 1) * (x1 - x0 + 1);
        mean[y * W + x] = (sum / cnt) | 0;
      }
    }
    S.luma = luma;
    S.mean = mean;
  }

  /* ---------------- 합성 / 렌더 ---------------- */
  function composeRect(x0, y0, x1, y1) {
    if (!S.has) return;
    x0 = clamp(Math.floor(x0) - 1, 0, S.W);
    y0 = clamp(Math.floor(y0) - 1, 0, S.H);
    x1 = clamp(Math.ceil(x1) + 1, 0, S.W);
    y1 = clamp(Math.ceil(y1) + 1, 0, S.H);
    var w = x1 - x0, h = y1 - y0;
    if (w <= 0 || h <= 0) return;

    var pd = S.paintData.data, mA = S.maskA, luma = S.luma, mean = S.mean;
    var cr = S.color.r, cg = S.color.g, cb = S.color.b, op = S.opacity;
    var W = S.W;

    for (var y = y0; y < y1; y++) {
      var row = y * W;
      for (var x = x0; x < x1; x++) {
        var i = row + x, q = i * 4;
        var a = mA[i];
        if (!a) { pd[q + 3] = 0; continue; }
        /* 원본의 밝기(국소 평균)와 결(디테일)을 함께 살려 실제로 칠한 느낌을 낸다 */
        var m = mean[i];
        var base = 0.62 + 0.38 * (m / 255);
        var detail = (luma[i] + 10) / (m + 10);
        if (detail < 0.62) detail = 0.62; else if (detail > 1.45) detail = 1.45;
        var k = base * detail;
        if (k > 1.22) k = 1.22;
        var rr = cr * k, gg = cg * k, bb = cb * k;
        pd[q] = rr > 255 ? 255 : rr | 0;
        pd[q + 1] = gg > 255 ? 255 : gg | 0;
        pd[q + 2] = bb > 255 ? 255 : bb | 0;
        pd[q + 3] = (a * op) | 0;
      }
    }
    S.paintCtx.putImageData(S.paintData, 0, 0, x0, y0, w, h);
  }

  function updateMaskA(x0, y0, x1, y1) {
    var W = S.W, H = S.H, mask = S.mask, mA = S.maskA;
    x0 = clamp(Math.floor(x0) - 1, 0, W); y0 = clamp(Math.floor(y0) - 1, 0, H);
    x1 = clamp(Math.ceil(x1) + 1, 0, W); y1 = clamp(Math.ceil(y1) + 1, 0, H);
    for (var y = y0; y < y1; y++) {
      var row = y * W;
      for (var x = x0; x < x1; x++) {
        var s = 0, c = 0;
        for (var dy = -1; dy <= 1; dy++) {
          var yy = y + dy;
          if (yy < 0 || yy >= H) continue;
          var ro = yy * W;
          for (var dx = -1; dx <= 1; dx++) {
            var xx = x + dx;
            if (xx < 0 || xx >= W) continue;
            s += mask[ro + xx]; c++;
          }
        }
        mA[row + x] = (s / c) | 0;
      }
    }
  }

  function touch(x0, y0, x1, y1) {
    updateMaskA(x0, y0, x1, y1);
    composeRect(x0, y0, x1, y1);
    render();
    syncButtons();
  }

  function render() {
    if (!S.has) return;
    ctx.clearRect(0, 0, S.W, S.H);
    ctx.drawImage(S.base, 0, 0);
    if (!S.hold) ctx.drawImage(S.paint, 0, 0);
  }

  function maskBBox() {
    var W = S.W, H = S.H, m = S.mask;
    var x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (var y = 0; y < H; y++) {
      var row = y * W;
      for (var x = 0; x < W; x++) {
        if (m[row + x]) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    return x1 < 0 ? null : { x0: x0, y0: y0, x1: x1 + 1, y1: y1 + 1 };
  }

  function repaint() {
    var b = maskBBox();
    if (b) { composeRect(b.x0, b.y0, b.x1, b.y1); }
    render();
  }

  /* ---------------- 실행 취소 ---------------- */
  function beginAction() { S.scratch.set(S.mask); }

  function commitAction(box) {
    if (!box) return;
    var x0 = clamp(box.x0 | 0, 0, S.W), y0 = clamp(box.y0 | 0, 0, S.H);
    var x1 = clamp(box.x1 | 0, 0, S.W), y1 = clamp(box.y1 | 0, 0, S.H);
    var w = x1 - x0, h = y1 - y0;
    if (w <= 0 || h <= 0) return;
    var data = new Uint8Array(w * h);
    for (var y = 0; y < h; y++) {
      data.set(S.scratch.subarray((y0 + y) * S.W + x0, (y0 + y) * S.W + x0 + w), y * w);
    }
    S.undo.push({ x0: x0, y0: y0, w: w, h: h, data: data });
    if (S.undo.length > MAX_UNDO) S.undo.shift();
    syncButtons();
  }

  function undo() {
    var e = S.undo.pop();
    if (!e) return;
    for (var y = 0; y < e.h; y++) {
      S.mask.set(e.data.subarray(y * e.w, (y + 1) * e.w), (e.y0 + y) * S.W + e.x0);
    }
    touch(e.x0, e.y0, e.x0 + e.w, e.y0 + e.h);
  }

  function clearMask() {
    if (!S.has) return;
    beginAction();
    S.mask.fill(0);
    S.maskA.fill(0);
    touch(0, 0, S.W, S.H);
    commitAction({ x0: 0, y0: 0, x1: S.W, y1: S.H });
    toast('칠한 영역을 초기화했습니다. 되돌리기로 복구할 수 있습니다.');
  }

  function hasPaint() {
    var m = S.mask;
    for (var i = 0; i < m.length; i += 7) { if (m[i]) return true; }
    return false;
  }

  function syncButtons() {
    var any = S.has && hasPaint();
    undoBtn.disabled = !S.undo.length;
    clearBtn.disabled = !any;
  }

  /* ---------------- 자동 선택(flood fill) ---------------- */
  function floodFill(px, py) {
    px = px | 0; py = py | 0;
    if (px < 0 || py < 0 || px >= S.W || py >= S.H) return;
    var W = S.W, H = S.H, d = S.baseData.data, mask = S.mask;
    var t = S.tol / 100;
    var thr = Math.pow(t, 1.15) * 170;
    var thr2 = thr * thr;
    var visited = new Uint8Array(W * H);
    var i0 = (py * W + px) * 4;
    var r0 = d[i0], g0 = d[i0 + 1], b0 = d[i0 + 2];

    function ok(i) {
      var q = i * 4;
      var dr = d[q] - r0, dg = d[q + 1] - g0, db = d[q + 2] - b0;
      return (dr * dr + dg * dg + db * db) <= thr2;
    }

    beginAction();
    var stack = [px, py];
    var x0 = px, x1 = px, y0 = py, y1 = py, count = 0;

    while (stack.length) {
      var y = stack.pop();
      var x = stack.pop();
      var row = y * W;
      if (visited[row + x]) continue;
      if (!ok(row + x)) { visited[row + x] = 1; continue; }

      var lx = x;
      while (lx - 1 >= 0 && !visited[row + lx - 1] && ok(row + lx - 1)) lx--;
      var rx = x;
      while (rx + 1 < W && !visited[row + rx + 1] && ok(row + rx + 1)) rx++;

      for (var xx = lx; xx <= rx; xx++) {
        var ii = row + xx;
        visited[ii] = 1;
        mask[ii] = 255;
        count++;
      }
      if (lx < x0) x0 = lx;
      if (rx > x1) x1 = rx;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;

      for (var ny = y - 1; ny <= y + 1; ny += 2) {
        if (ny < 0 || ny >= H) continue;
        var nrow = ny * W;
        var inRun = false;
        for (var nx = lx; nx <= rx; nx++) {
          var jj = nrow + nx;
          if (!visited[jj] && ok(jj)) {
            if (!inRun) { stack.push(nx, ny); inRun = true; }
          } else {
            inRun = false;
          }
        }
      }
    }

    if (count < 20) {
      /* 너무 좁게 잡히면 원래대로 되돌리고 안내 */
      for (var yy = y0; yy <= y1; yy++) {
        S.mask.set(S.scratch.subarray(yy * W + x0, yy * W + x1 + 1), yy * W + x0);
      }
      toast('선택된 영역이 너무 좁습니다. ‘허용 범위’를 올리거나 브러시로 칠해 보세요.');
      return;
    }

    var holes = fillSmallHoles(x0, y0, x1 + 1, y1 + 1);
    touch(x0, y0, x1 + 1, y1 + 1);
    commitAction({ x0: x0, y0: y0, x1: x1 + 1, y1: y1 + 1 });
    if (holes) count += holes;
    if (count > S.W * S.H * 0.78) toast('사진의 대부분이 선택되었습니다. ‘허용 범위’를 낮춰 다시 눌러 보세요.');
    track('sim_fill', { tolerance: S.tol });
  }

  /* 자동 선택 뒤 남는 작은 구멍(밝은 얼룩 등)을 메운다. 큰 창·문은 그대로 둔다. */
  function fillSmallHoles(x0, y0, x1, y1) {
    var W = S.W, mask = S.mask;
    var w = x1 - x0, h = y1 - y0;
    if (w <= 0 || h <= 0) return 0;
    var seen = new Uint8Array(w * h);
    var stack = [];
    function visit(px, py) {
      var li = (py - y0) * w + (px - x0);
      if (seen[li] || mask[py * W + px]) return;
      seen[li] = 1;
      stack.push(px, py);
    }
    var x, y;
    for (x = x0; x < x1; x++) { visit(x, y0); visit(x, y1 - 1); }
    for (y = y0; y < y1; y++) { visit(x0, y); visit(x1 - 1, y); }
    while (stack.length) {
      var py = stack.pop(), px = stack.pop();
      if (px > x0) visit(px - 1, py);
      if (px < x1 - 1) visit(px + 1, py);
      if (py > y0) visit(px, py - 1);
      if (py < y1 - 1) visit(px, py + 1);
    }
    var maxHole = Math.max(600, Math.round(w * h * 0.012));
    var filled = 0;
    for (y = y0; y < y1; y++) {
      for (x = x0; x < x1; x++) {
        var li = (y - y0) * w + (x - x0);
        if (seen[li] || mask[y * W + x]) continue;
        /* 닫힌 구멍 하나를 모아 크기를 재고, 작을 때만 채운다 */
        var comp = [x, y];
        var cells = [];
        seen[li] = 1;
        while (comp.length) {
          var cy = comp.pop(), cx = comp.pop();
          cells.push(cx, cy);
          var nli;
          var p;
          if (cx > x0) { p = cx - 1; nli = (cy - y0) * w + (p - x0); if (!seen[nli] && !mask[cy * W + p]) { seen[nli] = 1; comp.push(p, cy); } }
          if (cx < x1 - 1) { p = cx + 1; nli = (cy - y0) * w + (p - x0); if (!seen[nli] && !mask[cy * W + p]) { seen[nli] = 1; comp.push(p, cy); } }
          if (cy > y0) { p = cy - 1; nli = (p - y0) * w + (cx - x0); if (!seen[nli] && !mask[p * W + cx]) { seen[nli] = 1; comp.push(cx, p); } }
          if (cy < y1 - 1) { p = cy + 1; nli = (p - y0) * w + (cx - x0); if (!seen[nli] && !mask[p * W + cx]) { seen[nli] = 1; comp.push(cx, p); } }
        }
        if (cells.length / 2 <= maxHole) {
          for (var k = 0; k < cells.length; k += 2) {
            mask[cells[k + 1] * W + cells[k]] = 255;
            filled++;
          }
        }
      }
    }
    return filled;
  }

  /* ---------------- 브러시 / 지우개 ---------------- */
  function stampAt(x, y, r, erase) {
    var W = S.W, H = S.H, mask = S.mask;
    var x0 = Math.max(0, Math.floor(x - r)), x1 = Math.min(W - 1, Math.ceil(x + r));
    var y0 = Math.max(0, Math.floor(y - r)), y1 = Math.min(H - 1, Math.ceil(y + r));
    var rr = r * r, soft = Math.max(1.2, r * 0.34);
    for (var yy = y0; yy <= y1; yy++) {
      var dy = yy - y, dy2 = dy * dy, row = yy * W;
      for (var xx = x0; xx <= x1; xx++) {
        var dx = xx - x, d2 = dx * dx + dy2;
        if (d2 > rr) continue;
        var a = (r - Math.sqrt(d2)) / soft;
        if (a <= 0) continue;
        if (a > 1) a = 1;
        var i = row + xx;
        if (erase) {
          mask[i] = (mask[i] * (1 - a)) | 0;
        } else {
          var v = (a * 255) | 0;
          if (v > mask[i]) mask[i] = v;
        }
      }
    }
    return { x0: x0, y0: y0, x1: x1 + 1, y1: y1 + 1 };
  }

  function drawLine(a, b) {
    var r = S.brush;
    var dist = Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));
    var step = Math.max(1.2, r * 0.3);
    var n = Math.max(1, Math.ceil(dist / step));
    var box = null;
    for (var k = 1; k <= n; k++) {
      var t = k / n;
      var bb = stampAt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, r, S.mode === 'erase');
      box = box ? {
        x0: Math.min(box.x0, bb.x0), y0: Math.min(box.y0, bb.y0),
        x1: Math.max(box.x1, bb.x1), y1: Math.max(box.y1, bb.y1)
      } : bb;
    }
    return box;
  }

  /* ---------------- 포인터 ---------------- */
  function pointFrom(e) {
    var rect = cv.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) / rect.width * S.W,
      y: (e.clientY - rect.top) / rect.height * S.H
    };
  }

  cv.addEventListener('pointerdown', function (e) {
    if (!S.has) return;
    if (S.mode === 'auto') {
      S.tap = { x: e.clientX, y: e.clientY, t: Date.now() };
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try { cv.setPointerCapture(e.pointerId); } catch (err) { /* 구형 브라우저 */ }
    S.drawing = true;
    S.last = pointFrom(e);
    beginAction();
    var bb = stampAt(S.last.x, S.last.y, S.brush, S.mode === 'erase');
    S.strokeBox = bb;
    touch(bb.x0, bb.y0, bb.x1, bb.y1);
  });

  cv.addEventListener('pointermove', function (e) {
    if (!S.has || S.mode === 'auto' || !S.drawing) return;
    e.preventDefault();
    var p = pointFrom(e);
    var bb = drawLine(S.last, p);
    S.last = p;
    if (bb) {
      S.strokeBox = S.strokeBox ? {
        x0: Math.min(S.strokeBox.x0, bb.x0), y0: Math.min(S.strokeBox.y0, bb.y0),
        x1: Math.max(S.strokeBox.x1, bb.x1), y1: Math.max(S.strokeBox.y1, bb.y1)
      } : bb;
      touch(bb.x0, bb.y0, bb.x1, bb.y1);
    }
  }, { passive: false });

  function endStroke() {
    if (!S.drawing) return;
    S.drawing = false;
    commitAction(S.strokeBox);
    S.strokeBox = null;
  }

  cv.addEventListener('pointerup', function (e) {
    if (S.mode === 'auto') {
      if (!S.tap) return;
      var dist = Math.abs(e.clientX - S.tap.x) + Math.abs(e.clientY - S.tap.y);
      var dt = Date.now() - S.tap.t;
      S.tap = null;
      if (dist > 14 || dt > 1200) return;   // 스크롤·길게 누르기는 무시
      var p = pointFrom(e);
      floodFill(p.x, p.y);
      return;
    }
    endStroke();
  });

  cv.addEventListener('pointercancel', function () {
    if (S.mode === 'auto') { S.tap = null; return; }
    endStroke();
  });

  cv.addEventListener('contextmenu', function (e) { if (S.has) e.preventDefault(); });

  /* ---------------- 화면 버튼 ---------------- */
  var compareBtn = $('#compare');
  var saveBtn = $('#save');
  var changeBtn = $('#change');
  var undoBtn = $('#undo');
  var clearBtn = $('#clearMask');
  var noteEl = $('#stageNote');
  var tolRow = $('#tolRow');
  var brushRow = $('#brushRow');
  var tolIn = $('#tol');
  var tolOut = $('#tolOut');
  var brushIn = $('#brush');
  var brushOut = $('#brushOut');
  var opIn = $('#op');
  var opOut = $('#opOut');

  function setHold(v) {
    if (!S.has) return;
    S.hold = v;
    compareBtn.setAttribute('aria-pressed', v ? 'true' : 'false');
    render();
  }
  compareBtn.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    try { compareBtn.setPointerCapture(e.pointerId); } catch (err) {}
    setHold(true);
  });
  ['pointerup', 'pointercancel', 'pointerleave', 'blur'].forEach(function (ev) {
    compareBtn.addEventListener(ev, function () { setHold(false); });
  });
  compareBtn.addEventListener('keydown', function (e) {
    if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); setHold(true); }
  });
  compareBtn.addEventListener('keyup', function () { setHold(false); });

  function updateNote() {
    if (!S.has) { noteEl.textContent = ''; return; }
    noteEl.textContent = S.mode === 'auto' ? '벽을 톡 누르면 영역이 선택됩니다'
      : S.mode === 'brush' ? '손가락으로 문질러 칠하세요'
      : '문질러 지우개로 지우세요';
  }

  function setMode(m) {
    S.mode = m;
    Array.prototype.forEach.call(document.querySelectorAll('.seg button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-mode') === m);
    });
    tolRow.hidden = m !== 'auto';
    brushRow.hidden = m === 'auto';
    cv.style.touchAction = m === 'auto' ? 'pan-y' : 'none';
    $('#hint').textContent = m === 'auto'
      ? '벽이나 문을 손가락으로 톡 누르면 비슷한 색 영역이 한 번에 선택됩니다. 밝기가 다른 부분은 한 번 더 눌러 영역을 더할 수 있습니다.'
      : m === 'brush'
        ? '손가락으로 문질러 영역을 추가합니다. 벽 모서리나 자동 선택이 놓친 곳을 칠할 때 쓰세요.'
        : '칠한 영역을 손가락으로 문질러 지웁니다. 자동 선택이 넘치게 잡았을 때 쓰세요.';
    updateNote();
  }
  Array.prototype.forEach.call(document.querySelectorAll('.seg button'), function (b) {
    b.addEventListener('click', function () { setMode(b.getAttribute('data-mode')); });
  });

  tolIn.addEventListener('input', function () {
    S.tol = +tolIn.value;
    tolOut.textContent = tolIn.value;
  });
  brushIn.addEventListener('input', function () {
    S.brush = +brushIn.value;
    brushOut.textContent = brushIn.value;
  });

  var opRaf = 0;
  opIn.addEventListener('input', function () {
    S.opacity = (+opIn.value) / 100;
    opOut.textContent = opIn.value + '%';
    if (opRaf) cancelAnimationFrame(opRaf);
    opRaf = requestAnimationFrame(function () {
      opRaf = 0;
      if (S.has) repaint();
    });
  });

  undoBtn.addEventListener('click', undo);
  clearBtn.addEventListener('click', clearMask);

  function savePNG() {
    if (!S.has) return;
    var out = document.createElement('canvas');
    out.width = S.W; out.height = S.H;
    var g = out.getContext('2d');
    g.drawImage(S.base, 0, 0);
    g.drawImage(S.paint, 0, 0);
    var name = 'jaeilpaint-sim-' + new Date().toISOString().slice(0, 10) + '.png';
    function fallback() {
      var a = document.createElement('a');
      a.href = out.toDataURL('image/png');
      a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
    }
    if (!out.toBlob) { fallback(); return; }
    out.toBlob(function (blob) {
      if (!blob) { toast('이미지 저장에 실패했습니다. 화면을 캡처해 주세요.'); return; }
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = name; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 6000);
      toast('PNG 저장을 시작합니다. 저장되지 않으면 이미지를 길게 눌러 저장해 주세요.');
      track('sim_save');
    }, 'image/png');
  }
  saveBtn.addEventListener('click', savePNG);

  var fileIn = $('#fileIn');
  var camIn = $('#camIn');

  function handleFile(input) {
    var f = input.files && input.files[0];
    if (!f) return;
    if (!/^image\//.test(f.type)) { toast('이미지 파일만 올릴 수 있습니다.'); return; }
    var fr = new FileReader();
    fr.onload = function () {
      loadSrc(fr.result);
      track('sim_photo', { source: input.id === 'camIn' ? 'camera' : 'upload' });
    };
    fr.onerror = function () { toast('사진을 읽지 못했습니다. 다시 시도해 주세요.'); };
    fr.readAsDataURL(f);
    input.value = '';
  }
  if (fileIn) fileIn.addEventListener('change', function () { handleFile(fileIn); });
  if (camIn) camIn.addEventListener('change', function () { handleFile(camIn); });

  $('#pickFile').addEventListener('click', function () { if (fileIn) fileIn.click(); });
  changeBtn.addEventListener('click', function () { if (fileIn) fileIn.click(); });

  Array.prototype.forEach.call(document.querySelectorAll('.samples button'), function (b) {
    b.addEventListener('click', function () {
      loadSrc(b.getAttribute('data-src'));
      track('sim_photo', { source: 'sample' });
    });
  });

  /* ---------------- 컬러 DB ---------------- */
  var DB = null, HAY = null, HAY2 = null;
  var filter = 'all';
  var selectedIdx = -1;

  var KO = {
    '화이트': 'white', '흰색': 'white', '아이보리': 'ivory', '크림': 'cream', '베이지': 'beige',
    '그레이': 'gray', '회색': 'gray', '차콜': 'charcoal', '블랙': 'black', '검정': 'black',
    '브라운': 'brown', '갈색': 'brown', '세이지': 'sage', '올리브': 'olive', '그린': 'green',
    '녹색': 'green', '민트': 'mint', '스카이': 'sky', '하늘': 'sky', '블루': 'blue', '파랑': 'blue',
    '네이비': 'navy', '라벤더': 'lavender', '퍼플': 'purple', '핑크': 'pink', '분홍': 'pink',
    '레드': 'red', '빨강': 'red', '테라코타': 'terracotta', '머스터드': 'mustard',
    '옐로': 'yellow', '노랑': 'yellow', '샌드': 'sand', '모카': 'mocha', '오트밀': 'oatmeal',
    '실버': 'silver', '골드': 'gold', '린넨': 'linen', '펄': 'pearl', '브릭': 'brick'
  };

  var popGrid = $('#popGrid');
  var resultsEl = $('#results');
  var qEl = $('#q');
  var countEl = $('#count');
  var dbNote = $('#dbNote');

  function colorOf(idx) {
    var c = DB.colors[idx];
    return {
      brand: DB.brands[c[0]],
      isS: c[0] === 1,
      code: c[2],
      name: c[3],
      hex: '#' + c[4],
      chip: c[0] === 1 ? (c[5] || c[2]) : c[2]
    };
  }

  function selectColor(idx, quiet) {
    if (!DB) return;
    var c = DB.colors[idx];
    if (!c) return;
    selectedIdx = idx;
    var hex = c[4];
    S.color = {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      hex: '#' + hex
    };
    var info = colorOf(idx);
    $('#ccBrand').textContent = info.brand;
    $('#ccChip').textContent = info.chip;
    if (info.isS && info.chip !== info.code) {
      $('#ccCode').textContent = '코드 ' + info.code;
      $('#ccCode').hidden = false;
    } else {
      $('#ccCode').textContent = '';
      $('#ccCode').hidden = true;
    }
    $('#ccName').textContent = info.name || info.code;
    $('#ccHex').textContent = info.hex;
    $('#ccSw').style.background = info.hex;

    Array.prototype.forEach.call(popGrid.children, function (b) {
      b.classList.toggle('on', +b.getAttribute('data-i') === idx);
    });
    Array.prototype.forEach.call(resultsEl.querySelectorAll('.hit'), function (b) {
      b.classList.toggle('on', +b.getAttribute('data-i') === idx);
    });

    if (S.has && hasPaint()) repaint();
    if (!quiet) track('sim_color', { brand: info.isS ? 'samhwa' : 'noroo' });
  }

  function buildPopular() {
    var html = '';
    DB.pop.forEach(function (p) {
      var info = colorOf(p.i);
      html += '<button type="button" class="pop" data-i="' + p.i + '" title="' + esc(info.brand + ' ' + info.chip + ' · ' + (info.name || info.code)) + '">' +
        '<i style="background:' + info.hex + '"></i><em>' + esc(p.label) + '</em></button>';
    });
    popGrid.innerHTML = html;
    Array.prototype.forEach.call(popGrid.children, function (b) {
      b.addEventListener('click', function () { selectColor(+b.getAttribute('data-i')); });
    });
    $('#popNote').textContent = DB.pop.length + '색 · 삼화·노루';
  }

  function normalize(q) {
    return q.replace(/\s+/g, '');
  }

  function searchColors(q) {
    var query = (q || '').trim().toLowerCase();
    if (!query) {
      resultsEl.innerHTML = '';
      countEl.textContent = '전체 ' + DB.colors.length.toLocaleString('ko-KR') + '색 · 칩번호·코드·색상명으로 찾을 수 있습니다.';
      return;
    }
    var terms = query.split(/\s+/).filter(Boolean);
    var out = [];
    var seenKey = {};
    var LIMIT = 80;
    for (var i = 0; i < DB.colors.length; i++) {
      var c = DB.colors[i];
      if (filter === 'S' && c[0] !== 1) continue;
      if (filter === 'N' && c[0] !== 0) continue;
      var hay = HAY[i], hay2 = HAY2[i];
      var good = true;
      for (var k = 0; k < terms.length; k++) {
        var t = terms[k];
        var alt = KO[t];
        if (hay.indexOf(t) >= 0 || hay2.indexOf(normalize(t)) >= 0) continue;
        if (alt && (hay.indexOf(alt) >= 0)) continue;
        good = false; break;
      }
      if (good) {
        /* 같은 칩번호·이름이 여러 차트에 중복 수록된 경우 한 번만 보여준다 */
        var key = c[0] + '|' + (c[5] || c[2]) + '|' + (c[3] || '');
        if (seenKey[key]) continue;
        seenKey[key] = 1;
        out.push(i);
        if (out.length >= LIMIT) break;
      }
    }
    var html = '';
    for (var j = 0; j < out.length; j++) {
      var cc = DB.colors[out[j]];
      var info = colorOf(out[j]);
      html += '<li><button type="button" class="hit' + (out[j] === selectedIdx ? ' on' : '') + '" data-i="' + out[j] + '">' +
        '<i style="background:' + info.hex + '"></i><span><b>' + esc(statusBrand(cc[0]) + ' ' + info.chip) + '</b>' +
        '<em>' + esc(info.name || info.code) + '</em><small>' + esc(info.code) + '</small></span></button></li>';
    }
    if (!out.length) {
      html = '<li class="none">‘' + esc(q) + '’와 맞는 색을 찾지 못했습니다. 칩번호(예: 0001A)나 영문 색상명으로 다시 시도해 보세요.</li>';
    }
    resultsEl.innerHTML = html;
    countEl.textContent = '검색 결과 ' + out.length + '건' + (out.length >= LIMIT ? ' (상위 ' + LIMIT + '건 표시)' : '') + ' · ' + brandLabel();
  }

  function statusBrand(b) { return b === 1 ? '삼화' : '노루'; }
  function brandLabel() { return filter === 'S' ? '삼화' : filter === 'N' ? '노루' : '삼화·노루'; }

  resultsEl.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.hit') : null;
    if (!b) return;
    selectColor(+b.getAttribute('data-i'));
  });

  var qTimer = null;
  qEl.addEventListener('input', function () {
    if (qTimer) clearTimeout(qTimer);
    qTimer = setTimeout(function () { if (DB) searchColors(qEl.value); }, 130);
  });
  qEl.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); if (DB) searchColors(qEl.value); }
  });
  $('#qClear').addEventListener('click', function () {
    qEl.value = ''; qEl.focus(); if (DB) searchColors('');
  });
  Array.prototype.forEach.call(document.querySelectorAll('.filter button'), function (b) {
    b.addEventListener('click', function () {
      filter = b.getAttribute('data-b');
      Array.prototype.forEach.call(document.querySelectorAll('.filter button'), function (o) {
        o.classList.toggle('on', o === b);
      });
      if (DB) searchColors(qEl.value);
    });
  });

  fetch(DB_URL).then(function (r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }).then(function (d) {
    DB = d;
    HAY = new Array(d.colors.length);
    HAY2 = new Array(d.colors.length);
    for (var i = 0; i < d.colors.length; i++) {
      var c = d.colors[i];
      var h = ((c[2] || '') + ' ' + (c[3] || '') + ' ' + (c[5] || '')).toLowerCase();
      HAY[i] = h;
      HAY2[i] = h.replace(/\s+/g, '');
    }
    dbNote.textContent = d.colors.length.toLocaleString('ko-KR') + '색';
    buildPopular();
    searchColors('');
    if (d.pop.length) selectColor(d.pop[0].i, true);
  }).catch(function () {
    dbNote.textContent = '불러오기 실패';
    countEl.textContent = '컬러 목록을 불러오지 못했습니다. 연결을 확인한 뒤 새로고침해 주세요.';
    toast('컬러 목록을 불러오지 못했습니다. 사진 기능은 그대로 쓸 수 있습니다.');
  });

  /* ---------------- 시작 ---------------- */
  syncButtons();
  updateNote();

  /* 디버그용(주소에 #debug를 붙였을 때만) — 일반 손님 화면에는 영향 없음 */
  if (location.hash === '#debug') {
    window.__sim = { S: S, db: function () { return DB; }, compose: composeRect };
  }
})();
