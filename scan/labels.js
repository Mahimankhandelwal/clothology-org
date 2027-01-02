/* Reads marketplace shipping-label PDFs inside the page (no upload anywhere).
   Needs pdf.min.js (pdfjsLib) and a barcode detector with a detect(canvas) method.
   LabelReader.parse(arrayBuffer, fileName, detector) -> Promise<{ parcels, skipped, problems }>
   Same rules as the Python reader used for the first loads (scripts/parse_labels.py).
   Formats: Flipkart, Myntra, Meesho, Snapdeal, Vaaree, and Amazon "Label + Invoice" files. */
(function () {
  'use strict';

  var SELLERS = { '08HECPK1420P1ZB': 'Pooja Dyechem', '08MDVPK1942F1ZZ': 'Clothoro Home Solutions' };
  var MEESHO_COURIERS = [['valmo', 'Valmo'], ['delhivery', 'Delhivery'], ['shadowfax', 'Shadowfax'],
                         ['xpress', 'Xpress Bees'], ['ecom', 'Ecom Express'], ['ekart', 'Ekart'], ['dtdc', 'DTDC']];

  function sellerOf(text) { for (var g in SELLERS) if (text.indexOf(g) >= 0) return SELLERS[g]; return ''; }

  // ---- text of one page as positioned runs, words and lines
  function runsOf(tc, pageHeight) {
    var runs = [];
    tc.items.forEach(function (it) {
      if (!it.str || !it.str.trim()) return;
      var h = it.height || Math.abs(it.transform[3]) || 8;
      runs.push({ s: it.str, x: it.transform[4], top: pageHeight - it.transform[5] - h, w: it.width || 0, h: h });
    });
    return runs;
  }
  function wordsOf(runs) {
    var words = [];
    runs.forEach(function (r) {
      var re = /\S+/g, m, n = r.s.length || 1;
      while ((m = re.exec(r.s))) words.push({ text: m[0], x0: r.x + r.w * (m.index / n), x1: r.x + r.w * ((m.index + m[0].length) / n), top: r.top, bottom: r.top + r.h, h: r.h });
    });
    return words;
  }
  function linesOf(words) {
    var sorted = words.slice().sort(function (a, b) { return (a.top - b.top) || (a.x0 - b.x0); });
    var lines = [], cur = null;
    sorted.forEach(function (w) {
      if (!cur || Math.abs(w.top - cur.top) > 3) { cur = { top: w.top, words: [] }; lines.push(cur); }
      cur.words.push(w);
    });
    lines.forEach(function (l) {
      l.words.sort(function (a, b) { return a.x0 - b.x0; });
      var s = '';
      l.words.forEach(function (w, i) {
        if (i) { var gap = w.x0 - l.words[i - 1].x1; s += gap > Math.max(0.8, w.h * 0.12) ? ' ' : ''; }
        s += w.text;
      });
      l.text = s;
    });
    return lines;
  }

  // ---- barcodes of one page, top to bottom
  function codesOf(found) {
    var list = (found || []).map(function (b) {
      var bb = b.boundingBox || { x: 0, y: 0 };
      return { f: b.format, t: String(b.rawValue || ''), y: bb.y || 0, x: bb.x || 0 };
    }).sort(function (a, b) { return (a.y - b.y) || (a.x - b.x); });
    var c128 = [], qr = [];
    list.forEach(function (b) {
      if (b.f === 'code_128' && b.t && c128.indexOf(b.t) < 0) c128.push(b.t);
      if (b.f === 'qr_code' && b.t && b.t.length < 40) qr.push(b.t);
    });
    return { c128: c128, qr: qr };
  }

  // ---- one reader per label format
  function parseFlipkart(text, codes) {
    var first = text.split('\n')[0], courier;
    if (first.indexOf('E-Kart') >= 0 || first.indexOf('Ekart') >= 0) courier = 'E-Kart Logistics';
    else if (first.indexOf('hadowfax') >= 0) courier = 'Shadowfax';
    else courier = first.replace(/^STD\s+|\s+E$/g, '').trim();
    var order = /\b(OD\d{12,})\b/.exec(text);
    // The AWB is printed a few lines after "AWB No." (a hub code sits in between), and it is also a barcode on the label.
    var awb = '', at = text.search(/AWB\s*No\./);
    if (at >= 0) {
      var toks = text.slice(at).replace(/^AWB\s*No\./, '').split(/\s+/).slice(0, 14), t;
      for (t = 0; t < toks.length && !awb; t++) if (codes.c128.indexOf(toks[t]) >= 0) awb = toks[t];
      for (t = 0; t < toks.length && !awb; t++) if (/^[A-Z]{2,5}\d{8,}[A-Z]{0,4}$/.test(toks[t])) awb = toks[t];
    }
    if (!awb) awb = codes.c128[0] || '';
    var items = [], lines = text.split('\n'), s = -1;
    for (var i = 0; i < lines.length; i++) if (lines[i].trim().indexOf('SKU ID') === 0) { s = i; break; }
    if (s >= 0) {
      for (var j = s + 1; j < lines.length; j++) {
        var l = lines[j].trim();
        if (awb && l.indexOf(awb) === 0) break;
        var m = /^(\d{1,2})\s*([A-Za-z][^|]*?)\s*\|\s*(.*)$/.exec(l);
        if (m) { var q = /(\d+)$/.exec(m[3]); items.push([m[2].trim(), q ? parseInt(q[1], 10) : null]); }
      }
    }
    var warn = [];
    if (codes.c128.length && awb && codes.c128.indexOf(awb) < 0) warn.push('AWB text ' + awb + ' not in barcodes ' + codes.c128.join(','));
    var alt = codes.c128.filter(function (c) { return c !== awb; });
    return { marketplace: 'Flipkart', courier: courier, awb: awb, order: order ? order[1] : '', items: items, warn: warn, alt: alt[0] || '' };
  }
  function parseMyntra(text, codes) {
    var first = (text.split('\n')[0] || '').trim().split(/\s+/)[0] || '';
    // A Myntra label sent by Shadowfax carries two barcodes: the Myntra number (MYS...) on top and the Shadowfax number (SF...) below.
    var my = codes.c128.filter(function (c) { return /^MY[A-Z]/.test(c); });
    var awb = my[0] || codes.c128[0] || '', courier;
    var other = codes.c128.filter(function (c) { return c !== awb; });
    if (/^shadowfax/i.test(first)) courier = 'Shadowfax';
    else if (awb.indexOf('MYE') === 0) courier = 'Mye ekart';
    else if (awb.indexOf('MYS') === 0) courier = 'Mys ekart';
    else courier = first;
    var items = [], re = /\[([^\]]+)\]/g, m;
    while ((m = re.exec(text))) items.push([m[1].replace(/\s+/g, ' ').trim().replace(/\s+-\s+\S+\s*$/, ''), 1]);
    var warn = (codes.c128.length === 1 || codes.c128.length === 2) ? [] : ['expected 1 or 2 Code128, got ' + codes.c128.join(',')];
    return { marketplace: 'Myntra', courier: courier, awb: awb, order: '', items: items, warn: warn, alt: other[0] || '' };
  }
  function parseVaaree(text, codes) {
    var courier = /Courier Name:\s*(.+)/.exec(text), awb = /Courier AWB No:\s*(\S+)/.exec(text), order = /Order ID:\s*(\S+)/.exec(text);
    var items = [];
    text.split('\n').forEach(function (l) {
      var m = /^(\S+)\s+(\d+)\s+[\d.]+\s+grams\b/.exec(l.trim());
      if (m) items.push([m[1], parseInt(m[2], 10)]);
    });
    var a = awb ? awb[1] : '', warn = [];
    if (codes.c128.length && codes.c128.indexOf(a) < 0) warn.push('AWB text ' + a + ' not in barcodes ' + codes.c128.join(','));
    return { marketplace: 'Vaaree', courier: courier ? courier[1].trim() : '', awb: a, order: order ? order[1] : '', items: items, warn: warn, alt: '' };
  }
  function parseMeesho(words, text, codes) {
    var head = text.split('Product Details')[0].toLowerCase(), courier = '';
    for (var k = 0; k < MEESHO_COURIERS.length; k++) if (head.indexOf(MEESHO_COURIERS[k][0]) >= 0) { courier = MEESHO_COURIERS[k][1]; break; }
    var inText = codes.c128.filter(function (c) { return text.indexOf(c) >= 0; });
    var awb = inText[0] || codes.c128[0] || '', warn = [];
    if (awb && text.indexOf(awb) < 0) warn.push('barcode ' + awb + ' not found in text');
    var hdr = null;
    for (var i = 0; i < words.length && !hdr; i++) {
      var w = words[i];
      if (w.text !== 'SKU') continue;
      var same = words.filter(function (x) { return Math.abs(x.top - w.top) < 3; });
      var names = same.map(function (x) { return x.text; });
      if (names.indexOf('Qty') >= 0 && names.indexOf('Color') >= 0 && names.indexOf('Order') >= 0) hdr = same.slice().sort(function (a, b) { return a.x0 - b.x0; });
    }
    var items = [], orders = [];
    if (hdr) {
      var cols = [];
      hdr.forEach(function (x) { if (['SKU', 'Size', 'Qty', 'Color', 'Order'].indexOf(x.text) >= 0 && !cols.some(function (c) { return c[0] === x.text; })) cols.push([x.text, x.x0]); });
      cols.sort(function (a, b) { return a[1] - b[1]; });
      var ytop = Math.max.apply(null, hdr.map(function (x) { return x.bottom; }));
      var tax = words.filter(function (x) { return x.text === 'TAX' && x.top > ytop; });
      var ybot = tax.length ? Math.min.apply(null, tax.map(function (x) { return x.top; })) : ytop + 60;
      var body = words.filter(function (x) { return x.top > ytop - 1 && x.top < ybot - 1; });
      var rows = {};
      body.forEach(function (x) { var key = Math.round(x.top / 4); (rows[key] = rows[key] || []).push(x); });
      Object.keys(rows).map(Number).sort(function (a, b) { return a - b; }).forEach(function (key) {
        var row = {}; cols.forEach(function (c) { row[c[0]] = []; });
        rows[key].sort(function (a, b) { return a.x0 - b.x0; }).forEach(function (x) {
          var col = cols[0][0];
          cols.forEach(function (c) { if (x.x0 >= c[1] - 3) col = c[0]; });
          row[col].push(x.text);
        });
        var sku = (row.SKU || []).join(' '), qty = (row.Qty || []).join(' '), ono = (row.Order || []).join(' ');
        if (/^\d+$/.test(qty)) { items.push([sku, parseInt(qty, 10)]); orders.push(ono); }
        else if (items.length && sku) items[items.length - 1][0] = (items[items.length - 1][0] + ' ' + sku).trim();
      });
    } else warn.push('product table header not found');
    var uniq = []; orders.forEach(function (o) { if (uniq.indexOf(o) < 0) uniq.push(o); });
    return { marketplace: 'Meesho', courier: courier, awb: awb, order: uniq.join(', '), items: items, warn: warn, alt: '' };
  }
  function parseSnapdeal(lines, codes) {
    var L = lines.map(function (l) { return l.trim(); }), courier = '', sub = '', sku = '', qty = null, i;
    for (i = 0; i < L.length; i++) if (L[i].indexOf('Scan the QR') === 0) { courier = L[i + 1] || ''; break; }
    for (i = 0; i < L.length; i++) if (L[i].indexOf('SUBORDER CODE') === 0) {
      sub = L[i + 1] || ''; qty = /^\d+$/.test(L[i + 2] || '') ? parseInt(L[i + 2], 10) : null; sku = L[i + 3] || ''; break;
    }
    var main = codes.c128.filter(function (c) { return c.indexOf('SLP') !== 0; });
    if (!main.length) main = codes.qr;
    var slp = codes.c128.filter(function (c) { return c.indexOf('SLP') === 0; });
    if (!slp.length) { var st = /\bSLP\d{6,}\b/.exec(L.join('\n')); if (st) slp = [st[0]]; }
    var warn = main.length ? [] : ['no AWB barcode'];
    return { marketplace: 'Snapdeal', courier: courier, awb: main[0] || '', order: sub, items: [[sku, qty]], warn: warn, alt: slp[0] || '' };
  }

  // ---- Amazon (Easy Ship "Label + Invoice" file)
  // The label page is a picture with no text, so only its barcode (the AWB) can be read from it.
  // Seller, order number, SKU and quantity come from the invoice page(s) that follow the label.
  // One label can be followed by two or more invoices (two orders in one box) and an invoice can run over two pages.
  var AMZ_MONEY = '(?:-?\\u20B9\\s?)?-?[\\d,]*\\d\\.\\d{2}';
  // unit price, (discount), QTY, net amount, tax rate  ->  "\u20B9856.19 \u20B90.00 1 \u20B9856.19 5%"
  var AMZ_ROW = new RegExp(AMZ_MONEY + '\\s+(?:' + AMZ_MONEY + '\\s+)?(\\d{1,3})\\s+' + AMZ_MONEY + '\\s+\\d{1,2}(?:\\.\\d+)?\\s?%');
  function isAmazonInvoice(text) {
    if (!/Amazon/i.test(text)) return '';
    if (/Order Number\s*:/.test(text) && /Invoice Number\s*:/.test(text)) return 'first';
    if (/Tax Invoice/.test(text) && /Page\s+\d+\s+of\s+\d+/.test(text) && /Amazon Seller Services/.test(text)) return 'more';
    return '';
  }
  function amazonItems(text) {
    // every product row of the invoice ends with its "HSN:" line
    var parts = text.split(/HSN\s*:\s*\d+/), items = [];
    for (var i = 0; i < parts.length - 1; i++) {
      var b = parts[i].replace(/\s+/g, ' ');
      var q = AMZ_ROW.exec(b), qty = q ? parseInt(q[1], 10) : null;
      var rest = (q ? b.replace(q[0], ' ') : b).replace(new RegExp(AMZ_MONEY, 'g'), ' ').replace(/\d{1,2}(?:\.\d+)?\s?%/g, ' ').replace(/\b(?:IGST|CGST|SGST|UTGST|CESS)\b/g, ' ');
      // the SKU is printed in brackets after the ASIN:  B0DPCQCH7R ( PDC-58 )
      var m = /\bB0[A-Z0-9]{8}\b\s*\(\s*([^()]{1,60}?)\s*\)/.exec(rest), sku = '';
      if (m) sku = m[1];
      else { var all = rest.match(/\(\s*[^()]{1,60}?\s*\)/g); if (all) sku = all[all.length - 1].replace(/^\(\s*|\s*\)$/g, ''); }
      sku = sku.replace(/\s+/g, ' ').replace(/\s*-\s*/g, '-').trim();   // a long SKU can break over two lines at a hyphen
      items.push([sku, qty]);
    }
    return items;
  }
  function amazonInvoice(p, text, pageNo, kind) {
    var a = p._amz;
    a.inv++; a.last = pageNo;
    if (p.pages.length < 6) p.pages.push(pageNo);
    var s = sellerOf(text);
    if (s) { if (p.seller && p.seller !== s) p.warn.push('two different sellers on the invoices of one label'); else p.seller = s; }
    var o = /Order Number\s*:\s*(\d{3}-\d{7}-\d{7})/.exec(text);
    if (o && a.orders.indexOf(o[1]) < 0) { a.orders.push(o[1]); p.order = a.orders.join(', '); }
    else if (kind === 'first' && !o) p.warn.push('Amazon order number not read on page ' + pageNo);
    amazonItems(text).forEach(function (it) { p.items.push(it); });
  }

  function parse(buffer, fileName, detector, onProgress) {
    var parcels = [], skipped = [], problems = [];
    return window.pdfjsLib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false }).promise.then(function (pdf) {
      var n = pdf.numPages, i = 0;
      function next() {
        if (i >= n) {
          parcels.forEach(function (p) {
            if (!p._amz) return;
            if (!p._amz.inv) p.warn.push('Amazon label has no invoice page after it (download "Label + Invoice" from Amazon)');
            else {
              if (!p.seller) p.warn.push('seller GSTIN not recognised');
              if (!p.order) p.warn.push('no Amazon order number');
              if (!p.items.length || p.items.some(function (it) { return !it[0] || it[1] == null; })) p.warn.push('items problem');
            }
            p.warn.forEach(function (w) { problems.push('page ' + p.page + ': ' + w); });
            delete p._amz;
          });
          return { parcels: parcels, skipped: skipped, problems: problems, pages: n };
        }
        i++;
        var pageNo = i;
        if (onProgress) onProgress(pageNo, n);
        return pdf.getPage(pageNo).then(function (page) {
          var vp1 = page.getViewport({ scale: 1 });
          return page.getTextContent().then(function (tc) {
            var words = wordsOf(runsOf(tc, vp1.height)), lines = linesOf(words);
            var text = lines.map(function (l) { return l.text; }).join('\n');
            var kind = '';
            if (text.indexOf('Ordered through') >= 0 && text.indexOf('SKU ID') >= 0) kind = 'flipkart';
            else if (text.indexOf("Buyer's Name And Address") >= 0 && text.indexOf('Seller Details') >= 0) kind = 'myntra';
            else if (text.indexOf('Courier AWB No') >= 0 && text.indexOf('Handover to') >= 0) kind = 'vaaree';
            else if (text.indexOf('Product Details') >= 0 && text.indexOf('Order No.') >= 0) kind = 'meesho';
            else if (text.indexOf('Snapdeal App') >= 0 && text.indexOf('SUBORDER CODE') >= 0) kind = 'snapdeal';
            else if (text.indexOf('TAX INVOICE') >= 0 && text.indexOf('ACEVECTOR') >= 0) {
              skipped.push('page ' + pageNo + ': Snapdeal invoice page');
              // the invoice goes in the parcel with the label on the page before it
              var lp = parcels[parcels.length - 1];
              if (lp && lp.marketplace === 'Snapdeal' && lp.pages[lp.pages.length - 1] === pageNo - 1) lp.pages.push(pageNo);
              return;
            }
            else if (text.indexOf('Handover Report') >= 0 && text.indexOf('Shipment tracking ID') >= 0) { skipped.push('page ' + pageNo + ': Amazon handover report'); return; }
            else if (isAmazonInvoice(text)) {
              // an Amazon invoice page belongs to the Amazon label just before it
              var ap = parcels[parcels.length - 1];
              if (ap && ap._amz && ap._amz.last === pageNo - 1) amazonInvoice(ap, text, pageNo, isAmazonInvoice(text));
              else problems.push('page ' + pageNo + ': Amazon invoice without its label page before it');
              return;
            }
            else if (text.replace(/\s+/g, '').length < 12) kind = 'amazon';   // a picture-only page: an Amazon label if it carries a barcode
            else { problems.push('page ' + pageNo + ': not a label format this page knows'); return; }
            var vp = page.getViewport({ scale: 3 });
            var canvas = document.createElement('canvas'); canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
            var ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
            return page.render({ canvasContext: ctx, viewport: vp }).promise.then(function () {
              return detector.detect(canvas);
            }).then(function (found) {
              canvas.width = canvas.height = 1;
              var codes = codesOf(found), r;
              if (kind === 'amazon') {
                var nums = codes.c128.filter(function (c) { return /^\d{10,20}$/.test(c); });
                if (!nums.length) { problems.push('page ' + pageNo + ': not a label format this page knows'); return; }
                r = { marketplace: 'Amazon', courier: 'ATSPL', awb: nums[0], order: '', items: [], alt: '', seller: '',
                      warn: nums.length === 1 ? [] : ['expected 1 tracking barcode, got ' + nums.join(',')],
                      file: fileName, page: pageNo, pages: [pageNo], _amz: { inv: 0, last: pageNo, orders: [] } };
                parcels.push(r);   // checked at the end of the file, after its invoice pages are read
                return;
              }
              if (kind === 'flipkart') r = parseFlipkart(text, codes);
              else if (kind === 'myntra') r = parseMyntra(text, codes);
              else if (kind === 'vaaree') r = parseVaaree(text, codes);
              else if (kind === 'meesho') r = parseMeesho(words, text, codes);
              else r = parseSnapdeal(lines.map(function (l) { return l.text; }), codes);
              r.seller = sellerOf(text); r.file = fileName; r.page = pageNo; r.pages = [pageNo];
              if (!r.seller) r.warn.push('seller GSTIN not recognised');
              if (!r.awb) r.warn.push('no AWB');
              if (!r.items.length || r.items.some(function (it) { return !it[0] || it[1] == null; })) r.warn.push('items problem');
              if (!r.courier) r.warn.push('no courier');
              r.warn.forEach(function (w) { problems.push('page ' + pageNo + ': ' + w); });
              parcels.push(r);
            });
          });
        }).then(next);
      }
      return next();
    });
  }

  window.LabelReader = { parse: parse, _debug: { runsOf: runsOf, wordsOf: wordsOf, linesOf: linesOf, amazonItems: amazonItems } };
})();
