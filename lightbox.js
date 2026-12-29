/* 시공사례 사진 확대 뷰어(라이트박스) — index.html / cases.html 공통
   .case 카드 안의 사진(.case-hero / .case-grid / .case-media)을 클릭·탭하면
   같은 사례 사진들을 좌우로 넘겨 볼 수 있습니다.
   · 카드에 data-gallery="사진|설명;사진|설명;…" 가 있으면 카드에 보이는 사진뿐 아니라
     그 사례의 전체 사진 목록을 슬라이드로 보여 줍니다(메인 페이지 요약 카드용).
   · 마지막 장에서 다음 → 1번, 1번에서 이전 → 마지막 장으로 끊김 없이 순환합니다. */
(function () {
  if (document.getElementById('caseLightbox')) return;

  var groups = [];
  var index = new WeakMap();
  var current = null;
  var lastFocus = null;
  var closeTimer = null;
  var prevPadding = '';

  var overlay = document.createElement('div');
  overlay.className = 'lb';
  overlay.id = 'caseLightbox';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '시공사례 사진 크게 보기');
  overlay.innerHTML =
    '<button class="lb-close" type="button" aria-label="확대 사진 닫기">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>' +
    '</button>' +
    '<figure class="lb-stage"><img class="lb-img" alt="" decoding="async"></figure>' +
    '<div class="lb-panel">' +
      '<p class="lb-title"></p>' +
      '<p class="lb-desc"></p>' +
      '<div class="lb-nav">' +
        '<button class="lb-btn lb-prev" type="button" aria-label="이전 사진">&#8249; 이전</button>' +
        '<span class="lb-count" aria-hidden="true"></span>' +
        '<button class="lb-btn lb-next" type="button" aria-label="다음 사진">다음 &#8250;</button>' +
      '</div>' +
    '</div>';

  var stage = overlay.querySelector('.lb-stage');
  var image = overlay.querySelector('.lb-img');
  var titleEl = overlay.querySelector('.lb-title');
  var descEl = overlay.querySelector('.lb-desc');
  var countEl = overlay.querySelector('.lb-count');
  var closeBtn = overlay.querySelector('.lb-close');
  var prevBtn = overlay.querySelector('.lb-prev');
  var nextBtn = overlay.querySelector('.lb-next');

  /* data-gallery 문자열을 {src, alt} 목록으로 바꿉니다. ("사진|설명;사진|설명") */
  function parseGallery(str) {
    return (str || '').split(';').map(function (chunk) {
      var parts = chunk.split('|');
      var src = (parts[0] || '').trim();
      if (!src) return null;
      return { src: src, alt: (parts.slice(1).join('|') || '').trim() };
    }).filter(Boolean);
  }

  /* 상대 경로·쿼리 문자열 차이를 무시하고 같은 사진인지 비교하기 위한 경로 정규화 */
  function normSrc(url) {
    if (!url) return '';
    try {
      return new URL(url, window.location.href).pathname;
    } catch (e) {
      return String(url).split('?')[0].split('#')[0];
    }
  }

  function collect() {
    groups = [];
    index = new WeakMap();
    Array.prototype.forEach.call(document.querySelectorAll('.case'), function (card) {
      var imgs = card.querySelectorAll('.case-media img:not([data-lb-skip]), .case-hero img:not([data-lb-skip]), .case-grid img:not([data-lb-skip])');
      var gallery = parseGallery(card.getAttribute('data-gallery'));
      if (!imgs.length && !gallery.length) return;
      var heading = card.querySelector('h3');
      var title = heading ? (heading.textContent || '').replace(/\s+/g, ' ').trim() : '';
      var group = { title: title, items: [], fixed: false };

      if (gallery.length) {
        // 카드에 선언된 전체 사진 목록을 그대로 슬라이드 항목으로 씁니다.
        group.fixed = true;
        group.items = gallery;
      } else {
        Array.prototype.forEach.call(imgs, function (img) {
          group.items.push({
            src: img.getAttribute('src') || img.src,
            alt: (img.getAttribute('alt') || '').trim()
          });
        });
      }
      var gi = groups.push(group) - 1;

      Array.prototype.forEach.call(imgs, function (img, ii) {
        var at = ii;
        if (group.fixed) {
          // 화면에 보이는 사진(자동 순환으로 바뀌었을 수 있음)이 전체 목록의 몇 번째인지 찾습니다.
          var cur = normSrc(img.currentSrc || img.src);
          at = 0;
          for (var k = 0; k < group.items.length; k++) {
            if (normSrc(group.items[k].src) === cur) { at = k; break; }
          }
        }
        index.set(img, { g: gi, i: at });
        if (img.dataset.lbReady) return;
        img.dataset.lbReady = '1';
        img.setAttribute('role', 'button');
        img.setAttribute('tabindex', '0');
        if (!img.getAttribute('aria-label')) {
          var label = (img.getAttribute('alt') || title || '시공사례 사진');
          if (group.items.length > 1) label += ' — 사진 ' + group.items.length + '장 크게 보기';
          else label += ' — 크게 보기';
          img.setAttribute('aria-label', label);
        }
        img.addEventListener('click', function () {
          var pos = syncItem(img);
          if (pos) open(pos.g, pos.i, img);
        });
        img.addEventListener('keydown', function (event) {
          if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
            event.preventDefault();
            var pos = syncItem(img);
            if (pos) open(pos.g, pos.i, img);
          }
        });
      });
    });
  }

  /* 자동 순환으로 대표 사진이 바뀌었을 수 있으므로, 누른 사진의 지금 위치로 맞춰 둡니다. */
  function syncItem(img) {
    var pos = index.get(img);
    if (!pos) return null;
    var group = groups[pos.g];
    if (group && group.fixed) {
      var cur = normSrc(img.currentSrc || img.src);
      for (var k = 0; k < group.items.length; k++) {
        if (normSrc(group.items[k].src) === cur) return { g: pos.g, i: k };
      }
      return pos;
    }
    var item = group && group.items[pos.i];
    if (item) {
      var src = img.currentSrc || img.src;
      if (src) item.src = src;
      var alt = (img.getAttribute('alt') || '').trim();
      if (alt) item.alt = alt;
    }
    return pos;
  }

  function render() {
    var group = groups[current.g];
    var item = group.items[current.i];
    image.src = item.src;
    image.alt = item.alt;
    titleEl.textContent = group.title;
    descEl.textContent = item.alt && item.alt !== group.title ? item.alt : '';
    countEl.textContent = (current.i + 1) + ' / ' + group.items.length;
    overlay.setAttribute('data-single', String(group.items.length < 2));

    // 이웃 사진 미리 받아 두기 (순환 구조라 마지막↔처음도 서로 이웃)
    [1, -1].forEach(function (dir) {
      if (group.items.length < 2) return;
      var n = (current.i + dir + group.items.length) % group.items.length;
      if (n === current.i) return;
      var pre = new Image();
      pre.src = group.items[n].src;
    });
  }

  function open(g, i, origin) {
    if (!groups[g] || !groups[g].items.length) return;
    current = { g: g, i: i };
    lastFocus = origin || document.activeElement;
    render();
    clearTimeout(closeTimer);
    overlay.hidden = false;
    document.body.classList.add('lb-open');
    prevPadding = document.body.style.paddingRight;
    var gap = window.innerWidth - document.documentElement.clientWidth;
    if (gap > 0) document.body.style.paddingRight = gap + 'px';
    window.requestAnimationFrame(function () { overlay.classList.add('is-open'); });
    try { closeBtn.focus({ preventScroll: true }); } catch (e) { closeBtn.focus(); }
  }

  function close() {
    if (overlay.hidden) return;
    overlay.classList.remove('is-open');
    document.body.classList.remove('lb-open');
    document.body.style.paddingRight = prevPadding || '';
    clearTimeout(closeTimer);
    closeTimer = setTimeout(function () {
      if (!overlay.classList.contains('is-open')) overlay.hidden = true;
    }, 200);
    image.removeAttribute('src');
    current = null;
    var back = lastFocus;
    lastFocus = null;
    if (back && back.focus) {
      try { back.focus({ preventScroll: true }); } catch (e) { back.focus(); }
    }
  }

  /* 끝과 처음이 이어지는 무한 순환 */
  function step(direction) {
    if (!current) return;
    var group = groups[current.g];
    if (group.items.length < 2) return;
    current.i = (current.i + direction + group.items.length) % group.items.length;
    render();
  }

  closeBtn.addEventListener('click', close);
  prevBtn.addEventListener('click', function () { step(-1); });
  nextBtn.addEventListener('click', function () { step(1); });

  overlay.addEventListener('click', function (event) {
    if (event.target === overlay || event.target === stage) close();
  });

  // 모바일 좌우 스와이프 — pointer 이벤트와 touch 이벤트가 함께 들어와도 한 번만 넘어가도록 공유 상태를 씁니다.
  var startX = null, startY = null;
  function swipeStart(x, y) {
    if (startX !== null) return;
    startX = x; startY = y;
  }
  function swipeEnd(x, y) {
    if (startX === null) return;
    var dx = x - startX;
    var dy = y - startY;
    startX = null; startY = null;
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.4) step(dx < 0 ? 1 : -1);
  }
  function swipeCancel() { startX = null; startY = null; }

  if (window.PointerEvent) {
    stage.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      swipeStart(event.clientX, event.clientY);
    });
    stage.addEventListener('pointerup', function (event) {
      swipeEnd(event.clientX, event.clientY);
    });
    stage.addEventListener('pointercancel', swipeCancel);
  }
  // iOS Safari 등 터치 이벤트를 함께 보내는 환경과 터치 전용 브라우저 모두 대응
  stage.addEventListener('touchstart', function (event) {
    if (event.touches.length !== 1) { swipeCancel(); return; }
    var t = event.touches[0];
    swipeStart(t.clientX, t.clientY);
  }, { passive: true });
  stage.addEventListener('touchend', function (event) {
    var t = event.changedTouches && event.changedTouches[0];
    if (t) swipeEnd(t.clientX, t.clientY);
  }, { passive: true });
  stage.addEventListener('touchcancel', swipeCancel, { passive: true });

  document.addEventListener('keydown', function (event) {
    if (overlay.hidden) return;
    if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'ArrowRight') { event.preventDefault(); step(1); return; }
    if (event.key === 'ArrowLeft') { event.preventDefault(); step(-1); return; }
    if (event.key === 'Tab') {
      var focusable = [closeBtn];
      if (overlay.getAttribute('data-single') !== 'true') focusable.push(prevBtn, nextBtn);
      var first = focusable[0];
      var last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    }
  });

  document.body.appendChild(overlay);
  collect();

  // 페이지를 떠날 때 열린 뷰어 상태를 정리합니다.
  window.addEventListener('pagehide', function () {
    if (!overlay.hidden) {
      overlay.hidden = true;
      overlay.classList.remove('is-open');
      document.body.classList.remove('lb-open');
      document.body.style.paddingRight = prevPadding || '';
    }
  });
})();
