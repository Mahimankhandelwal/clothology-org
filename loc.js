/* clothology.org team pages: location must be ON.
   Loaded first on every page (home, /scan/, /stock/, /stock/labels.html) with <script src="/loc.js"></script>.
   What it does:
   1. Asks the phone or computer for its location. Until location is allowed and switched on, a full-screen
      notice covers the page and keys from a handheld scanner are not passed to the page.
   2. Keeps the latest position (refreshed about every 45 seconds while the page is on screen).
   3. Adds that position as "gps" to every request the page sends to the Google Sheet connector, so the
      connector can save where a scan was made. A connector that does not know "gps" simply ignores it.
      (The name is "gps" because the pages already use "loc" and "location" for other things.)
   A web page cannot tell whether Bluetooth is switched on, so nothing here checks Bluetooth.
   No business data is in this file. */
(function () {
  'use strict';
  if (window.TeamLoc) return;

  var geo = navigator.geolocation;
  var last = null;            // { lat, lng, acc, at } of the newest fix
  var isOpen = false;         // true while the page may be used
  var reason = 'checking';    // checking | prompt | denied | unavailable | unsupported
  var noFix = '';             // why there is no position although location is allowed
  var overlay = null, showTimer = null, pollTimer = null, busy = false, busyTimer = null, seq = 0;
  var listeners = [];

  function now() { return Date.now(); }
  function emit() { for (var i = 0; i < listeners.length; i++) { try { listeners[i](state()); } catch (e) {} } }
  function state() { return { open: isOpen, reason: isOpen ? '' : reason, gps: snapshot() }; }

  // what goes to the sheet connector with each request
  function snapshot() {
    if (!last) return { none: isOpen ? (noFix || 'no fix yet') : reason };
    return { lat: Math.round(last.lat * 1e6) / 1e6, lng: Math.round(last.lng * 1e6) / 1e6,
             acc: Math.round(last.acc), age: Math.max(0, Math.round((now() - last.at) / 1000)) };
  }

  /* ---------- the notice that covers the page ---------- */
  var TEXT = {
    prompt: { h: 'Turn on location',
              p: 'CLOTHOLOGY team pages open only when location is on. When the phone asks, tap Allow.',
              steps: [], btn: 'Turn on location' },
    denied: { h: 'Location is blocked',
              p: 'This phone or computer is not sharing its location with clothology.org. Allow it, then tap Check again.',
              steps: ['Android (Chrome): tap the icon at the left of the address bar, then Permissions, then Location, then Allow.',
                      'iPhone (Safari): tap the button at the left of the address bar, then Website Settings, then Location, then Allow.',
                      'Computer (Chrome): click the icon at the left of the address bar and set Location to Allow.',
                      'Also check that Location is switched on in the phone settings.'],
              btn: 'Check again' },
    unavailable: { h: 'Location is switched off',
                   p: 'The phone could not find where it is. Switch on Location in the phone settings, then tap Check again.',
                   steps: ['Android: swipe down from the top of the screen and tap Location.',
                           'iPhone: Settings, then Privacy & Security, then Location Services, then On.',
                           'Mac computer: System Settings, then Privacy & Security, then Location Services, then switch on Google Chrome.'],
                   btn: 'Check again' },
    unsupported: { h: 'Open in Chrome or Safari',
                   p: 'This browser cannot share location. Open clothology.org in Chrome on Android or in Safari on iPhone.',
                   steps: [], btn: 'Check again' }
  };

  // The pages' own dialogs would sit above an ordinary notice, so while location is off they wait.
  var DP = window.HTMLDialogElement && window.HTMLDialogElement.prototype;
  var realShowModal = DP && typeof DP.showModal === 'function' ? DP.showModal : null;
  var held = [], raising = false;
  if (realShowModal) {
    DP.showModal = function () {
      if (!isOpen && this !== overlay) { if (held.indexOf(this) < 0) held.push(this); return; }
      return realShowModal.apply(this, arguments);
    };
  }
  function raise() {
    if (!realShowModal || !overlay) return;
    if (overlay.open) return;
    raising = true;
    try { realShowModal.call(overlay); } catch (e) {}
    raising = false;
  }
  function release() {
    var h = held; held = [];
    for (var i = 0; i < h.length; i++) { try { if (h[i].isConnected && !h[i].open) realShowModal.call(h[i]); } catch (e) {} }
  }

  function el(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text) e.textContent = text; return e; }

  function draw() {
    var t = TEXT[reason] || TEXT.prompt;
    if (!overlay) {
      var css = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483647;background:#FBF6F2;color:#231F20;' +
        'display:flex;align-items:center;justify-content:center;padding:24px;overflow:auto;box-sizing:border-box;' +
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;-webkit-text-size-adjust:100%';
      // a real dialog goes above everything on the page, also above the page's own dialogs
      overlay = el(realShowModal ? 'dialog' : 'div', css + (realShowModal ? ';width:100%;height:100%;max-width:none;max-height:none;margin:0;border:0;border-radius:0;box-shadow:none;outline:0' : ''));
      overlay.id = 'teamloc-gate';
      overlay.setAttribute('role', 'alertdialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', 'teamloc-h');
      overlay.addEventListener('cancel', function (e) { e.preventDefault(); });                 // Esc does not close it
      overlay.addEventListener('close', function () { if (!isOpen && overlay && !raising) setTimeout(function () { if (!isOpen && overlay && !overlay.open) raise(); }, 0); });   // and if it is closed anyway, it comes back
      (document.body || document.documentElement).appendChild(overlay);
    }
    raise();
    overlay.textContent = '';
    var box = el('div', 'width:100%;max-width:440px;margin:auto;text-align:center');
    var mark = el('div', 'width:76px;height:76px;border-radius:22px;background:#F4D3C5;margin:0 auto 18px;display:flex;align-items:center;justify-content:center');
    mark.innerHTML = '<svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="#231F20" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.6"/></svg>';
    var h = el('div', 'font-size:24px;font-weight:700;line-height:1.25;margin:0 0 10px', t.h); h.id = 'teamloc-h';
    var p = el('div', 'font-size:17px;line-height:1.5;margin:0 0 18px', t.p);
    box.appendChild(mark); box.appendChild(h); box.appendChild(p);
    if (t.steps.length) {
      var list = el('div', 'text-align:left;background:#fff;border:1px solid #e6d9d2;border-radius:16px;padding:14px 16px;margin:0 0 18px');
      for (var i = 0; i < t.steps.length; i++) list.appendChild(el('div', 'font-size:15px;line-height:1.5;padding:5px 0', t.steps[i]));
      box.appendChild(list);
    }
    var b = el('button', 'display:block;width:100%;min-height:54px;border:0;border-radius:14px;background:#231F20;color:#fff;' +
      'font-size:18px;font-weight:700;padding:14px 18px;cursor:pointer', busy ? 'Checking...' : t.btn);
    b.type = 'button'; b.id = 'teamloc-btn'; b.disabled = busy;
    b.addEventListener('click', function () { check(); });
    box.appendChild(b);
    box.appendChild(el('div', 'font-size:13px;line-height:1.5;color:#6b6163;margin-top:16px', 'Your location is sent with every scan you make on this page.'));
    overlay.appendChild(box);
    try { document.documentElement.style.overflow = 'hidden'; b.focus({ preventScroll: true }); } catch (e) {}
  }

  // "Checking..." on the button never lasts more than 4 seconds, so the button can always be pressed again
  function setBusy(v) {
    busy = v; clearTimeout(busyTimer); busyTimer = null;
    if (v) busyTimer = setTimeout(function () { busy = false; busyTimer = null; if (overlay) draw(); }, 4000);
  }
  function close(why) {
    clearTimeout(showTimer); showTimer = null;
    reason = why; isOpen = false; setBusy(false);
    draw(); emit();
  }
  function startPoll() { if (!pollTimer) pollTimer = setInterval(function () { if (!document.hidden) refresh(); }, 45000); }
  function open(why) {
    clearTimeout(showTimer); showTimer = null;
    noFix = why || ''; setBusy(false); isOpen = true;
    if (overlay) { var o = overlay; overlay = null; try { if (o.open) o.close(); } catch (e) {} try { o.parentNode.removeChild(o); } catch (e) {} try { document.documentElement.style.overflow = ''; } catch (e) {} }
    release(); startPoll(); emit();
  }

  // while the notice is up, keys (a handheld scanner types like a keyboard) do not reach the page
  function blockKeys(e) {
    if (isOpen || !overlay) return;
    e.stopImmediatePropagation();                       // the page under the notice never sees the key
    if (overlay.contains(e.target) && (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab')) return;   // the notice's own button still works
    e.preventDefault();
  }
  ['keydown', 'keypress', 'keyup', 'paste'].forEach(function (n) { window.addEventListener(n, blockKeys, true); });

  /* ---------- asking for the position ---------- */
  function got(pos) {
    var c = pos && pos.coords;
    if (!c || typeof c.latitude !== 'number') return;
    last = { lat: c.latitude, lng: c.longitude, acc: c.accuracy || 0, at: now() };
    open('');
  }
  function ask(high, ok, fail) {
    try { geo.getCurrentPosition(ok, fail, { enableHighAccuracy: high, timeout: high ? 15000 : 20000, maximumAge: high ? 20000 : 600000 }); }
    catch (e) { fail({ code: 2 }); }
  }
  // the first check, and every "Check again": precise position first, then the rough one
  function check() {
    if (!geo) { close('unsupported'); return; }
    var my = ++seq;                                     // only the newest check may close the page
    setBusy(true);
    if (overlay) draw();
    ask(true, got, function (e1) {
      if (my !== seq) return;
      if (e1 && e1.code === 1) { close('denied'); return; }
      ask(false, got, function (e2) {
        if (my !== seq) return;
        if (e2 && e2.code === 1) { close('denied'); return; }
        if (e2 && e2.code === 2) { close('unavailable'); return; }
        open('location is on but the phone gave no position');   // timed out: allowed and on, no fix yet
      });
    });
  }
  // the quiet refresh while the page is in use
  function refresh() {
    if (!geo || busy || !isOpen) return;
    var my = ++seq;
    ask(true, got, function (e) {
      if (my !== seq) return;
      if (e && e.code === 1) { close('denied'); return; }
      if (e && e.code === 2) ask(false, got, function (e2) {
        if (my !== seq) return;
        if (e2 && e2.code === 1) close('denied'); else if (e2 && e2.code === 2) close('unavailable');
      });
    });
  }

  function start() {
    if (!geo) { close('unsupported'); return; }
    var q = null;
    try { q = navigator.permissions && navigator.permissions.query ? navigator.permissions.query({ name: 'geolocation' }) : null; } catch (e) { q = null; }
    var begin = function (st) {
      if (st === 'granted') { isOpen = true; noFix = 'no fix yet'; release(); startPoll(); emit(); check(); return; }   // already allowed: no notice unless the check fails
      if (st === 'denied') { close('denied'); return; }
      reason = 'prompt';
      showTimer = setTimeout(function () { if (!isOpen) { draw(); emit(); } }, 350);   // short wait, so an allowed phone never sees a flash
      check();
    };
    if (!q || !q.then) { begin('prompt'); return; }
    q.then(function (ps) {
      begin(ps.state);
      try { ps.onchange = function () { if (ps.state === 'granted') { if (!isOpen) check(); } else if (ps.state === 'denied') close('denied'); }; } catch (e) {}
    }, function () { begin('prompt'); });
  }

  document.addEventListener('visibilitychange', function () { if (!document.hidden) { if (isOpen) refresh(); else if (reason !== 'checking') check(); } });

  /* ---------- add the position to every request to the sheet connector ---------- */
  var realFetch = window.fetch;
  if (realFetch) {
    window.fetch = function (input, init) {
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || '';
        if (init && typeof init.body === 'string' && String(init.method || '').toUpperCase() === 'POST' &&
            /^https:\/\/script\.google\.com\/macros\/s\//.test(url)) {
          var b = JSON.parse(init.body);
          if (b && typeof b === 'object' && !Array.isArray(b) && b.gps === undefined) {
            b.gps = snapshot();
            var copy = {}; for (var k in init) copy[k] = init[k];
            copy.body = JSON.stringify(b); init = copy;
          }
        }
      } catch (e) {}
      return realFetch.call(window, input, init);
    };
  }

  window.TeamLoc = {
    get: snapshot,                                   // { lat, lng, acc, age } or { none: '...' }
    isOpen: function () { return isOpen; },
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); },
    check: function () { check(); }
  };

  start();
})();
