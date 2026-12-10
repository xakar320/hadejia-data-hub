var HDHDoc = window.HDHDoc = (function () {
  function info(r) {
    var res = (r.result && r.result.fields) || [];
    var m = {};
    res.forEach(function (f) {
      m[String(f.label).toLowerCase().trim()] = String(f.value || '').trim();
    });
    function get() {
      for (var i = 0; i !== arguments.length; i++) {
        if (m[arguments[i]]) return m[arguments[i]];
      }
      return '';
    }
    var sn = get('surname', 'last name', 'lastname').toUpperCase();
    var fn = get('firstname', 'first name').toUpperCase();
    var mn = get('middlename', 'middle name').toUpperCase();
    var full = ((r.result && r.result.name) || r.subject_name || [sn, fn, mn].filter(Boolean).join(' ')).toUpperCase();
    var parts = full.split(/\s+/).filter(Boolean);
    if (!sn && parts.length) sn = parts[0];
    if (!fn && parts.length > 1) fn = parts[1];
    if (!mn && parts.length > 2) mn = parts.slice(2).join(' ');
    var gn = [fn, mn].filter(Boolean).join(' ');
    var rNin = get('nin', 'id number', 'id_number').replace(/\s+/g, '');
    var nin = rNin.length === 11 ? rNin.slice(0, 4) + '  ' + rNin.slice(4, 7) + '  ' + rNin.slice(7, 11) : rNin;
    var gRaw = get('gender', 'sex').toUpperCase();
    return {
      sn: sn, gn: gn, fn: fn, mn: mn, full: full, nin: nin, rawNin: rNin,
      dob: get('birthdate', 'date of birth', 'dob'),
      sex: gRaw.startsWith('M') ? 'M' : gRaw.startsWith('F') ? 'F' : gRaw,
      phone: get('telephoneno', 'telephone no', 'phone', 'mobile'),
      addr: [get('residence address', 'address'), get('residence town', 'town'), get('residence lga', 'lga'), get('residence state', 'state')].filter(Boolean).join(', ') || 'NIGERIA',
      tid: get('trackingid', 'tracking id') || r.report_id,
      dt: new Date(r.created_at || Date.now()).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).toUpperCase(),
      base: [['Report ID', r.report_id], ['Type', r.service_name], ['Status', 'VERIFIED'], ['Date', new Date(r.created_at).toLocaleString('en-NG')]],
      res: res
    };
  }

  function save(blob, name) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  function img(src) {
    return new Promise(function (ok) {
      if (!src) return ok(null);
      var i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = function () { ok(i); };
      i.onerror = function () { ok(null); };
      i.src = src;
    });
  }

  async function qrImg(txt, sz) {
    var u = 'https://api.qrserver.com/v1/create-qr-code/?size=' + sz + 'x' + sz + '&margin=2&data=' + encodeURIComponent(txt);
    var i = await img(u);
    if (i) return i;
    var c = document.createElement('canvas');
    c.width = sz; c.height = sz;
    var g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, sz, sz);
    g.fillStyle = '#0f172a'; g.fillRect(4, 4, sz - 8, sz - 8);
    g.fillStyle = '#fff'; g.fillRect(14, 14, sz - 28, sz - 28);
    g.fillStyle = '#0f172a'; g.font = 'bold 14px monospace';
    g.fillText('NIN QR', 24, sz / 2);
    return c;
  }

  function rr(g, x, y, w, h, rad) {
    g.beginPath();
    g.moveTo(x + rad, y);
    g.arcTo(x + w, y, x + w, y + h, rad);
    g.arcTo(x + w, y + h, x, y + h, rad);
    g.arcTo(x, y + h, x, y, rad);
    g.arcTo(x, y, x + w, y, rad);
    g.closePath();
  }

  function put(g, text, x, y, font, color, maxW, align) {
    var size = parseInt(font.match(/(\d+)px/)[1], 10);
    var f = font;
    g.font = f;
    while (maxW && g.measureText(text).width > maxW && size > 8) {
      size -= 1;
      f = font.replace(/\d+px/, size + 'px');
      g.font = f;
    }
    g.fillStyle = color;
    g.textAlign = align || 'left';
    g.fillText(text, x, y);
  }

  async function drawBrandedSlip(r) {
    var d = info(r);
    var verifyUrl = location.origin + '/verification-result.html?id=' + encodeURIComponent(r.id || r.report_id);
    var pair = await Promise.all([img(r.photo_data_url), qrImg(verifyUrl, 300), img('icons/icon-192.png')]);
    var ph = pair[0], qr = pair[1], logo = pair[2];
    var S = 3, NAVY = '#1B2540', LIME = '#C6F135', GRAY = '#64748B', INK = '#0F172A', MUTED = '#475569';
    var c = document.createElement('canvas');
    c.width = 380 * S; c.height = 392 * S;
    var g = c.getContext('2d');
    g.scale(S, S);
    g.textBaseline = 'alphabetic';
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 380, 392);

    rr(g, 20, 10, 340, 260, 8); g.fillStyle = '#ffffff'; g.fill();
    g.save(); rr(g, 20, 10, 340, 260, 8); g.clip();
    g.fillStyle = NAVY; g.fillRect(20, 10, 340, 48);
    g.fillStyle = LIME; g.fillRect(20, 58, 340, 4);
    g.restore();
    rr(g, 20, 10, 340, 260, 8); g.strokeStyle = NAVY; g.lineWidth = 1; g.stroke();

    // logo in a round badge at the left of the header (if it cannot load, the text simply moves back)
    var tx = 36;
    if (logo) {
      g.save();
      g.beginPath(); g.arc(50, 34, 19, 0, Math.PI * 2); g.closePath(); g.clip();
      g.drawImage(logo, 31, 15, 38, 38);
      g.restore();
      g.beginPath(); g.arc(50, 34, 19, 0, Math.PI * 2); g.strokeStyle = LIME; g.lineWidth = 1.2; g.stroke();
      tx = 78;
    }
    put(g, 'Hadejia Data Hub', tx, 31, 'bold 14px Arial', '#ffffff');
    put(g, 'NIN verification slip', tx, 48, '12px Arial', LIME);
    rr(g, 290, 22, 54, 22, 11); g.fillStyle = LIME; g.fill();
    g.textBaseline = 'middle';
    put(g, 'Verified', 317, 33.5, '12px Arial', NAVY, 0, 'center');
    g.textBaseline = 'alphabetic';

    rr(g, 36, 76, 84, 100, 4); g.fillStyle = '#E2E8F0'; g.fill();
    if (ph) {
      g.save(); rr(g, 36, 76, 84, 100, 4); g.clip();
      var sc = Math.max(84 / ph.width, 100 / ph.height), dw = ph.width * sc, dh = ph.height * sc;
      g.drawImage(ph, 36 + (84 - dw) / 2, 76 + (100 - dh) / 2, dw, dh);
      g.restore();
    } else {
      g.fillStyle = '#94A3B8';
      g.beginPath(); g.arc(78, 112, 14, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.moveTo(52, 170); g.bezierCurveTo(52, 146, 104, 146, 104, 170); g.closePath(); g.fill();
    }
    rr(g, 36, 76, 84, 100, 4); g.strokeStyle = '#94A3B8'; g.lineWidth = 0.5; g.stroke();

    put(g, 'Surname', 134, 88, '12px Arial', GRAY);
    put(g, d.sn || '-', 134, 105, 'bold 14px Arial', INK, 148);
    put(g, 'Given names', 134, 122, '12px Arial', GRAY);
    put(g, d.gn || '-', 134, 139, 'bold 14px Arial', INK, 148);
    put(g, 'Date of birth', 134, 156, '12px Arial', GRAY);
    put(g, d.dob || '-', 134, 173, 'bold 14px Arial', INK, 95);
    put(g, 'Sex', 236, 156, '12px Arial', GRAY);
    put(g, d.sex || '-', 236, 173, 'bold 14px Arial', INK);

    g.fillStyle = '#ffffff'; g.fillRect(290, 76, 56, 56);
    g.strokeStyle = '#CBD5E1'; g.lineWidth = 0.5; g.strokeRect(290, 76, 56, 56);
    if (qr) g.drawImage(qr, 292, 78, 52, 52);
    put(g, 'Scan to verify', 318, 147, '12px Arial', GRAY, 0, 'center');

    rr(g, 36, 186, 308, 46, 4); g.fillStyle = '#F3FACC'; g.fill();
    g.strokeStyle = LIME; g.lineWidth = 1; g.stroke();
    put(g, 'National identification number', 190, 201, '12px Arial', MUTED, 0, 'center');
    var raw = d.rawNin || '';
    var nin = raw.length === 11 ? raw.slice(0, 4) + ' ' + raw.slice(4, 7) + ' ' + raw.slice(7) : (raw || 'NOT AVAILABLE');
    try { g.letterSpacing = '2px'; } catch (e) { /* older browsers */ }
    put(g, nin, 190, 223, 'bold 20px "Courier New", monospace', NAVY, 290, 'center');
    try { g.letterSpacing = '0px'; } catch (e) { /* older browsers */ }

    put(g, 'Verification report by Hadejia Data Hub', 190, 248, '12px Arial', MUTED, 0, 'center');
    put(g, 'Not a government-issued document', 190, 263, '12px Arial', MUTED, 0, 'center');

    g.save();
    g.setLineDash([6, 4]); g.strokeStyle = '#94A3B8'; g.lineWidth = 1;
    g.beginPath(); g.moveTo(20, 290); g.lineTo(360, 290); g.stroke();
    g.restore();
    put(g, 'Fold here', 190, 308, '12px Arial', '#94A3B8', 0, 'center');

    rr(g, 20, 320, 340, 52, 8); g.fillStyle = '#ffffff'; g.fill();
    g.strokeStyle = NAVY; g.lineWidth = 1; g.stroke();
    put(g, 'Report ID: ' + (r.report_id || ''), 36, 340, '12px Arial', INK, 310);
    put(g, 'Keep your NIN private. Do not share this slip.', 36, 358, '12px Arial', MUTED, 310);
    return c;
  }

  async function slipJpg(r, suffix) {
    var c = await drawBrandedSlip(r);
    return new Promise(function (ok) {
      c.toBlob(function (b) { save(b, r.report_id + suffix + '.jpg'); ok(); }, 'image/jpeg', 0.95);
    });
  }
  async function slipPdf(r, suffix) {
    var c = await drawBrandedSlip(r);
    var doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    var w = 525, h = w * c.height / c.width;
    doc.addImage(c.toDataURL('image/jpeg', 0.95), 'JPEG', 35, 30, w, h);
    save(doc.output('blob'), r.report_id + suffix + '.pdf');
  }
  function toPremiumJpg(r) { return slipJpg(r, '-PREMIUM-CARD'); }
  function toPremiumPdf(r) { return slipPdf(r, '-PREMIUM-CARD'); }
  function toImprovedSlipJpg(r) { return slipJpg(r, '-NIN-SLIP'); }
  function toImprovedSlipPdf(r) { return slipPdf(r, '-NIN-SLIP'); }

  async function toJpg(r) {
    var d = info(r);
    var all = d.base.concat(d.res.map(function (f) { return [f.label, f.value]; }));
    var c = document.createElement('canvas');
    c.width = 850; c.height = 240 + all.length * 38;
    var g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#1B2540'; g.fillRect(0, 0, c.width, 90);
    g.fillStyle = '#fff'; g.font = 'bold 28px Arial'; g.fillText('Hadejia Data Hub — Report', 30, 55);
    all.forEach(function (p, idx) {
      var y = 140 + idx * 38;
      g.fillStyle = '#64748b'; g.font = '18px Arial'; g.fillText(String(p[0]), 30, y);

      g.fillStyle = '#0f172a'; g.font = 'bold 18px Arial';
      g.fillText(String(p[1] == null ? '' : p[1]).slice(0, 55), 300, y);
    });
    return new Promise(function (ok) {
      c.toBlob(function (b) { save(b, r.report_id + '-REPORT.jpg'); ok(); }, 'image/jpeg', 0.95);
    });
  }

  async function toPdf(r) {
    var d = info(r);
    var all = d.base.concat(d.res.map(function (f) { return [f.label, f.value]; }));
    var doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    doc.setFillColor(27, 37, 64); doc.rect(0, 0, 595, 70, 'F');
    doc.setTextColor(255, 255, 255); doc.setFontSize(18);
    doc.text('Hadejia Data Hub - Verification Report', 30, 42);
    var y = 105;
    all.forEach(function (p) {
      if (y > 800) { doc.addPage(); y = 50; }
      doc.setTextColor(100, 116, 139); doc.setFontSize(10);
      doc.text(String(p[0]), 30, y);
      doc.setTextColor(15, 23, 42); doc.setFontSize(11);
      doc.text(String(p[1] == null ? '' : p[1]).slice(0, 70), 190, y);
      y += 22;
    });
    save(doc.output('blob'), r.report_id + '-REPORT.pdf');
  }

  function print(r) {
    var d = info(r);
    var all = d.base.concat(d.res.map(function (f) { return [f.label, f.value]; }));
    var e = function (s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    };
    var rows = all.map(function (p) {
      return '<tr><td style="color:#64748b;padding:6px 10px;">' + e(p[0]) + '</td><td style="font-weight:600;padding:6px 10px;">' + e(p[1]) + '</td></tr>';
    }).join('');
    var photo = r.photo_data_url ? '<img src="' + e(r.photo_data_url) + '" style="width:120px;margin:10px 0;">' : '';
    var w = window.open('', '_blank');
    if (!w) throw new Error('Allow pop-ups to print');
    w.document.write('<html><head><title>' + e(r.report_id) + '</title></head><body style="font-family:Arial,sans-serif;padding:24px;">' +
      '<h2 style="background:#1B2540;color:#fff;padding:14px;margin:0 0 10px;">Hadejia Data Hub - Verification Report</h2>' +
      photo + '<table style="border-collapse:collapse;width:100%;font-size:14px;">' + rows + '</table></body></html>');
    w.document.close();
    w.focus();
    setTimeout(function () { w.print(); }, 500);
  }

  return {
    toPdf: toPdf,
    toJpg: toJpg,
    print: print,
    toPremiumPdf: toPremiumPdf,
    toPremiumJpg: toPremiumJpg,
    toImprovedSlipPdf: toImprovedSlipPdf,
    toImprovedSlipJpg: toImprovedSlipJpg
  };
})();
