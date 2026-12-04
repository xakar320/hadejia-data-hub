// js/identity-doc.js — builds Verification Reports, Premium NIN Cards & Improved NIN Slips with QR Code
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

    const phone = getVal('telephoneno', 'telephone no', 'phone', 'mobile');
    const address = getVal('residence address', 'residence_address', 'address');
    const town = getVal('residence town', 'residence_town', 'town');
    const lga = getVal('residence lga', 'residence_lga', 'lga');
    const state = getVal('residence state', 'residence_state', 'state');
    const trackingId = getVal('trackingid', 'tracking id') || r.report_id;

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
      phone,
      address,
      town,
      lga,
      state,
      issueDate,
      trackingId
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

  async function loadQrImage(text, size) {
    const url = `https://qrserver.com{size}x${size}&margin=2&data=${encodeURIComponent(text)}`;
    const img = await loadImg(url);
    if (img) return img;

    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const g = c.getContext('2d');
    g.fillStyle = '#FFFFFF';
    g.fillRect(0, 0, size, size);
    const cells = 21;
    const cell = size / cells;
    let hash = 2166136261;
    for (let i = 0; i !== text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const drawFinder = (ox, oy) => {
      g.fillStyle = '#0F172A';
      g.fillRect(ox * cell, oy * cell, 7 * cell, 7 * cell);
      g.fillStyle = '#FFFFFF';
      g.fillRect((ox + 1) * cell, (oy + 1) * cell, 5 * cell, 5 * cell);
      g.fillStyle = '#0F172A';
      g.fillRect((ox + 2) * cell, (oy + 2) * cell, 3 * cell, 3 * cell);
    };
    drawFinder(0, 0);
    drawFinder(cells - 7, 0);
    drawFinder(0, cells - 7);
    g.fillStyle = '#0F172A';
    for (let y = 0; y !== cells; y++) {
      for (let x = 0; x !== cells; x++) {
        const topLeft = (x <= 7 && y <= 7);
        const topRight = (x >= cells - 8 && y <= 7);
        const botLeft = (x <= 7 && y >= cells - 8);
        if (topLeft || topRight || botLeft) continue;
        hash = (hash ^ (x * 37 + y * 91)) * 1664525 + 1013904223;
        if ((hash >>> 28) & 1) {
          g.fillRect(x * cell, y * cell, cell, cell);
        }
      }
    }
    return c;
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

  async function renderPremiumCanvas(r) {
    const d = extractCardData(r);
    const qrPayload = `NIN:${d.rawNin}|NAME:${d.fullName}|DOB:${d.dob}|REF:${r.report_id}`;
    const [photo, qr] = await Promise.all([
      loadImg(r.photo_data_url),
      loadQrImage(qrPayload, 180)
    ]);

    const W = 1100, H = 1480;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');

    g.fillStyle = '#F3F5F4';
    g.fillRect(0, 0, W, H);

    const cardW = 940, cardH = 590, cx = (W - cardW) / 2;

    // FRONT OF PREMIUM CARD
    const fy = 70;
    g.save();
    roundRect(g, cx, fy, cardW, cardH, 28);
    g.clip();

    const grad = g.createLinearGradient(cx, fy, cx + cardW, fy + cardH);
    grad.addColorStop(0, '#FFFFFF');
    grad.addColorStop(0.5, '#F4FBF6');
    grad.addColorStop(1, '#E2F3E8');
    g.fillStyle = grad;
    g.fillRect(cx, fy, cardW, cardH);

    g.strokeStyle = 'rgba(0, 135, 81, 0.08)';
    g.lineWidth = 3;
    for (let rad = 80; rad <= 420; rad += 45) {
      g.beginPath();
      g.arc(cx + cardW - 180, fy + cardH / 2, rad, 0, Math.PI * 2);
      g.stroke();
    }

    g.fillStyle = '#008751';
    g.fillRect(cx, fy, cardW, 18);

    g.fillStyle = '#006B3F';
    g.font = 'bold 28px Arial, sans-serif';
    g.textAlign = 'center';
    g.fillText('FEDERAL REPUBLIC OF NIGERIA', cx + cardW / 2, fy + 64);

    g.fillStyle = '#1B2540';
    g.font = 'bold 21px Arial, sans-serif';
    g.fillText('DIGITAL NIN SLIP — PREMIUM CARD', cx + cardW / 2, fy + 96);

    const px = cx + 45, py = fy + 135, pw = 205, ph = 250;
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

    g.textAlign = 'left';
    const tx = px + pw + 35;
    const ty = fy + 162;

    const drawField = (lbl, val, xPos, yPos) => {
      g.fillStyle = '#526058';
      g.font = 'bold 15px Arial, sans-serif';
      g.fillText(lbl, xPos, yPos);
      g.fillStyle = '#0F172A';
      g.font = 'bold 25px Arial, sans-serif';
      g.fillText(val || '—', xPos, yPos + 28);
    };

    drawField('SURNAME / NOM', d.surname, tx, ty);
    drawField('GIVEN NAMES / PRÉNOMS', d.givenNames, tx, ty + 80);
    drawField('DATE OF BIRTH', d.dob, tx, ty + 160);
    drawField('SEX', d.gender, tx + 245, ty + 160);

    if (qr) {
      const qx = cx + cardW - 195, qy = fy + 135, qs = 155;
      g.fillStyle = '#FFFFFF';
      g.fillRect(qx - 6, qy - 6, qs + 12, qs + 12);
      g.drawImage(qr, qx, qy, qs, qs);
      g.strokeStyle = '#CBD5E1';
      g.lineWidth = 1.5;
      g.strokeRect(qx - 6, qy - 6, qs + 12, qs + 12);

      g.fillStyle = '#006B3F';
      g.font = 'bold 15px Arial, sans-serif';
      g.textAlign = 'center';
      g.fillText('NGA • VERIFIED', qx + qs / 2, qy + qs + 28);
      g.fillStyle = '#475569';
      g.font = 'bold 14px Arial, sans-serif';
      g.fillText(d.issueDate, qx + qs / 2, qy + qs + 48);
    }

    const ninY = fy + 432;
    g.fillStyle = 'rgba(0, 135, 81, 0.09)';
    g.fillRect(cx + 35, ninY, cardW - 70, 118);

    g.textAlign = 'center';
    g.fillStyle = '#006B3F';
    g.font = 'bold 18px Arial, sans-serif';
    g.fillText('NATIONAL IDENTIFICATION NUMBER (NIN)', cx + cardW / 2, ninY + 34);

    g.fillStyle = '#0A192F';
    g.font = 'bold 48px Courier New, monospace';
    g.fillText(d.nin || 'NOT AVAILABLE', cx + cardW / 2, ninY + 88);

    g.restore();
    g.strokeStyle = '#94A3B8';
    g.lineWidth = 2;
    roundRect(g, cx, fy, cardW, cardH, 28);
    g.stroke();

    // BACK OF PREMIUM CARD
    const by = fy + cardH + 70;
    g.save();
    roundRect(g, cx, by, cardW, cardH, 28);
    g.clip();

    g.fillStyle = '#FFFFFF';
    g.fillRect(cx, by, cardW, cardH);

    g.fillStyle = '#1B2540';
    g.fillRect(cx, by, cardW, 65);
    g.fillStyle = '#FFFFFF';
    g.font = 'bold 22px Arial, sans-serif';
    g.textAlign = 'center';
    g.fillText('IMPORTANT INFORMATION & USAGE TERMS', cx + cardW / 2, by + 40);

    g.textAlign = 'left';
    g.fillStyle = '#1E293B';
    g.font = '20px Arial, sans-serif';
    const notes = [
      '1. This Digital NIN Slip / Card is generated from verified identity records.',
      '2. Keep your National Identification Number (NIN) confidential at all times.',
      '3. Cut along the card border and laminate for durable wallet use.',
                
