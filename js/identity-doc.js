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

  async function drawCard(r) {
    var d = info(r);
    var pair = await Promise.all([img(r.photo_data_url), qrImg('NIN:' + d.rawNin + '|NAME:' + d.full, 170)]);
    var ph = pair[0], qr = pair[1];
    var c = document.createElement('canvas');
    c.width = 1000; c.height = 1320;
    var g = c.getContext('2d');
    g.fillStyle = '#f1f5f9'; g.fillRect(0, 0, 1000, 1320);
    g.fillStyle = '#ffffff'; g.fillRect(50, 50, 900, 560);
    g.strokeStyle = '#008751'; g.lineWidth = 4; g.strokeRect(50, 50, 900, 560);
    g.fillStyle = '#008751'; g.fillRect(50, 50, 900, 20);
    g.fillStyle = '#006B3F'; g.font = 'bold 26px Arial'; g.textAlign = 'center';
    g.fillText('FEDERAL REPUBLIC OF NIGERIA', 500, 108);
    g.fillStyle = '#1B2540'; g.font = 'bold 19px Arial';
    g.fillText('DIGITAL NIN SLIP — PREMIUM CARD', 500, 138);
    g.fillStyle = '#e2e8f0'; g.fillRect(85, 170, 190, 230);
    if (ph) g.drawImage(ph, 85, 170, 190, 230);
    g.strokeStyle = '#008751'; g.lineWidth = 2; g.strokeRect(85, 170, 190, 230);
    g.textAlign = 'left';
    function fld(l, v, x, y) {
      g.fillStyle = '#64748b'; g.font = 'bold 14px Arial'; g.fillText(l, x, y);
      g.fillStyle = '#0f172a'; g.font = 'bold 23px Arial'; g.fillText(v || '—', x, y + 26);
    }
    fld('SURNAME', d.sn, 305, 195);
    fld('GIVEN NAMES', d.gn, 305, 270);
    fld('DATE OF BIRTH', d.dob, 305, 345);
    fld('SEX', d.sex, 535, 345);
    if (qr) {
      g.drawImage(qr, 755, 170, 155, 155);
      g.textAlign = 'center'; g.fillStyle = '#006B3F'; g.font = 'bold 14px Arial';
      g.fillText('NGA • ' + d.dt, 832, 350);
    }
    g.fillStyle = '#e6f4ed'; g.fillRect(80, 435, 840, 140);
    g.textAlign = 'center'; g.fillStyle = '#006B3F'; g.font = 'bold 17px Arial';
    g.fillText('NATIONAL IDENTIFICATION NUMBER (NIN)', 500, 472);
    g.fillStyle = '#0a192f'; g.font = 'bold 46px Courier New, monospace';
    g.fillText(d.nin || 'NOT AVAILABLE', 500, 535);
    g.fillStyle = '#ffffff'; g.fillRect(50, 680, 900, 560);
    g.strokeStyle = '#94a3b8'; g.lineWidth = 3; g.strokeRect(50, 680, 900, 560);
    g.fillStyle = '#1B2540'; g.fillRect(50, 680, 900, 65);
    g.fillStyle = '#ffffff'; g.font = 'bold 21px Arial'; g.textAlign = 'center';
    g.fillText('IMPORTANT INFORMATION & USAGE TERMS', 500, 720);
    g.textAlign = 'left'; g.fillStyle = '#1e293b'; g.font = '19px Arial';
    ['1. Generated from verified identity records.', '2. Keep your NIN confidential at all times.', '3. Cut along the card border and laminate.', '4. Reference: ' + d.tid].forEach(function (t, idx) {
      g.fillText(t, 95, 805 + idx * 48);
    });
    g.fillStyle = '#008751'; g.fillRect(50, 1220, 900, 20);
    g.textAlign = 'center'; g.fillStyle = '#475569'; g.font = 'bold 17px Arial';
    g.fillText('HADEJIA DATA HUB • ' + r.report_id, 500, 1185);
    return c;
  }

  async function drawSlip(r) {
    var d = info(r);
    var pair = await Promise.all([img(r.photo_data_url), qrImg('NIN:' + d.rawNin + '|TID:' + d.tid, 190)]);
    var ph = pair[0], qr = pair[1];
    var c = document.createElement('canvas');
    c.width = 1200; c.height = 780;
    var g = c.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1200, 780);
    g.strokeStyle = '#008751'; g.lineWidth = 4; g.strokeRect(40, 40, 1120, 700);
    g.fillStyle = '#008751'; g.fillRect(40, 40, 1120, 88);
    g.fillStyle = '#ffffff'; g.textAlign = 'center'; g.font = 'bold 28px Arial';
    g.fillText('FEDERAL REPUBLIC OF NIGERIA', 600, 80);
    g.font = 'bold 18px Arial'; g.fillText('IMPROVED NIN SLIP', 600, 110);
    g.fillStyle = '#f1f5f9'; g.fillRect(75, 155, 200, 240);
    if (ph) g.drawImage(ph, 75, 155, 200, 240);
    g.strokeStyle = '#1e293b'; g.lineWidth = 2; g.strokeRect(75, 155, 200, 240);
    g.textAlign = 'left';
    [['SURNAME:', d.sn], ['FIRST NAME:', d.fn], ['MIDDLE NAME:', d.mn || '—'], ['DATE OF BIRTH:', d.dob], ['GENDER:', d.sex], ['PHONE:', d.phone || '—'], ['TRACKING ID:', d.tid]].forEach(function (p, idx) {
      var y = 175 + idx * 48;
      g.fillStyle = '#64748b'; g.font = 'bold 16px Arial'; g.fillText(p[0], 305, y);
      g.fillStyle = '#0f172a'; g.font = 'bold 20px Arial'; g.fillText(p[1] || '—', 475, y);
    });
    if (qr) {
      g.drawImage(qr, 935, 155, 185, 185);
      g.textAlign = 'center'; g.fillStyle = '#006B3F'; g.font = 'bold 15px Arial';
      g.fillText('SCAN TO VERIFY', 1027, 365);
    }
    g.textAlign = 'left'; g.fillStyle = '#f8fafc'; g.fillRect(75, 520, 1050, 68);
    g.strokeStyle = '#cbd5e1'; g.strokeRect(75, 520, 1050, 68);
    g.fillStyle = '#475569'; g.font = 'bold 14px Arial'; g.fillText('ADDRESS:', 92, 545);
    g.fillStyle = '#0f172a'; g.font = 'bold 17px Arial'; g.fillText(d.addr.slice(0, 82), 92, 572);
    g.fillStyle = '#008751'; g.fillRect(75, 608, 1050, 92);
    g.textAlign = 'center'; g.fillStyle = '#d1fae5'; g.font = 'bold 16px Arial';
    g.fillText('NATIONAL IDENTIFICATION NUMBER (NIN)', 600, 636);
    g.fillStyle = '#ffffff'; g.font = 'bold 44px Courier New, monospace';
    g.fillText(d.nin || 'NOT AVAILABLE', 600, 682);
    return c;
  }

  async function toPremiumJpg(r) {
    var c = await drawCard(r);
    return new Promise(function (ok) { c.toBlob(function (b) { save(b, r.report_id + '-PREMIUM-CARD.jpg'); ok(); }, 'image/jpeg', 0.95); });
  }
  async function toPremiumPdf(r) {
    var c = await drawCard(r);
    var doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    doc.addImage(c.toDataURL('image/jpeg', 0.95), 'JPEG', 35, 25, 525, 695);
    save(doc.output('blob'), r.report_id + '-PREMIUM-CARD.pdf');
  }
  async function toImprovedSlipJpg(r) {
    var c = await drawSlip(r);
    return new Promise(function (ok) { c.toBlob(function (b) { save(b, r.report_id + '-IMPROVED-SLIP.jpg'); ok(); }, 'image/jpeg', 0.95); });
  }
  async function toImprovedSlipPdf(r) {
    var c = await drawSlip(r);
    var doc = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.addImage(c.toDataURL('image/jpeg', 0.95), 'JPEG', 30, 30, 782, 508);
    save(doc.output('blob'), r.report_id + '-IMPROVED-SLIP.pdf');
  }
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
