// js/identity-doc.js — builds Verification Reports AND Premium NIN Cards (PDF / JPG / Print)
const HDHDoc = (function () {
  const NOTE = 'Hadejia Data Hub verification report. Generated from the provider response. This is not an official NIMC / NIBSS document.';

  function rows(r) {
    const base = [
      ['Report ID', r.report_id],
      ['Verification Type', r.service_name],
      ['Customer Name', r.customer_name],
      ['Status', r.status === 'success' ? 'VERIFIED' : String(r.status).toUpperCase()],
      ['Date', new Date(r.created_at).toLocaleString('en-NG')]
    ];
    const res = (r.result && r.result.fields) || [];
    return { base, res, name: (r.result && r.result.name) || r.subject_name || '' };
  }

  function extractCardData(r) {
    const res = (r.result && r.result.fields) || [];
    const map = {};
    res.forEach(f => {
      map[String(f.label).toLowerCase().trim()] = String(f.value || '').trim();
    });

    const getVal = (...keys) => {
      for (const k of keys) {
        if (map[k]) return map[k];
      }
      return '';
    };

    const surname = getVal('surname', 'last name', 'lastname').toUpperCase();
    const firstname = getVal('firstname', 'first name').toUpperCase();
    const middlename = getVal('middlename', 'middle name').toUpperCase();
    const fullName = (r.result && r.result.name) || r.subject_name || [surname, firstname, middlename].filter(Boolean).join(' ');

    const dob = getVal('birthdate', 'date of birth', 'dob');
    const genderRaw = getVal('gender', 'sex').toUpperCase();
    const gender = genderRaw.startsWith('M') ? 'M' : genderRaw.startsWith('F') ? 'F' : genderRaw;
    const rawNin = getVal('nin', 'id number', 'id_number').replace(/\s+/g, '');
    const formattedNin = rawNin.length === 11
      ? `${rawNin.slice(0, 4)}   ${rawNin.slice(4, 7)}   ${rawNin.slice(7, 11)}`
      : rawNin;

    const issueDate = new Date(r.created_at || Date.now()).toLocaleDateString('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric'
    }).toUpperCase();

    return {
      surname: surname || fullName.split(' ')[0] || '',
      givenNames: [firstname, middlename].filter(Boolean).join(' ') || fullName.split(' ').slice(1).join(' '),
      fullName: fullName.toUpperCase(),
      dob,
      gender,
      nin: formattedNin,
      rawNin,
      issueDate,
      trackingId: getVal('trackingid', 'tracking id') || r.report_id
    };
  }

  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  function loadImg(src) {
    return new Promise((ok) => {
      if (!src) return ok(null);
      const i = new Image();
      i.crossOrigin = 'anonymous';
      i.onload = () => ok(i);
      i.onerror = () => ok(null);
      i.src = src;
    });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  // Draws Front and Back of Premium Card onto a high-res Canvas
  async function renderPremiumCanvas(r) {
    const d = extractCardData(r);
    const photo = await loadImg(r.photo_data_url);

    const W = 1100, H = 1480;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');

    // Background page
    g.fillStyle = '#F3F5F4';
    g.fillRect(0, 0, W, H);

    const cardW = 940, cardH = 590, cx = (W - cardW) / 2;

    // ================= FRONT OF CARD =================
    const fy = 70;
    g.save();
    roundRect(g, cx, fy, cardW, cardH, 28);
    g.clip();

    // Card Gradient Background
    const grad = g.createLinearGradient(cx, fy, cx + cardW, fy + cardH);
    grad.addColorStop(0, '#FFFFFF');
    grad.addColorStop(0.5, '#F4FBF6');
    grad.addColorStop(1, '#E4F4E9');
    g.fillStyle = grad;
    g.fillRect(cx, fy, cardW, cardH);

    // Subtle Decorative Security Circles
    g.strokeStyle = 'rgba(0, 135, 81, 0.08)';
    g.lineWidth = 3;
    for (let rad = 80; rad <= 420; rad += 45) {
      g.beginPath();
      g.arc(cx + cardW - 180, fy + cardH / 2, rad, 0, Math.PI * 2);
      g.stroke();
    }

    // Top Green Header Strip
    g.fillStyle = '#008751';
    g.fillRect(cx, fy, cardW, 18);

    // Header Titles
    g.fillStyle = '#006B3F';
    g.font = 'bold 28px Arial, sans-serif';
    g.textAlign = 'center';
    g.fillText('FEDERAL REPUBLIC OF NIGERIA', cx + cardW / 2, fy + 64);

    g.fillStyle = '#1B2540';
    g.font = 'bold 21px Arial, sans-serif';
    g.fillText('DIGITAL NIN SLIP — PREMIUM CARD', cx + cardW / 2, fy + 96);

    // Photo Box
    const px = cx + 45, py = fy + 135, pw = 210, ph = 255;
    g.fillStyle = '#E2E8F0';
    g.fillRect(px, py, pw, ph);
    if (photo) {
      g.drawImage(photo, px, py, pw, ph);
    } else {
      g.fillStyle = '#64748B';
      g.font = 'bold 18px Arial, sans-serif';
      g.fillText('NO PHOTO', px + pw / 2, py + ph / 2);
    }
    g.strokeStyle = '#008751';
    g.lineWidth = 3;
    g.strokeRect(px, py, pw, ph);

    // Details Text
    g.textAlign = 'left';
    const tx = px + pw + 40;
    let ty = fy + 165;

    const drawField = (lbl, val, yPos) => {
      g.fillStyle = '#526058';
      g.font = 'bold 16px Arial, sans-serif';
      g.fillText(lbl, tx, yPos);
      g.fillStyle = '#0F172A';
      g.font = 'bold 26px Arial, sans-serif';
      g.fillText(val || '—', tx, yPos + 30);
    };

    drawField('SURNAME / NOM', d.surname, ty);
    drawField('GIVEN NAMES / PRÉNOMS', d.givenNames, ty + 82);
    drawField('DATE OF BIRTH', d.dob, ty + 164);

    // Gender & Issue Date side by side
    g.fillStyle = '#526058';
    g.font = 'bold 16px Arial, sans-serif';
    g.fillText('SEX / SEXE', tx + 290, ty + 164);
    g.fillStyle = '#0F172A';
    g.font = 'bold 26px Arial, sans-serif';
    g.fillText(d.gender || '—', tx + 290, ty + 194);

    g.fillStyle = '#526058';
    g.font = 'bold 16px Arial, sans-serif';
    g.fillText('ISSUE DATE', tx + 430, ty + 164);
    g.fillStyle = '#0F172A';
    g.font = 'bold 22px Arial, sans-serif';
    g.fillText(d.issueDate, tx + 430, ty + 194);

    // NGA Watermark Badge on Right
    g.fillStyle = 'rgba(0, 135, 81, 0.14)';
    g.font = 'bold 44px Arial, sans-serif';
    g.fillText('NGA', cx + cardW - 145, fy + 185);

    // Bottom NIN Highlight Box
    const ninY = fy + 435;
    g.fillStyle = 'rgba(0, 135, 81, 0.08)';
    g.fillRect(cx + 35, ninY, cardW - 70, 115);

    g.textAlign = 'center';
    g.fillStyle = '#006B3F';
    g.font = 'bold 18px Arial, sans-serif';
    g.fillText('NATIONAL IDENTIFICATION NUMBER (NIN)', cx + cardW / 2, ninY + 34);

    g.fillStyle = '#0A192F';
    g.font = 'bold 48px Courier New, monospace';
    g.fillText(d.nin || 'NOT AVAILABLE', cx + cardW / 2, ninY + 88);

    g.restore();
    // Card Outer Border
    g.strokeStyle = '#94A3B8';
    g.lineWidth = 2;
    roundRect(g, cx, fy, cardW, cardH, 28);
    g.stroke();

    // ================= BACK OF CARD =================
    const by = fy + cardH + 70;
    g.save();
    roundRect(g, cx, by, cardW, cardH, 28);
    g.clip();

    g.fillStyle = '#FFFFFF';
    g.fillRect(cx, by, cardW, cardH);

    // Top Strip
    g.fillStyle = '#1B2540';
    g.fillRect(cx, by, cardW, 65);
    g.fillStyle = '#FFFFFF';
    g.font = 'bold 22px Arial, sans-serif';
    g.textAlign = 'center';
    g.fillText('IMPORTANT INFORMATION & USAGE TERMS', cx + cardW / 2, by + 40);

    // Instructions
    g.textAlign = 'left';
    g.fillStyle = '#1E293B';
    g.font = '20px Arial, sans-serif';
    const notes = [
      '1. This Digital NIN Slip / Card is generated from verified identity records.',
      '2. Keep your National Identification Number (NIN) confidential at all times.',
      '3. Cut along the card border and laminate for durable wallet use.',
      '4. Verification Reference: ' + d.trackingId
    ];
    let ny = by + 130;
    notes.forEach(line => {
      g.fillText(line, cx + 55, ny);
      ny += 48;
    });

    // Bottom Security Footer on Back
    g.fillStyle = '#F1F5F9';
    g.fillRect(cx, by + cardH - 130, cardW, 130);
    g.fillStyle = '#008751';
    g.fillRect(cx, by + cardH - 18, cardW, 18);

    g.textAlign = 'center';
    g.fillStyle = '#334155';
    g.font = 'bold 19px Arial, sans-serif';
    g.fillText('VERIFIED BY HADEJIA DATA HUB IDENTITY PORTAL', cx + cardW / 2, by + cardH - 78);
    g.font = '16px Arial, sans-serif';
    g.fillStyle = '#64748B';
    g.fillText('Report ID: ' + r.report_id + '  •  Date: ' + d.issueDate, cx + cardW / 2, by + cardH - 45);

    g.restore();
    g.strokeStyle = '#94A3B8';
    g.lineWidth = 2;
    roundRect(g, cx, by, cardW, cardH, 28);
    g.stroke();

    // Cut guide text between cards
    g.fillStyle = '#64748B';
    g.font = 'bold 16px Arial, sans-serif';
    g.textAlign = 'center';
    g.fillText('✂ ---------------- FOLD OR CUT ALONG CARD BORDERS ---------------- ✂', W / 2, fy + cardH + 42);

    return c;
  }

  async function toPremiumJpg(r) {
    const c = await renderPremiumCanvas(r);
    return new Promise((ok) => c.toBlob(b => {
      save(b, (r.report_id || 'NIN') + '-PREMIUM-CARD.jpg');
      ok();
    }, 'image/jpeg', 0.95));
  }

  async function toPremiumPdf(r) {
    if (!window.jspdf) throw new Error('PDF tool could not load. Check your connection and try again.');
    const c = await renderPremiumCanvas(r);
    const imgData = c.toDataURL('image/jpeg', 0.95);
    const doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'a4' });
    // Center nicely on A4 (595 x 842 pt)
    doc.addImage(imgData, 'JPEG', 25, 20, 545, 735);
      
