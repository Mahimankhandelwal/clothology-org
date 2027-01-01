/* Shared by the stock scan page and the label page: the label code, the sheet link, small helpers. */
var Stock = (function () {
  'use strict';

  // The Google Sheet connector address. Filled in when the page is set up.
  var BAKED_API = 'https://script.google.com/macros/s/AKfycbym6dBOdWs_eefz0_HR9hACxgQkRYn2gwJ_L7OXbfakrxNiNqJA1ttj0hrDaX7nzALpGw/exec';
  var PREFIX = 'CL1', BPREFIX = 'CB1';     // packet label, sealed bundle label
  var startBatch = '', startBundle = '';   // a batch number and a bundle number carried in the link, for the label page
  var LS = { api: 'stock.api', key: 'stock.key', name: 'stock.name', master: 'stock.master' };

  function get(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function readJSON(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }

  // settings carried in the link: #api=<connector address>&k=<team code>
  function readHash() {
    var h = location.hash.replace(/^#/, '');
    if (!h) return false;
    var p = new URLSearchParams(h), api = p.get('api'), k = p.get('k'), bt = p.get('batch'), changed = false;
    if (bt && /^B?\d{7,10}$/i.test(bt)) startBatch = bt.toUpperCase();
    var bd = p.get('bundle'); if (bd && /^9\d{7}$/.test(bd)) startBundle = bd;
    if (api && /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(api)) { set(LS.api, api); changed = true; }
    if (k) { set(LS.key, k); changed = true; }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    return changed;
  }
  readHash();
  // the team link opened while the page is already open: take the new settings and start again
  window.addEventListener('hashchange', function () {
    var before = [startBatch, startBundle]; startBatch = ''; startBundle = '';
    if (readHash()) { location.reload(); return; }
    // a label link opened while the label page is already open: hand the numbers to the page
    if (startBatch || startBundle) { try { window.dispatchEvent(new CustomEvent('stockbatch', { detail: { batch: startBatch, bundle: startBundle } })); } catch (e) {} }
    else { startBatch = before[0]; startBundle = before[1]; }
  });

  function apiUrl() {
    if (/^https:\/\/script\.google\.com\/macros\/s\//.test(BAKED_API)) return BAKED_API;
    return get(LS.api);
  }
  function post(body, ms) {
    var url = apiUrl();
    if (!url) return Promise.reject(new Error('NO_API'));
    body.key = get(LS.key);
    var ctl = ('AbortController' in window) ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, ms || 30000);
    return fetch(url, { method: 'POST', body: JSON.stringify(body), redirect: 'follow', signal: ctl ? ctl.signal : undefined })
      .then(function (res) { return res.json(); })
      .finally(function () { clearTimeout(timer); });
  }

  /* ---------- the label code ----------
     CL1|packet no|design code|colour|collection|supplier code|buy date code
     The design code has no range prefix (PDC, QPDC, DPDC) and no size; only single size adds "-S".
     The supplier is only a code (V03) and the buy date is a 3-letter code, so nobody reading the
     label with an ordinary phone camera can tell who the supplier is or when the lot was bought. */
  function checkDigit(digits) {
    var sum = 0, dbl = true;
    for (var i = digits.length - 1; i >= 0; i--) {
      var n = digits.charCodeAt(i) - 48;
      if (dbl) { n *= 2; if (n > 9) n -= 9; }
      sum += n; dbl = !dbl;
    }
    return String((10 - (sum % 10)) % 10);
  }
  function validPacket(p) { return /^\d{7,10}$/.test(p) && checkDigit(p.slice(0, -1)) === p.slice(-1); }
  // a bundle number is 8 digits and starts with 9; a packet number is 7 digits
  function validBundle(p) { return /^9\d{7}$/.test(p) && checkDigit(p.slice(0, -1)) === p.slice(-1); }
  var DAY0 = Date.UTC(2020, 0, 1);
  function dateCode(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return '000';
    var days = Math.round((Date.UTC(+m[1], +m[2] - 1, +m[3]) - DAY0) / 864e5);
    if (days < 1 || days > 46655) return '000';
    return ('00' + days.toString(36).toUpperCase()).slice(-3);
  }
  function dateFromCode(c) {
    if (!/^[0-9A-Z]{3}$/.test(c || '') || c === '000') return '';
    var d = new Date(DAY0 + parseInt(c, 36) * 864e5);
    return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
  }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function niceDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? m[3] + '-' + MON[+m[2] - 1] + '-' + m[1] : '';
  }
  function shortCollection(name) { return String(name || '').replace(/^The\s+/i, '').replace(/\s+Collection$/i, '').trim(); }
  function field(s) { return String(s || '').replace(/[|\r\n\t]+/g, ' ').replace(/[^\x20-\x7E]/g, '').trim(); }
  // PDC-297 -> 297, SINGLE-PDC-434 -> 434-S, MK-44 -> MK-44 (MK is its own design series, not a size of PDC)
  var SIZE_PREFIX = /^(PDC|QPDC|DPDC)-/;
  function labelCode(sku) {
    var t = String(sku || '').trim().toUpperCase(), single = /^SINGLE-/.test(t);
    t = t.replace(/^SINGLE-/, '').replace(SIZE_PREFIX, '');
    return { design: t, single: single, text: t + (single ? '-S' : '') };
  }
  function designCode(sku) { return labelCode(sku).design; }

  function encode(o) {
    return [PREFIX, o.packet, field(labelCode(o.sku).text), field(o.colour), field(shortCollection(o.collection)), field(o.supplier), dateCode(o.buyDate)].join('|');
  }
  // A sealed bundle label: CB1|bundle no|design code|colour|collection|supplier code|buy date code|pieces
  function encodeBundle(o) {
    return [BPREFIX, o.bundle, field(labelCode(o.sku).text), field(o.colour), field(shortCollection(o.collection)), field(o.supplier), dateCode(o.buyDate), String(o.qty)].join('|');
  }
  function decode(text) {
    var f = String(text || '').trim().split('|'), bundle = f[0] === BPREFIX;
    if (bundle) { if (f.length < 8 || !validBundle(f[1]) || !(parseInt(f[7], 10) >= 2)) return null; }
    else if (f[0] !== PREFIX || f.length < 7 || !validPacket(f[1])) return null;
    var single = /-S$/.test(f[2]);
    return { packet: f[1], bundle: bundle, qty: bundle ? parseInt(f[7], 10) : 1, code: f[2], design: f[2].replace(/-S$/, ''), single: single,
             colour: f[3], collection: f[4], supplier: f[5], buyDate: dateFromCode(f[6]) };
  }

  /* ---------- a device the sheet does not know yet ----------
     Shows a box where the person types the team code once. It is kept on this device only. */
  function askTeamCode(box) {
    var had = !!get(LS.key);
    box.textContent = ''; box.className = 'banner show';
    var p = document.createElement('div');
    p.textContent = had ? 'The team code saved on this phone or computer is not right. Type it again.'
                        : 'This phone or computer is not allowed yet. Type the team code once to start.';
    var form = document.createElement('form'); form.autocomplete = 'off'; form.style.cssText = 'display:flex;gap:8px;margin-top:10px';
    var inp = document.createElement('input'); inp.type = 'text'; inp.placeholder = 'Team code'; inp.setAttribute('aria-label', 'Team code');
    inp.setAttribute('autocapitalize', 'characters'); inp.setAttribute('autocorrect', 'off'); inp.autocomplete = 'off'; inp.spellcheck = false;
    inp.style.cssText = 'flex:1;min-width:0;font-size:17px;padding:10px 12px;border-radius:10px;border:1px solid #d9a9a4;background:#fff;color:#16202e;text-transform:uppercase';
    var btn = document.createElement('button'); btn.type = 'submit'; btn.textContent = 'Save';
    btn.style.cssText = 'font-size:16px;font-weight:700;padding:10px 18px;border-radius:10px;border:0;background:#b3261e;color:#fff';
    form.appendChild(inp); form.appendChild(btn);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var v = inp.value.replace(/\s+/g, '').toUpperCase();
      if (!v) return;
      set(LS.key, v); location.reload();
    });
    box.appendChild(p); box.appendChild(form);
  }

  /* ---------- master data (products, suppliers, locations), kept on the device for quick use ---------- */
  var master = readJSON(LS.master, null);
  function loadMaster() {
    return post({ action: 'master' }, 45000).then(function (r) {
      if (r && r.ok) { master = r; set(LS.master, JSON.stringify(r)); }
      return r;
    });
  }
  function getMaster() { return master; }
  function supplierName(code) {
    var list = (master && master.suppliers) || [];
    for (var i = 0; i < list.length; i++) if (list[i][0] === code) return list[i][1];
    return '';
  }
  // accepts P297, PDC-297, pdc 297
  function findProduct(q) {
    q = String(q || '').trim().toUpperCase().replace(/\s+/g, '-');
    var list = (master && master.products) || [];
    for (var i = 0; i < list.length; i++) if (list[i][1].toUpperCase() === q || list[i][0].toUpperCase() === q) return productObj(list[i]);
    return null;
  }
  function productObj(p) { return { pid: p[0], sku: p[1], size: p[2], design: p[3], colour: p[4], collection: p[5] }; }
  function searchProducts(q, limit) {
    q = String(q || '').trim().toUpperCase().replace(/\s+/g, '-');
    var list = (master && master.products) || [], exact = [], starts = [], has = [];
    if (!q) return [];
    for (var i = 0; i < list.length; i++) {
      var pid = list[i][0].toUpperCase(), sku = list[i][1].toUpperCase();
      if (pid === q || sku === q) exact.push(list[i]);
      else if (pid.indexOf(q) === 0 || sku.indexOf(q) === 0) starts.push(list[i]);
      else if (sku.indexOf(q) >= 0) has.push(list[i]);
      if (exact.length + starts.length >= 60) break;
    }
    return exact.concat(starts, has).slice(0, limit || 8).map(productObj);
  }

  return { LS: LS, get: get, set: set, readJSON: readJSON, apiUrl: apiUrl, post: post, startBatch: startBatch, startBundle: startBundle,
           checkDigit: checkDigit, validPacket: validPacket, validBundle: validBundle, encodeBundle: encodeBundle, dateCode: dateCode, dateFromCode: dateFromCode, niceDate: niceDate,
           shortCollection: shortCollection, labelCode: labelCode, designCode: designCode, encode: encode, decode: decode,
           askTeamCode: askTeamCode, loadMaster: loadMaster, getMaster: getMaster, supplierName: supplierName, findProduct: findProduct, searchProducts: searchProducts };
})();
