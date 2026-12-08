(() => {
  // ============================================================
  //  Config
  // ============================================================
  const API          = '/api';
  const SESSION_KEY  = 'accent-map.admin-token';

  // Hardcoded display values (no tweaks panel in production)
  const T = {
    defaultRadius : 60,
    fadeOutSec    : 0.5,
    fadeInSec     : 0.25,
    showZones     : false,
    showLabels    : true,
    fadeMap       : true,
    mapOpacity    : 69,
    pinColor      : '#e8413a',
    pinSize       : 14,
  };

  // Detect mobile once at load — used for dot-size scaling only
  const isMobile = window.matchMedia('(max-width: 720px)').matches;

  // ============================================================
  //  DOM refs
  // ============================================================
  const $ = sel => document.querySelector(sel);
  const mapWrap   = $('#mapWrap');
  const mapZoom   = $('#mapZoom');
  const svg       = $('#mapSvg');
  const pinsLayer = $('#pinsLayer');
  const MAP_W = 4000, MAP_H = 2000;

  // ============================================================
  //  Admin state
  // ============================================================
  let adminToken = sessionStorage.getItem(SESSION_KEY) || null;

  function isAdmin() { return document.body.classList.contains('is-admin'); }

  function setAdminMode(token) {
    adminToken = token;
    sessionStorage.setItem(SESSION_KEY, token);
    document.body.classList.add('is-admin');
  }

  function clearAdminMode() {
    adminToken = null;
    sessionStorage.removeItem(SESSION_KEY);
    document.body.classList.remove('is-admin');
  }

  // ============================================================
  //  API helpers
  // ============================================================
  async function apiFetch(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (adminToken) headers['Authorization'] = `Bearer ${adminToken}`;
    const res = await fetch(`${API}${path}`, { ...options, headers });
    if (res.status === 401) {
      clearAdminMode();
      openAdminModal();
      throw new Error('Session expired — please log in again.');
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || res.statusText);
    }
    return res.json();
  }

  async function loadPinsFromAPI() {
    const data = await apiFetch('/accent-pins');
    return Array.isArray(data) ? data : [];
  }

  async function createPinAPI(pin) {
    return apiFetch('/accent-pins', { method: 'POST', body: JSON.stringify(pin) });
  }

  async function updatePinAPI(pin) {
    return apiFetch(`/accent-pins/${pin.id}`, { method: 'PUT', body: JSON.stringify(pin) });
  }

  async function deletePinAPI(id) {
    return apiFetch(`/accent-pins/${id}`, { method: 'DELETE' });
  }

  async function replacePinsAPI(newPins) {
    return apiFetch('/accent-pins', { method: 'PUT', body: JSON.stringify(newPins) });
  }

  async function verifyToken(token) {
    try {
      const res = await fetch(`${API}/accent-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      });
      if (!res.ok) return false;
      const data = await res.json();
      return data.role === 'admin';
    } catch { return false; }
  }

  // ============================================================
  //  Pan + zoom
  // ============================================================
  mapZoom.style.width  = MAP_W + 'px';
  mapZoom.style.height = MAP_H + 'px';

  // Horizontal wraparound: a copy of the map sits on each side of the real
  // one, and applyTransform() keeps the view centre inside the middle copy,
  // so panning left or right never hits an edge.
  const TILE_OFFSETS = [-MAP_W, 0, MAP_W];
  function wrapX(x) { return ((x % MAP_W) + MAP_W) % MAP_W; }
  {
    const baseImg = mapZoom.querySelector('.map-img');
    [-1, 1].forEach(dir => {
      const copy = baseImg.cloneNode();
      copy.alt = '';
      copy.setAttribute('aria-hidden', 'true');
      copy.style.left = (dir * 100) + '%';
      baseImg.parentNode.insertBefore(copy, dir < 0 ? baseImg : baseImg.nextSibling);
    });
    const svg = mapZoom.querySelector('.map-svg');
    svg.setAttribute('viewBox', `${-MAP_W} 0 ${MAP_W * 3} ${MAP_H}`);
    svg.style.left  = '-100%';
    svg.style.width = '300%';
  }

  const ZOOM = { min: 1, max: 7, level: 1, tx: 0, ty: 0 };

  function fitScale() {
    return Math.min(mapWrap.clientWidth / MAP_W, mapWrap.clientHeight / MAP_H);
  }

  function applyTransform(opts = {}) {
    const f  = fitScale();
    const s  = f * ZOOM.level;
    const vw = mapWrap.clientWidth, vh = mapWrap.clientHeight;
    const sw = MAP_W * s, sh = MAP_H * s;
    // Shift by whole map widths so the view centre stays on the middle copy
    if (!opts.noWrap) ZOOM.tx += Math.floor((vw / 2 - ZOOM.tx) / sw) * sw;
    if (sh <= vh) ZOOM.ty = (vh - sh) / 2;
    else ZOOM.ty = Math.max(vh - sh, Math.min(0, ZOOM.ty));
    mapZoom.style.transform = `translate(${ZOOM.tx}px, ${ZOOM.ty}px) scale(${s})`;
    document.body.classList.add('can-pan');
    const pct  = $('#zoomPct');
    if (pct) pct.textContent = Math.round(ZOOM.level * 100) + '%';
    const zin  = $('#zoomIn'), zout = $('#zoomOut');
    if (zin)  zin.disabled  = ZOOM.level >= ZOOM.max - 0.001;
    if (zout) zout.disabled = ZOOM.level <= ZOOM.min + 0.001;
    updatePinScales();
  }

  // Push-pin geometry is drawn around its needle tip at (0,0) in "pinSize = 14" units
  function pinScale() {
    return (T.pinSize / 14) * 3.2 * (isMobile ? 2.4 : 1) / ZOOM.level;
  }
  function pinPosTransform(x, y) {
    return `translate(${x} ${y}) scale(${pinScale()})`;
  }
  function pinLabelY(y) {
    return y - (36 * pinScale() + 8 / ZOOM.level);
  }

  // Keep pins a constant screen size regardless of zoom level
  function updatePinScales() {
    const inv = 1 / ZOOM.level;
    pinsLayer.querySelectorAll('.pin-group').forEach(g => {
      const pin0 = pins.find(p => p.id === g.dataset.id);
      const pin  = pin0 && { ...pin0, x: pin0.x + Number(g.dataset.off || 0) };
      const pos  = g.querySelector('.pin-pos');
      const halo = g.querySelector('.pin-halo');
      const zone = g.querySelector('.pin-zone');
      const lbl  = g.querySelector('.pin-label');
      if (pos && pin) pos.setAttribute('transform', pinPosTransform(pin.x, pin.y));
      if (halo) halo.setAttribute('r', String(T.pinSize * 1.7 * inv));
      if (zone) zone.setAttribute('r', String((pin?.radius || T.defaultRadius) * inv));
      if (lbl && pin) lbl.setAttribute('y', String(pinLabelY(pin.y)));
    });
  }

  function zoomTo(newLevel, focalX, focalY, animate = false) {
    newLevel = Math.max(ZOOM.min, Math.min(ZOOM.max, newLevel));
    const f    = fitScale();
    const sOld = f * ZOOM.level;
    const sNew = f * newLevel;
    if (focalX == null) focalX = mapWrap.clientWidth  / 2;
    if (focalY == null) focalY = mapWrap.clientHeight / 2;
    const mx = (focalX - ZOOM.tx) / sOld;
    const my = (focalY - ZOOM.ty) / sOld;
    ZOOM.level = newLevel;
    ZOOM.tx = focalX - mx * sNew;
    ZOOM.ty = focalY - my * sNew;
    if (animate) {
      mapZoom.classList.add('animating');
      applyTransform();
      setTimeout(() => mapZoom.classList.remove('animating'), 240);
    } else {
      applyTransform();
    }
  }

  mapWrap.addEventListener('wheel', e => {
    e.preventDefault();
    const r      = mapWrap.getBoundingClientRect();
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.015 : 0.0015));
    zoomTo(ZOOM.level * factor, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  // ============================================================
  //  Pan (mouse) — Pointer Events, mouse only
  // ============================================================
  let drag    = null;
  let lastPinTap = null;
  let pinDrag = null; // { pin, el, offsetX, offsetY, moved }

  mapWrap.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse') return;
    if (e.button !== 0) return;
    if (e.target.closest('.zoom-ctrl') || e.target.closest('.pin-group')) return;
    if (document.body.classList.contains('add-mode')) return;
    mapWrap.setPointerCapture(e.pointerId);
    drag = { x0: e.clientX, y0: e.clientY, tx0: ZOOM.tx, ty0: ZOOM.ty, moved: false };
    document.body.classList.add('panning');
  });

  mapWrap.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse') return;
    if (pinDrag) {
      const { x, y } = clientToSvgRaw(e.clientX, e.clientY);
      const nx = x - pinDrag.offsetX, ny = y - pinDrag.offsetY;
      pinDrag.moved = true;
      pinDrag.el.querySelectorAll('[cx]').forEach(el => el.setAttribute('cx', String(nx)));
      pinDrag.el.querySelectorAll('[cy]').forEach(el => el.setAttribute('cy', String(ny)));
      const pos = pinDrag.el.querySelector('.pin-pos');
      if (pos) pos.setAttribute('transform', pinPosTransform(nx, ny));
      const lbl = pinDrag.el.querySelector('.pin-label');
      if (lbl) { lbl.setAttribute('x', String(nx)); lbl.setAttribute('y', String(pinLabelY(ny))); }
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    ZOOM.tx = drag.tx0 + dx;
    ZOOM.ty = drag.ty0 + dy;
    applyTransform();
  });

  mapWrap.addEventListener('pointerup', e => {
    if (e.pointerType !== 'mouse') return;
    try { mapWrap.releasePointerCapture(e.pointerId); } catch {}
    if (pinDrag) {
      if (pinDrag.moved) {
        const { x, y } = clientToSvgRaw(e.clientX, e.clientY);
        const nx = Math.round(wrapX(x - pinDrag.offsetX - pinDrag.off));
        const ny = Math.round(y - pinDrag.offsetY);
        const updated = { ...pinDrag.pin, x: nx, y: ny };
        pins = pins.map(p => p.id === updated.id ? updated : p);
        updatePinAPI(updated).catch(err => console.error('pin save failed', err));
        renderPins();
      }
      else {
        // Pointer capture redirects click/dblclick to the map, so detect
        // double-click (or modifier-click) on a pin here instead.
        const now = performance.now();
        const again = lastPinTap && lastPinTap.id === pinDrag.pin.id && now - lastPinTap.t < 400;
        if (!again && !(e.altKey || e.ctrlKey || e.metaKey)) {
          selectPin(pinDrag.pin);
          panToPin(pinDrag.pin, pinDrag.off);
        }
        lastPinTap = { id: pinDrag.pin.id, t: now };
        if (again || e.altKey || e.ctrlKey || e.metaKey) {
          lastPinTap = null;
          const target = pins.find(p => p.id === pinDrag.pin.id);
          if (target) openEditor(target);
        }
      }
      pinDrag = null;
      document.body.classList.remove('pin-dragging');
      return;
    }
    const wasMoved = drag?.moved;
    drag = null;
    document.body.classList.remove('panning');
    if (wasMoved) {
      const stop = ev => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener('click', stop, { capture: true, once: true });
    }
  });

  // ============================================================
  //  Pan + Pinch-to-zoom + Tap-to-play (touch)
  //
  //  We call e.preventDefault() unconditionally on touchstart and
  //  touchmove so iOS Safari never claims the gesture as a native
  //  page zoom (conditional preventDefault fires too late).
  //
  //  Pin tap detection uses a pure-JS hit test (client → SVG coords,
  //  distance check against each pin's centre/radius). This bypasses
  //  iOS Safari's broken SVG touch-event routing on transparent fills.
  // ============================================================
  let pinch   = null;
  let touchTap = null; // { pin, el, x, y } when finger down on a pin

  // Convert client coords to SVG-space and return the pin underneath,
  // or null. No DOM involvement — pure maths.
  function pinAtClientPoint(cx, cy) {
    const rect = mapZoom.getBoundingClientRect();
    const svgX = (cx - rect.left) / rect.width  * MAP_W;
    const svgY = (cy - rect.top)  / rect.height * MAP_H;
    // On mobile the default 60-unit zone maps to ~11px on screen at default zoom —
    // too small to tap reliably. Enforce a 22px minimum screen-radius hit target.
    const s = rect.width / MAP_W; // screen px per SVG unit (= fitScale * ZOOM.level)
    const minR = isMobile ? 22 / s : 0; // minimum hit radius in SVG units
    for (const pin of pins) {
      const r = Math.max(pin.radius || T.defaultRadius, minR);
      const dx = ((svgX - pin.x) % MAP_W + MAP_W * 1.5) % MAP_W - MAP_W / 2;
      if (Math.hypot(dx, svgY - pin.y) <= r) return pin;
    }
    return null;
  }

  mapWrap.addEventListener('touchstart', e => {
    e.preventDefault();

    if (e.touches.length === 1) {
      const t = e.touches[0];
      if (!document.body.classList.contains('add-mode')) {
        const hit = pinAtClientPoint(t.clientX, t.clientY);
        if (hit) {
          const raw = clientToSvgRaw(t.clientX, t.clientY);
          const off = Math.round((raw.x - hit.x) / MAP_W) * MAP_W;
          const el = pinsLayer.querySelector(`[data-id="${CSS.escape(hit.id)}"][data-off="${off}"]`);
          touchTap = { pin: hit, el, x: t.clientX, y: t.clientY };
          return; // don't start a pan
        }
      }
      drag = { x0: t.clientX, y0: t.clientY, tx0: ZOOM.tx, ty0: ZOOM.ty, moved: false };
      document.body.classList.add('panning');
    } else if (e.touches.length === 2) {
      touchTap = null;
      drag = null;
      document.body.classList.remove('panning');
      const t0 = e.touches[0], t1 = e.touches[1];
      const r  = mapWrap.getBoundingClientRect();
      pinch = {
        dist:   Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
        level0: ZOOM.level, tx0: ZOOM.tx, ty0: ZOOM.ty,
        mx0:    (t0.clientX + t1.clientX) / 2 - r.left,
        my0:    (t0.clientY + t1.clientY) / 2 - r.top,
      };
    }
  }, { passive: false });

  mapWrap.addEventListener('touchmove', e => {
    e.preventDefault();

    if (e.touches.length === 1) {
      if (touchTap) {
        // If finger drifts >12px off the pin, convert to a pan
        const t = e.touches[0];
        if (Math.hypot(t.clientX - touchTap.x, t.clientY - touchTap.y) >= 12) {
          touchTap = null;
          drag = { x0: t.clientX, y0: t.clientY, tx0: ZOOM.tx, ty0: ZOOM.ty, moved: false };
          document.body.classList.add('panning');
        }
      } else if (drag) {
        const t  = e.touches[0];
        const dx = t.clientX - drag.x0, dy = t.clientY - drag.y0;
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
        ZOOM.tx = drag.tx0 + dx;
        ZOOM.ty = drag.ty0 + dy;
        applyTransform();
      }
    } else if (e.touches.length === 2 && pinch) {
      const t0 = e.touches[0], t1 = e.touches[1];
      const r  = mapWrap.getBoundingClientRect();
      const curDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const curMx   = (t0.clientX + t1.clientX) / 2 - r.left;
      const curMy   = (t0.clientY + t1.clientY) / 2 - r.top;
      const newLevel = Math.max(ZOOM.min, Math.min(ZOOM.max, pinch.level0 * (curDist / pinch.dist)));
      const f    = fitScale();
      const sOld = f * pinch.level0;
      const sNew = f * newLevel;
      const mapX = (pinch.mx0 - pinch.tx0) / sOld;
      const mapY = (pinch.my0 - pinch.ty0) / sOld;
      ZOOM.level = newLevel;
      ZOOM.tx    = curMx - mapX * sNew;
      ZOOM.ty    = curMy - mapY * sNew;
      applyTransform();
    }
  }, { passive: false });

  mapWrap.addEventListener('touchend', e => {
    if (e.touches.length === 0) {
      // Fire pin if this was a clean tap
      if (touchTap) {
        selectPin(touchTap.pin);
        panToPin(touchTap.pin, Number(touchTap.el?.dataset.off || 0));
        touchTap = null;
      } else if (drag && !drag.moved && !document.body.classList.contains('add-mode')) {
        clearSelection(); // clean tap on blank map
      }
      const wasMoved = drag?.moved;
      drag = null; pinch = null;
      document.body.classList.remove('panning');
      if (wasMoved) {
        const stop = ev => { ev.stopPropagation(); ev.preventDefault(); };
        window.addEventListener('click', stop, { capture: true, once: true });
      }
    } else if (e.touches.length === 1) {
      pinch = null;
    }
  }, { passive: true });

  mapWrap.addEventListener('touchcancel', () => {
    drag = null; pinch = null; touchTap = null;
    document.body.classList.remove('panning');
  }, { passive: true });

  $('#zoomIn').addEventListener('click',    () => zoomTo(ZOOM.level * 1.5, null, null, true));
  $('#zoomOut').addEventListener('click',   () => zoomTo(ZOOM.level / 1.5, null, null, true));
  $('#zoomReset').addEventListener('click', () => zoomTo(ZOOM.min,         null, null, true));

  document.addEventListener('keydown', e => {
    if (e.target.matches('input, textarea')) return;
    if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomTo(ZOOM.level * 1.5, null, null, true); }
    else if (e.key === '-' || e.key === '_') { e.preventDefault(); zoomTo(ZOOM.level / 1.5, null, null, true); }
    else if (e.key === '0') { e.preventDefault(); zoomTo(ZOOM.min, null, null, true); }
  });

  window.addEventListener('resize', applyTransform);
  applyTransform();

  // ============================================================
  //  Tooltip
  // ============================================================
  const tooltip  = $('#tooltip');
  const ttCountry = tooltip.querySelector('.country');
  const ttAccent  = tooltip.querySelector('.accent');
  const ttState   = tooltip.querySelector('#ttState');

  function showTooltip(country, accent, hasAudio) {
    ttCountry.textContent = country || 'untitled';
    ttAccent.textContent  = accent  || '(no label)';
    if (hasAudio) {
      ttState.classList.remove('dim');
      ttState.innerHTML = `<span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span> playing`;
    } else {
      ttState.classList.add('dim');
      ttState.textContent = isAdmin() ? 'no clip yet — double-click to add' : 'no audio';
    }
    tooltip.classList.add('show');
  }

  function setTtPlaying(on) {
    ttState.classList.toggle('dim', !on);
    ttState.innerHTML = on
      ? `<span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span> playing`
      : 'paused — click the pin again to resume';
  }

  function hideTooltip() {
    tooltip.classList.remove('show', 'faded');
  }

  // Keep the tooltip above whichever on-screen copy of the selected pin is
  // nearest the middle of the screen (follows pans, zooms and wrapping).
  function positionTooltip() {
    if (!activePin || !tooltip.classList.contains('show')) return;
    const cx = innerWidth / 2;
    let best = null, bestD = Infinity;
    pinsLayer.querySelectorAll(`.pin-group[data-id="${CSS.escape(activePin.id)}"] .pin-head`).forEach(h => {
      const r = h.getBoundingClientRect();
      const d = Math.abs(r.left + r.width / 2 - cx);
      if (d < bestD) { bestD = d; best = r; }
    });
    if (best) {
      tooltip.style.left = (best.left + best.width / 2) + 'px';
      tooltip.style.top  = (best.top - 4) + 'px';
    }
    requestAnimationFrame(positionTooltip);
  }

  // ============================================================
  //  Audio crossfade engine
  // ============================================================
  const players = new Map();
  let blockedClip = null;     // clip that autoplay policy refused
  let activePin   = null;     // pin selected by the last click/tap
  let unblockedAt = 0;        // when a gesture last started a blocked clip

  ['pointerdown', 'keydown', 'touchstart'].forEach(ev =>
    window.addEventListener(ev, () => {
      if (blockedClip && activePin && blockedClip.id === 'pin:' + activePin.id) {
        playClip(blockedClip.id, blockedClip.url);
        unblockedAt = performance.now();
      }
      blockedClip = null;
    }, { capture: true, passive: true }));

  function setVolumeOver(p, target, ms) {
    cancelAnimationFrame(p.raf);
    const start = p.current;
    const t0    = performance.now();
    const tick  = now => {
      const k = ms <= 0 ? 1 : Math.min(1, (now - t0) / ms);
      p.current = start + (target - start) * k;
      try { p.audio.volume = Math.max(0, Math.min(1, p.current)); } catch {}
      if (k < 1) {
        p.raf = requestAnimationFrame(tick);
      } else if (target === 0) {
        try { p.audio.pause(); } catch {}
        players.delete(p.id);
      }
    };
    p.raf = requestAnimationFrame(tick);
  }

  function playClip(id, url) {
    if (!url) return;
    if (players.has(id)) {
      const p = players.get(id);
      if (p.paused) resumeClip(p);
      else setVolumeOver(p, 1, T.fadeInSec * 1000);
      return;
    }
    const audio = new Audio(url);
    audio.crossOrigin = 'anonymous';
    audio.preload     = 'auto';
    audio.volume      = 0;
    audio.loop        = false;
    const p = { id, audio, current: 0, target: 1, raf: 0 };
    players.set(id, p);
    // When audio finishes naturally, remove from players so clicking
    // again creates a fresh instance and replays from the start.
    audio.addEventListener('ended', () => players.delete(id));
    audio.play().catch(err => {
      console.warn('audio play failed', id, err);
      players.delete(id);
      // Browsers block audio until the first click/tap/key. Remember the clip
      // so the next gesture starts it if that pin is still selected.
      if (err && err.name === 'NotAllowedError') {
        blockedClip = { id, url };
        ttState.classList.add('dim');
        ttState.textContent = 'click anywhere to enable sound';
      }
    });
    setVolumeOver(p, 1, T.fadeInSec * 1000);
  }

  // Pause keeps the player (and its position) so the same pin can resume it
  function pauseClip(p) {
    cancelAnimationFrame(p.raf);
    try { p.audio.pause(); } catch {}
    p.paused = true;
    setTtPlaying(false);
  }
  function resumeClip(p) {
    p.paused  = false;
    p.current = 0;
    try { p.audio.volume = 0; } catch {}
    p.audio.play().catch(err => console.warn('audio resume failed', p.id, err));
    setVolumeOver(p, 1, T.fadeInSec * 1000);
    setTtPlaying(true);
  }

  function fadeOut(id)  { const p = players.get(id); if (p) setVolumeOver(p, 0, T.fadeOutSec * 1000); }
  function fadeOutAll() { for (const id of players.keys()) fadeOut(id); }

  function stopImmediate(id) {
    const p = players.get(id);
    if (!p) return;
    cancelAnimationFrame(p.raf);
    try { p.audio.pause(); p.audio.currentTime = 0; } catch {}
    players.delete(id);
  }
  function stopAll() { for (const id of [...players.keys()]) stopImmediate(id); }

  // ============================================================
  //  Pin data + render
  // ============================================================
  let pins = [];
  const SVG_NS = 'http://www.w3.org/2000/svg';

  function hexToRgba(hex, a) {
    const m = /^#?([a-f0-9]{6})$/i.exec(hex || '');
    if (!m) return `rgba(232,65,58,${a})`;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  function renderPins() {
    pinsLayer.innerHTML = '';
    TILE_OFFSETS.forEach(off => pins.forEach(realPin => {
      const pin = { ...realPin, x: realPin.x + off };
      const g = document.createElementNS(SVG_NS, 'g');
      g.setAttribute('class', 'pin-group');
      g.dataset.id = pin.id;
      g.dataset.off = String(off);

      const zone = document.createElementNS(SVG_NS, 'circle');
      zone.setAttribute('class', 'pin-zone');
      zone.setAttribute('cx', pin.x);
      zone.setAttribute('cy', pin.y);
      zone.setAttribute('r',  pin.radius || T.defaultRadius);
      g.appendChild(zone);

      const halo = document.createElementNS(SVG_NS, 'circle');
      halo.setAttribute('class', 'pin-halo');
      halo.setAttribute('cx', pin.x);
      halo.setAttribute('cy', pin.y);
      halo.setAttribute('r',  String(T.pinSize * 1.7));
      halo.setAttribute('fill', hexToRgba(T.pinColor, 0.22));
      g.appendChild(halo);

      // Push pin: shadow on the map, steel needle, glossy red head.
      // .pin-pos places it; .pin-dot is free for CSS hover/flash transforms.
      const pos = document.createElementNS(SVG_NS, 'g');
      pos.setAttribute('class', 'pin-pos');
      pos.setAttribute('transform', pinPosTransform(pin.x, pin.y));
      pos.innerHTML = `
        <g class="pin-dot">
          <ellipse class="pin-shadow" cx="13" cy="-9" rx="7.5" ry="4.5" />
          <line class="pin-needle-shadow" x1="0" y1="0" x2="10" y2="-7" />
          <ellipse class="pin-hole" cx="0" cy="0" rx="1.6" ry="1" />
          <line class="pin-needle" x1="0" y1="0" x2="-5" y2="-21" />
          <circle class="pin-head" cx="-6" cy="-26" r="7.5" />
          <ellipse class="pin-gloss" cx="-8.6" cy="-29" rx="2.6" ry="1.6" transform="rotate(-35 -8.6 -29)" />
        </g>`;
      g.appendChild(pos);

      if (pin.country || pin.accent) {
        const label = document.createElementNS(SVG_NS, 'text');
        label.setAttribute('class', 'pin-label');
        label.setAttribute('x', pin.x);
        label.setAttribute('y', pinLabelY(pin.y));
        label.textContent = pin.country || pin.accent;
        g.appendChild(label);
      }

      pinsLayer.appendChild(g);

      g.addEventListener('click', () => {
        if (document.body.classList.contains('add-mode')) return;
        selectPin(realPin);
        panToPin(realPin, off);
      });

      if (isAdmin()) {
        g.addEventListener('pointerdown', e => {
          if (e.button !== 0 || e.pointerType !== 'mouse') return;
          if (document.body.classList.contains('add-mode')) return;
          e.stopPropagation();
          const svgPos = clientToSvgRaw(e.clientX, e.clientY);
          pinDrag = { pin: { ...realPin }, el: g, off, offsetX: svgPos.x - pin.x, offsetY: svgPos.y - pin.y, moved: false };
          mapWrap.setPointerCapture(e.pointerId);
          document.body.classList.add('pin-dragging');
        });
      }
    }));

    updateEmpty();
    updateCounter();
    renderAccentList();
    markActive();
  }

  function updateEmpty() {
    $('#emptyState').style.display = (pins.length === 0 && isAdmin()) ? 'grid' : 'none';
  }

  function updateCounter() {
    const n = pins.filter(p => p.audio).length;
    $('#counter').textContent = n === 1 ? '1 clip loaded' : `${n} clips loaded`;
  }

  async function reloadPins() {
    try {
      pins = await loadPinsFromAPI();
    } catch (e) {
      console.error('Failed to load pins:', e);
      pins = [];
    }
    renderPins();
  }

  // ============================================================
  //  Selection: clicking a pin plays its clip until another pin
  //  or a blank part of the map is clicked
  // ============================================================
  function markActive() {
    pinsLayer.querySelectorAll('.pin-group.is-active').forEach(g => g.classList.remove('is-active'));
    document.querySelectorAll('.accents-list-item.playing').forEach(i => i.classList.remove('playing'));
    if (!activePin) return;
    const sel = `[data-id="${CSS.escape(activePin.id)}"]`;
    pinsLayer.querySelectorAll('.pin-group' + sel).forEach(g => g.classList.add('is-active'));
    document.querySelectorAll('.accents-list-item' + sel).forEach(i => i.classList.add('playing'));
  }

  function selectPin(pin) {
    if (document.body.classList.contains('add-mode')) return;
    const id = 'pin:' + pin.id;
    // Clicking the pin that's already selected pauses / resumes its clip
    // instead of restarting it, so you keep your place in the recording.
    if (activePin && activePin.id === pin.id && pin.audio) {
      if (performance.now() - unblockedAt < 600) return; // this click just unblocked audio
      const p = players.get(id);
      if (p && !p.paused) pauseClip(p);
      else playClip(id, pin.audio);
      return;
    }
    // iOS only plays one audio element at a time — stop immediately on mobile
    // so the new clip isn't cancelled by a concurrent fadeout
    if (isMobile) stopAll();
    else { stopImmediate(id); fadeOutAll(); }
    activePin = pin;
    document.body.classList.add('has-hover');
    markActive();
    showTooltip(pin.country, pin.accent, !!pin.audio);
    requestAnimationFrame(positionTooltip);
    if (pin.audio) playClip(id, pin.audio);
  }

  function clearSelection() {
    if (!activePin) return;
    activePin = null;
    document.body.classList.remove('has-hover');
    markActive();
    hideTooltip();
    if (isMobile) stopAll();
    else fadeOutAll();
  }

  // Clicking blank map (not after a drag, which swallows the click) stops playback
  mapWrap.addEventListener('click', e => {
    if (document.body.classList.contains('add-mode')) return;
    if (e.target.closest('.zoom-ctrl') || e.target.closest('.pin-group')) return;
    if (pinAtClientPoint(e.clientX, e.clientY)) return; // admin pin clicks land here via pointer capture
    clearSelection();
  });

  // ============================================================
  //  Add mode (admin only)
  // ============================================================
  const btnAdd = $('#btnAdd');

  function toggleAddMode(force) {
    if (!isAdmin()) return;
    const on = typeof force === 'boolean' ? force : !document.body.classList.contains('add-mode');
    document.body.classList.toggle('add-mode', on);
    btnAdd.classList.toggle('active', on);
    clearSelection();
  }

  btnAdd.addEventListener('click', () => toggleAddMode());
  $('#emptyAdd').addEventListener('click', () => toggleAddMode(true));

  function clientToSvgRaw(clientX, clientY) {
    const rect = mapZoom.getBoundingClientRect();
    return {
      x: (clientX - rect.left) / rect.width  * MAP_W,
      y: (clientY - rect.top)  / rect.height * MAP_H,
    };
  }
  function clientToSvg(clientX, clientY) {
    const p = clientToSvgRaw(clientX, clientY);
    return { x: wrapX(p.x), y: p.y };
  }

  mapWrap.addEventListener('click', e => {
    if (!document.body.classList.contains('add-mode')) return;
    if (e.target.closest('header') || e.target.closest('footer') || e.target.closest('.modal-veil')) return;
    const { x, y } = clientToSvg(e.clientX, e.clientY);
    if (x < 0 || y < 0 || x > MAP_W || y > MAP_H) return;
    openEditor({
      id      : 'pin_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      x       : Math.round(x),
      y       : Math.round(y),
      country : '',
      accent  : '',
      audio   : '',
      radius  : T.defaultRadius,
    }, true);
  });

  // ============================================================
  //  Pin editor modal (admin only)
  // ============================================================
  const modalVeil = $('#modalVeil');
  const fCountry  = $('#fCountry');
  const fAccent   = $('#fAccent');
  const fAudio    = $('#fAudio');
  const fRadius   = $('#fRadius');
  const fSave     = $('#fSave');
  const fDelete   = $('#fDelete');
  const fSaveErr  = $('#fSaveErr');

  let editorState = null;

  function openEditor(pin, isNew = false) {
    editorState = { item: { ...pin }, isNew };
    $('#modalTitle').textContent = isNew ? 'New accent pin' : 'Edit accent pin';
    $('#modalSub').textContent   = isNew
      ? 'Add a label and a Cloudflare R2 audio URL.'
      : 'Update label, audio URL, or hover-zone size.';
    fCountry.value = pin.country || '';
    fAccent.value  = pin.accent  || '';
    fAudio.value   = pin.audio   || '';
    fRadius.value  = pin.radius  || T.defaultRadius;
    fDelete.style.display = isNew ? 'none' : 'inline-block';
    fSave.disabled   = false;
    fDelete.disabled = false;
    fSaveErr.style.display = 'none';
    modalVeil.classList.add('show');
    setTimeout(() => fCountry.focus(), 50);
  }

  const fStatus = $('#fStatus');
  let saveTimer = null;
  let saveChain = Promise.resolve();

  function readEditor() {
    return {
      ...editorState.item,
      country : fCountry.value.trim(),
      accent  : fAccent.value.trim(),
      audio   : fAudio.value.trim(),
      radius  : parseInt(fRadius.value, 10) || T.defaultRadius,
    };
  }

  // Saves are chained so a new pin is created exactly once, then updated.
  function saveEditor() {
    clearTimeout(saveTimer);
    if (!editorState) return saveChain;
    saveChain = saveChain.then(async () => {
      if (!editorState) return;
      const pin = readEditor();
      if (editorState.isNew && !pin.country && !pin.accent && !pin.audio) return;
      fStatus.textContent = 'saving…';
      fSaveErr.style.display = 'none';
      try {
        if (editorState.isNew) {
          await createPinAPI(pin);
          pins = [...pins, pin];
          editorState.isNew = false;
          $('#modalTitle').textContent = 'Edit accent pin';
          fDelete.style.display = 'inline-block';
        } else {
          await updatePinAPI(pin);
          pins = pins.map(p => p.id === pin.id ? pin : p);
        }
        editorState.item = pin;
        renderPins();
        fStatus.textContent = 'saved ✓';
      } catch (e) {
        fStatus.textContent = '';
        fSaveErr.textContent   = e.message || 'Save failed.';
        fSaveErr.style.display = 'block';
      }
    });
    return saveChain;
  }

  function queueAutosave() {
    if (!editorState) return;
    fStatus.textContent = 'unsaved…';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveEditor, 600);
  }

  [fCountry, fAccent, fAudio, fRadius].forEach(el => el.addEventListener('input', queueAutosave));

  async function closeModal() {
    if (editorState) await saveEditor();
    modalVeil.classList.remove('show');
    editorState = null;
    fStatus.textContent = '';
  }

  // Only a full click that both starts and ends on the backdrop (the map
  // outside the dialog) closes it — dragging a text selection out won't.
  let veilDown = false;
  modalVeil.addEventListener('mousedown', e => { veilDown = e.target === modalVeil; });
  modalVeil.addEventListener('click', e => {
    if (e.target === modalVeil && veilDown) closeModal();
    veilDown = false;
  });
  fSave.addEventListener('click', closeModal);

  fDelete.addEventListener('click', async () => {
    if (!editorState) return;
    fSave.disabled   = true;
    fDelete.disabled = true;
    fSaveErr.style.display = 'none';
    try {
      await deletePinAPI(editorState.item.id);
      pins = pins.filter(p => p.id !== editorState.item.id);
      renderPins();
      editorState = null;
      closeModal();
      reloadPins().catch(() => {}); // background sync
    } catch (e) {
      fSaveErr.textContent   = e.message || 'Delete failed.';
      fSaveErr.style.display = 'block';
      fSave.disabled   = false;
      fDelete.disabled = false;
    }
  });


  // ============================================================
  //  Admin login modal
  // ============================================================
  const adminVeil  = $('#adminVeil');
  const adminPass  = $('#adminPass');
  const adminError = $('#adminError');

  function openAdminModal() {
    adminVeil.classList.add('show');
    adminPass.value = '';
    adminError.style.display = 'none';
    setTimeout(() => adminPass.focus(), 50);
  }

  function closeAdminModal() { adminVeil.classList.remove('show'); }

  $('#adminCancel').addEventListener('click', closeAdminModal);
  adminVeil.addEventListener('click', e => { if (e.target === adminVeil) closeAdminModal(); });

  async function doLogin() {
    const pw = adminPass.value;
    if (!pw) return;
    adminError.style.display  = 'none';
    $('#adminLogin').disabled = true;
    const ok = await verifyToken(pw);
    $('#adminLogin').disabled = false;
    if (ok) {
      setAdminMode(pw);
      closeAdminModal();
      renderPins();       // re-render to attach edit handlers
      updateEmpty();
    } else {
      adminError.style.display = 'block';
      adminPass.select();
    }
  }

  $('#adminLogin').addEventListener('click', doLogin);
  adminPass.addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });

  // Access: ?admin in URL, or Ctrl+Shift+A (pressing it again logs out)
  if (new URLSearchParams(window.location.search).has('admin') && !adminToken) {
    setTimeout(openAdminModal, 300);
  }
  document.addEventListener('keydown', e => {
    if (e.ctrlKey && e.shiftKey && e.key === 'A') {
      e.preventDefault();
      if (isAdmin()) logout();
      else openAdminModal();
    }
  });

  // Logout
  function logout() {
    toggleAddMode(false);   // leave add-pin mode so the cursor resets
    clearAdminMode();
    renderPins();
    updateEmpty();
  }
  $('#btnLogout').addEventListener('click', logout);

  // ============================================================
  //  Global ESC
  // ============================================================
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      toggleAddMode(false);
      closeAdminModal();
    }
  });

  // ============================================================
  //  Drag from accent list onto map (admin only)
  // ============================================================
  //
  mapWrap.addEventListener('dragover', e => {
    if (!isAdmin()) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    mapWrap.classList.add('drop-target');
  });
  mapWrap.addEventListener('dragleave', e => {
    if (!mapWrap.contains(e.relatedTarget)) mapWrap.classList.remove('drop-target');
  });
  mapWrap.addEventListener('drop', e => {
    if (!isAdmin()) return;
    e.preventDefault();
    mapWrap.classList.remove('drop-target');
    const id = e.dataTransfer.getData('text/pin-id');
    if (!id) return;
    const pin = pins.find(p => p.id === id);
    if (!pin) return;
    const { x, y } = clientToSvg(e.clientX, e.clientY);
    if (x < 0 || y < 0 || x > MAP_W || y > MAP_H) return;
    const updated = { ...pin, x: Math.round(x), y: Math.round(y) };
    pins = pins.map(p => p.id === id ? updated : p);
    renderPins();
    updatePinAPI(updated).catch(err => console.error('drop save failed', err));
  });

  // Export: download current pins as accents.json
  const btnExport = $('#btnExportPins');
  if (btnExport) {
    btnExport.addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(pins, null, 2)], { type: 'application/json' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href = url; a.download = 'accents.json'; a.click();
      URL.revokeObjectURL(url);
    });
  }

  // Import: restore pins from a JSON backup file
  const fileImport = $('#fileImportPins');
  if (fileImport) {
    fileImport.addEventListener('change', async e => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const text     = await file.text();
        const imported = JSON.parse(text);
        if (!Array.isArray(imported)) throw new Error('File must be a JSON array of pins.');
        if (!confirm(`Replace all ${pins.length} current pins with ${imported.length} pins from this file?\n\nThe current state will be backed up automatically.`)) return;
        await replacePinsAPI(imported);
        pins = imported;
        renderPins();
      } catch (err) {
        alert('Import failed: ' + err.message);
      } finally {
        e.target.value = '';
      }
    });
  }

  // ============================================================
  //  Apply display config
  // ============================================================
  document.body.classList.toggle('show-zones',  !!T.showZones);
  document.body.classList.toggle('show-labels', !!T.showLabels);

  // ============================================================
  //  Boot: verify stored session, then load pins
  // ============================================================
  async function boot() {
    if (adminToken) {
      const ok = await verifyToken(adminToken);
      if (ok) document.body.classList.add('is-admin');
      else    clearAdminMode();
    }
    await reloadPins();
  }

  boot();

  // ============================================================
  //  Bottom-left accent list
  // ============================================================
  const accentsItems = $('#accentsItems');

  // Slide the clicked copy of a pin to the centre of the screen, keeping the
  // current zoom. Wrapping is held off during the animation so it doesn't
  // slide across a whole map width, then re-applied (invisibly) at the end.
  let panTimer = null;
  function panToPin(pin, off = 0) {
    const s = fitScale() * ZOOM.level;
    ZOOM.tx = mapWrap.clientWidth  / 2 - (pin.x + off) * s;
    ZOOM.ty = mapWrap.clientHeight / 2 - pin.y * s;
    mapZoom.classList.add('animating');
    applyTransform({ noWrap: true });
    clearTimeout(panTimer);
    panTimer = setTimeout(() => {
      mapZoom.classList.remove('animating');
      applyTransform();
    }, 240);
  }

  function centerOnPin(pin) {
    const f = fitScale();
    const targetLevel = Math.min(ZOOM.max, Math.max(3, ZOOM.level));
    const s = f * targetLevel;
    ZOOM.level = targetLevel;
    ZOOM.tx = mapWrap.clientWidth  / 2 - pin.x * s;
    ZOOM.ty = mapWrap.clientHeight / 2 - pin.y * s;
    mapZoom.classList.add('animating');
    applyTransform();
    setTimeout(() => mapZoom.classList.remove('animating'), 240);
  }

  function renderAccentList() {
    if (!accentsItems) return;
    const sorted = [...pins]
      .filter(p => p.accent || p.country)
      .sort((a, b) => (a.accent || a.country || '').localeCompare(b.accent || b.country || ''));
    accentsItems.innerHTML = '';
    if (sorted.length === 0) {
      accentsItems.innerHTML = '<div class="ali-empty">no accents yet</div>';
      return;
    }
    sorted.forEach(pin => {
      const item = document.createElement('div');
      item.className = 'accents-list-item';
      item.dataset.id = pin.id;
      item.innerHTML =
        `<span class="ali-pin"></span>` +
        `<div class="ali-text">` +
          `<span class="ali-accent">${pin.accent || '(unnamed)'}</span>` +
          (pin.country ? `<span class="ali-country">${pin.country}</span>` : '') +
        `</div>`;

      item.addEventListener('click', () => {
        selectPin(pin);
        centerOnPin(pin);
      });

      if (isAdmin()) {
        item.draggable = true;
        item.addEventListener('dragstart', e => {
          e.dataTransfer.setData('text/pin-id', pin.id);
          e.dataTransfer.effectAllowed = 'move';
          setTimeout(() => item.classList.add('dragging'), 0);
        });
        item.addEventListener('dragend', () => item.classList.remove('dragging'));
      }

      accentsItems.appendChild(item);
    });
  }

  // ============================================================
  //  Sequential pin flash — first at 2 s, then every 30 s
  // ============================================================
  function flashAllSequentially() {
    pins.forEach((pin, i) => {
      setTimeout(() => {
        const dots = pinsLayer.querySelectorAll(`.pin-group[data-id="${CSS.escape(pin.id)}"] .pin-dot`);
        dots.forEach(dot => dot.classList.add('flashing'));
        setTimeout(() => dots.forEach(dot => dot.classList.remove('flashing')), 500);
      }, i * 180);
    });
  }
  setTimeout(() => {
    flashAllSequentially();
    setInterval(flashAllSequentially, 20000);
  }, 2000);
})();
