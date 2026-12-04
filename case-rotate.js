/* 시공사례 대표 사진 자동 순환 (index.html / cases.html 공통)
   <div class="case-hero" data-rotate="./assets/cases/a.jpg|설명;./assets/cases/b.jpg|설명">
   · 방문(세션)과 날짜로 시작 사진이 달라지고, 5.5초마다 1초 크로스페이드로 다음 사진으로 바뀝니다.
   · 손가락/마우스를 올려 두거나 키보드로 들어오면 잠시 멈추고, 탭이 가려지면 멈춥니다.
   · 모션 최소화(prefers-reduced-motion) 설정에서는 자동으로 돌지 않고 시작 사진만 보여 줍니다. */
(function () {
  var boxes = Array.prototype.slice.call(document.querySelectorAll('.case-hero[data-rotate]'));
  if (!boxes.length) return;

  var PERIOD = 5500;   // 사진이 바뀌는 간격
  var FADE = 1000;     // 크로스페이드 시간

  var reduce = false;
  try {
    reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch (e) {}

  function parse(str) {
    return (str || '').split(';').map(function (chunk) {
      var parts = chunk.split('|');
      var src = (parts[0] || '').trim();
      if (!src) return null;
      return { src: src, alt: (parts[1] || '').trim() };
    }).filter(Boolean);
  }

  // 방문할 때마다 시작 사진이 달라지도록 세션 시드 + 날짜를 섞습니다.
  var visit = 0;
  try {
    var saved = sessionStorage.getItem('jp-hero-seed');
    if (!saved) {
      saved = String(Math.floor(Math.random() * 997));
      sessionStorage.setItem('jp-hero-seed', saved);
    }
    visit = parseInt(saved, 10) || 0;
  } catch (e) {
    visit = Math.floor(Math.random() * 997);
  }
  var day = Math.floor(Date.now() / 86400000);

  boxes.forEach(function (box, bi) {
    var items = parse(box.getAttribute('data-rotate'));
    var base = box.querySelector('img');
    if (!base || items.length < 2) {
      box.removeAttribute('data-rotate');
      return;
    }

    // 화면에 보이는 기준 레이어는 늘 현재 사진을 들고 있습니다(라이트박스가 이 사진을 엽니다).
    var layer = document.createElement('img');
    layer.className = 'jp-fade';
    layer.alt = '';
    layer.decoding = 'async';
    layer.setAttribute('aria-hidden', 'true');
    layer.setAttribute('data-lb-skip', '');
    box.appendChild(layer);

    var idx = ((day + visit + bi * 3) % items.length + items.length) % items.length;
    base.src = items[idx].src;
    base.setAttribute('alt', items[idx].alt);

    if (reduce) return;

    var timer = null;
    var busy = false;
    var paused = false;

    function advance() {
      if (busy || paused) return;
      var n = (idx + 1) % items.length;
      var it = items[n];
      busy = true;
      var pre = new Image();
      var done = false;
      function go() {
        if (done) return;
        done = true;
        layer.src = it.src;
        window.requestAnimationFrame(function () {
          layer.classList.add('is-on');
          window.setTimeout(function () {
            // 아래 레이어가 같은 사진을 이어받으므로 겹침이 보이지 않습니다.
            base.src = it.src;
            base.setAttribute('alt', it.alt);
            layer.classList.remove('is-on');
            idx = n;
            busy = false;
          }, FADE + 80);
        });
      }
      pre.onload = go;
      pre.onerror = go;
      pre.src = it.src;
    }

    function start() {
      if (timer) return;
      timer = window.setInterval(advance, PERIOD);
    }
    function stop() {
      window.clearInterval(timer);
      timer = null;
    }
    function pause() { paused = true; }
    function resume() { paused = false; }

    // 카드마다 조금씩 시차를 두어 한꺼번에 바뀌지 않게 합니다.
    window.setTimeout(function () { advance(); start(); }, 900 + bi * 700);

    box.addEventListener('pointerenter', pause);
    box.addEventListener('pointerleave', resume);
    box.addEventListener('focusin', pause);
    box.addEventListener('focusout', resume);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stop(); else start();
    });
  });
})();
