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
    color: { r: 237, g: 238, b: 232, hex: '#EDEEE8' },
    opacity: 0.85,
    mode: 'auto',
    tol: 20,
    brushCss: 34,          /* 브러시 지름 — 화면(CSS) 픽셀 기준 */
    viewW: 0,              /* 캔버스가 화면에 그려지는 실제 폭(px) — 브러시 지름 환산용 */
    rect: null,            /* 문지르는 동안 재사용하는 캔버스 위치·크기 */
    anyPaint: false,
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
    S.anyPaint = false;
    S.drawing = false;
    S.last = null;
    S.strokeBox = null;
    S.viewW = 0;
    S.rect = null;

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
    if (S.hold) render(); else renderRect(x0, y0, x1, y1);
    syncButtons();
  }

  /* 바뀐 네모만 다시 그린다 — 손가락으로 문지르는 동안 화면 전체를 매번 그리지 않게 */
  function renderRect(x0, y0, x1, y1) {
    var X = clamp(Math.floor(x0) - 1, 0, S.W), Y = clamp(Math.floor(y0) - 1, 0, S.H);
    var W = clamp(Math.ceil(x1) + 1, 0, S.W) - X, H = clamp(Math.ceil(y1) + 1, 0, S.H) - Y;
    if (W <= 0 || H <= 0) return;
    ctx.clearRect(X, Y, W, H);
    ctx.drawImage(S.base, X, Y, W, H, X, Y, W, H);
    ctx.drawImage(S.paint, X, Y, W, H, X, Y, W, H);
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
    recountPaint();
    touch(e.x0, e.y0, e.x0 + e.w, e.y0 + e.h);
  }

  function clearMask() {
    if (!S.has) return;
    beginAction();
    S.mask.fill(0);
    S.maskA.fill(0);
    S.anyPaint = false;
    touch(0, 0, S.W, S.H);
    commitAction({ x0: 0, y0: 0, x1: S.W, y1: S.H });
    toast('칠한 영역을 초기화했습니다. 되돌리기로 복구할 수 있습니다.');
  }

  function hasPaint() {
    return !!S.anyPaint;
  }

  function recountPaint() {
    var m = S.mask;
    S.anyPaint = false;
    for (var i = 0; i < m.length; i++) { if (m[i]) { S.anyPaint = true; return; } }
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
    S.anyPaint = true;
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
  /* 브러시 지름은 화면(CSS) 픽셀 기준 — 손가락에 보이는 크기와 실제로 칠해지는 크기를 맞춘다 */
  function brushRadiusImg() {
    if (!S.has) return 8;
    if (!S.viewW) S.viewW = cv.getBoundingClientRect().width || 1;
    return Math.max(1.5, (S.brushCss / 2) * (S.W / S.viewW));
  }

  function expandBox(box, bb) {
    if (!bb) return box;
    if (!box) return { x0: bb.x0, y0: bb.y0, x1: bb.x1, y1: bb.y1 };
    return {
      x0: Math.min(box.x0, bb.x0), y0: Math.min(box.y0, bb.y0),
      x1: Math.max(box.x1, bb.x1), y1: Math.max(box.y1, bb.y1)
    };
  }

  /* 이전 점 → 현재 점을 잇는 '캡슐(둥근 선분)' 영역을 한 번에 칠한다.
     손가락을 빠르게 움직여 중간 좌표가 건너뛰어도 선이 끊기지 않는다. */
  function strokeSegment(ax, ay, bx, by, erase) {
    if (!S.has) return null;
    var W = S.W, H = S.H, mask = S.mask;
    var r = brushRadiusImg();
    var x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r) - 1);
    var x1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx) + r) + 1);
    var y0 = Math.max(0, Math.floor(Math.min(ay, by) - r) - 1);
    var y1 = Math.min(H - 1, Math.ceil(Math.max(ay, by) + r) + 1);
    if (x1 < x0 || y1 < y0) return null;

    var dx = bx - ax, dy = by - ay;
    var len2 = dx * dx + dy * dy;
    var rr = r * r;
    var soft = Math.max(1.2, r * 0.28);
    var added = 0;

    for (var y = y0; y <= y1; y++) {
      var row = y * W;
      var py = y - ay;
      for (var x = x0; x <= x1; x++) {
        var px = x - ax;
        var t = len2 > 0 ? (px * dx + py * dy) / len2 : 0;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        var qx = px - dx * t, qy = py - dy * t;
        var d2 = qx * qx + qy * qy;
        if (d2 > rr) continue;
        var a = (r - Math.sqrt(d2)) / soft;
        if (a <= 0) continue;
        if (a > 1) a = 1;
        var i = row + x;
        if (erase) {
          if (mask[i]) mask[i] = (mask[i] * (1 - a)) | 0;
        } else {
          var v = (a * 255) | 0;
          if (v > mask[i]) { mask[i] = v; added++; }
        }
      }
    }
    if (added) S.anyPaint = true;
    return { x0: x0, y0: y0, x1: x1 + 1, y1: y1 + 1 };
  }

  /* ---------------- 브러시 크기 가이드(동그라미) ---------------- */
  var ring = document.getElementById('brushRing');
  var ringTimer = null;

  function hideRing() {
    if (ring) ring.hidden = true;
  }

  function showRing(clientX, clientY) {
    if (!ring || !S.has || S.mode === 'auto') { hideRing(); return; }
    var sr = stage.getBoundingClientRect();
    var d = Math.max(16, S.brushCss);
    ring.style.width = d + 'px';
    ring.style.height = d + 'px';
    ring.style.left = (clientX - sr.left) + 'px';
    ring.style.top = (clientY - sr.top) + 'px';
    ring.hidden = false;
    if (ringTimer) { clearTimeout(ringTimer); ringTimer = null; }
  }

  function hideRingSoon() {
    if (ringTimer) clearTimeout(ringTimer);
    ringTimer = setTimeout(function () { ringTimer = null; hideRing(); }, 650);
  }

  /* 브러시·지우개로 바꾸거나 크기를 바꿀 때, 사진 가운데에 실제 크기 동그라미를 잠깐 보여준다 */
  function previewRing() {
    if (!ring || !S.has || S.mode === 'auto') return;
    var cr = cv.getBoundingClientRect();
    showRing(cr.left + cr.width / 2, cr.top + cr.height / 2);
    if (ringTimer) clearTimeout(ringTimer);
    ringTimer = setTimeout(function () { ringTimer = null; hideRing(); }, 1600);
  }

  /* ---------------- 포인터(터치·마우스·펜) ---------------- */
  function pointFrom(e) {
    var rect = S.rect || (S.rect = cv.getBoundingClientRect());
    return {
      x: (e.clientX - rect.left) / rect.width * S.W,
      y: (e.clientY - rect.top) / rect.height * S.H
    };
  }

  cv.addEventListener('pointerdown', function (e) {
    if (!S.has) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    if (S.mode === 'auto') {
      S.tap = { x: e.clientX, y: e.clientY, t: Date.now() };
      return;
    }
    try { cv.setPointerCapture(e.pointerId); } catch (err) { /* 구형 브라우저 */ }
    S.rect = null;
    S.viewW = 0;
    S.drawing = true;
    S.last = pointFrom(e);
    beginAction();
    var bb = strokeSegment(S.last.x, S.last.y, S.last.x, S.last.y, S.mode === 'erase');
    S.strokeBox = bb;
    showRing(e.clientX, e.clientY);
    if (bb) touch(bb.x0, bb.y0, bb.x1, bb.y1);
  }, { passive: false });

  cv.addEventListener('pointermove', function (e) {
    if (!S.has) return;
    if (S.mode === 'auto') { hideRing(); return; }
    showRing(e.clientX, e.clientY);
    if (!S.drawing) return;
    e.preventDefault();
    /* 휴대폰은 프레임 사이에 움직임을 몰아서 보낸다 → 쪼개진 좌표를 모두 이어서 칠한다 */
    var evts = (typeof e.getCoalescedEvents === 'function' && e.getCoalescedEvents()) || null;
    if (!evts || !evts.length) evts = [e];
    if (evts.length > 80) evts = evts.slice(evts.length - 80);
    var box = null;
    for (var k = 0; k < evts.length; k++) {
      var p = pointFrom(evts[k]);
      var bb = strokeSegment(S.last.x, S.last.y, p.x, p.y, S.mode === 'erase');
      S.last = p;
      box = expandBox(box, bb);
    }
    S.strokeBox = expandBox(S.strokeBox, box);
    if (box) touch(box.x0, box.y0, box.x1, box.y1);
  }, { passive: false });

  function endStroke() {
    hideRingSoon();
    if (!S.drawing) return;
    S.drawing = false;
    commitAction(S.strokeBox);
    S.strokeBox = null;
    S.last = null;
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

  cv.addEventListener('pointerleave', function () { hideRingSoon(); });

  window.addEventListener('resize', function () { S.viewW = 0; S.rect = null; });
  window.addEventListener('orientationchange', function () { S.viewW = 0; S.rect = null; });
  window.addEventListener('scroll', function () { S.rect = null; }, { passive: true });

  /* 손가락으로 문지를 때 페이지가 따라 스크롤되거나 흔들리지 않게 막는다.
     (CSS touch-action:none 과 함께 걸어 iOS 사파리에서도 확실히 동작하게 한다) */
  function blockScroll(e) {
    if (!S.has) return;
    if (e.touches && e.touches.length > 1) return;
    e.preventDefault();
  }
  cv.addEventListener('touchstart', blockScroll, { passive: false });
  cv.addEventListener('touchmove', blockScroll, { passive: false });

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
      : S.mode === 'brush' ? '문질러 칠하기 · 브러시 ' + Math.round(S.brushCss) + 'px'
      : '문질러 지우기 · 지우개 ' + Math.round(S.brushCss) + 'px';
  }

  function setMode(m, quiet) {
    S.mode = m;
    Array.prototype.forEach.call(document.querySelectorAll('.seg button'), function (b) {
      b.classList.toggle('on', b.getAttribute('data-mode') === m);
    });
    tolRow.hidden = m !== 'auto';
    brushRow.hidden = m === 'auto';
    $('#hint').textContent = m === 'auto'
      ? '벽이나 문을 손가락으로 톡 누르면 비슷한 색 영역이 한 번에 선택됩니다. 밝기가 다른 부분은 한 번 더 눌러 영역을 더할 수 있습니다.'
      : m === 'brush'
        ? '손가락으로 문질러 영역을 칠합니다. 화면에 보이는 동그라미가 실제로 칠해지는 크기입니다. 벽 모서리나 자동 선택이 놓친 곳을 보정할 때 쓰세요.'
        : '손가락으로 문질러 칠한 영역을 지웁니다. 화면에 보이는 동그라미가 실제로 지워지는 크기입니다.';
    updateNote();
    if (!quiet) previewRing();
  }
  Array.prototype.forEach.call(document.querySelectorAll('.seg button'), function (b) {
    b.addEventListener('click', function () { setMode(b.getAttribute('data-mode')); });
  });

  tolIn.addEventListener('input', function () {
    S.tol = +tolIn.value;
    tolOut.textContent = tolIn.value;
  });
  brushIn.addEventListener('input', function () {
    S.brushCss = +brushIn.value;
    brushOut.textContent = brushIn.value;
    updateNote();
    previewRing();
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
    $('#popNote').textContent = (function () {
      var nN = 0;
      DB.pop.forEach(function (p) { if (DB.colors[p.i][0] === 0) nN++; });
      return DB.pop.length + '색 · ' + (nN === DB.pop.length ? '노루페인트' : nN + '색 노루');
    })();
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
  /* 휴대폰은 손가락으로 칠하기 좋은 크기(34px)를 기본으로, PC는 26px */
  S.brushCss = (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ? 34 : 26;
  brushIn.value = String(S.brushCss);
  brushOut.textContent = String(S.brushCss);
  setMode('auto', true);
  syncButtons();
  updateNote();

  /* 디버그용(주소에 #debug를 붙였을 때만) — 일반 손님 화면에는 영향 없음 */
  if (location.hash === '#debug') {
    window.__sim = { S: S, db: function () { return DB; }, compose: composeRect };
  }
})();
