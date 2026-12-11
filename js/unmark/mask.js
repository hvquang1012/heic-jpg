// Lớp mask: cọ/tẩy, Undo/Redo theo patch (tối đa 20 bước), dilate tròn, tách cụm, feather, lưu mask %.
import { getCandidates } from './gemini.js';

const INF = 1e12;

// Biến đổi khoảng cách Euclid 1D (Felzenszwalb-Huttenlocher), O(n)
function edt1d(f, n, d, v, z) {
  let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    for (;;) { const r = v[k]; s = ((f[q] + q * q) - (f[r] + r * r)) / (2 * (q - r)); if (s > z[k]) break; k--; }
    v[++k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  for (let q = 0, p = 0; q < n; q++) { while (z[p + 1] < q) p++; const dx = q - v[p]; d[q] = dx * dx + f[v[p]]; }
}

// Khoảng cách Euclid tới pixel > 0 trên khung (w × h)
function distanceField(bin, w, h) {
  const n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n);
  const v = new Int32Array(n), z = new Float64Array(n + 1), g = new Float64Array(w * h), out = new Float32Array(w * h);
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = bin[y * w + x] ? 0 : INF; edt1d(f, h, d, v, z); for (let y = 0; y < h; y++) g[y * w + x] = d[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = g[y * w + x]; edt1d(f, w, d, v, z); for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]); }
  return out;
}

// Tách cụm liên thông (lưới 16×16) → dilate tròn (8px) → khung vuông + đệm ~50% + feather (4px)
export function extractClusters(maskAlpha, imgW, imgH, dilatePx = 8, featherPx = 4) {
  const T = 16, tw = Math.ceil(imgW / T), th = Math.ceil(imgH / T), tiles = new Uint8Array(tw * th);
  let any = false;
  for (let y = 0; y < imgH; y++) for (let x = 0, ty = (y >> 4) * tw, row = y * imgW; x < imgW; x++) if (maskAlpha[row + x]) { tiles[ty + (x >> 4)] = 1; any = true; }
  if (!any) return [];

  // BFS gộp các ô trong bán kính 2 ô (32px) để chữ của cùng 1 logo đi chung 1 lượt inpaint
  const compId = new Int32Array(tw * th), queue = new Int32Array(tw * th), boxes = [];
  for (let i = 0; i < tiles.length; i++) {
    if (!tiles[i] || compId[i]) continue;
    const id = boxes.length + 1;
    let head = 0, tail = 0, tx0 = tw, ty0 = th, tx1 = 0, ty1 = 0;
    compId[i] = id; queue[tail++] = i;
    while (head < tail) {
      const cur = queue[head++], cx = cur % tw, cy = (cur / tw) | 0;
      tx0 = Math.min(tx0, cx); ty0 = Math.min(ty0, cy); tx1 = Math.max(tx1, cx); ty1 = Math.max(ty1, cy);
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const nx = cx + dx, ny = cy + dy, ni = ny * tw + nx;
        if (nx >= 0 && ny >= 0 && nx < tw && ny < th && tiles[ni] && !compId[ni]) { compId[ni] = id; queue[tail++] = ni; }
      }
    }
    boxes.push({ id, x0: tx0 * T, y0: ty0 * T, x1: Math.min(imgW, (tx1 + 1) * T), y1: Math.min(imgH, (ty1 + 1) * T) });
  }

  const inner = Math.max(0, dilatePx - featherPx), clusters = [];
  for (const b of boxes) {
    let x0 = imgW, y0 = imgH, x1 = 0, y1 = 0;
    for (let y = b.y0; y < b.y1; y++) for (let x = b.x0, ty = (y >> 4) * tw, row = y * imgW; x < b.x1; x++) {
      if (maskAlpha[row + x] && compId[ty + (x >> 4)] === b.id) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); }
    }
    if (x0 >= x1) continue;
    const bx0 = Math.max(0, x0 - dilatePx), by0 = Math.max(0, y0 - dilatePx), bx1 = Math.min(imgW, x1 + dilatePx), by1 = Math.min(imgH, y1 + dilatePx);
    const bw = bx1 - bx0, bh = by1 - by0, need = Math.max(Math.min(512, imgW, imgH), Math.round(Math.max(bw, bh) * 1.6));
    const cw = Math.min(imgW, Math.max(bw + 16, need)), ch = Math.min(imgH, Math.max(bh + 16, need));
    const cx = Math.max(0, Math.min(imgW - cw, Math.round((bx0 + bx1 - cw) / 2))), cy = Math.max(0, Math.min(imgH - ch, Math.round((by0 + by1 - ch) / 2)));

    const bin = new Uint8Array(cw * ch);
    for (let y = y0; y < y1; y++) for (let x = x0, ty = (y >> 4) * tw, sr = y * imgW, dr = (y - cy) * cw; x < x1; x++) {
      if (maskAlpha[sr + x] && compId[ty + (x >> 4)] === b.id) bin[dr + (x - cx)] = 1;
    }
    const dist = distanceField(bin, cw, ch), lamaMask = new Uint8Array(cw * ch), blendAlpha = new Float32Array(cw * ch);
    for (let i = 0; i < dist.length; i++) {
      const d = dist[i];
      if (d <= dilatePx) {
        lamaMask[i] = 255;
        if (d <= inner) blendAlpha[i] = 1;
        else { const t = (dilatePx - d) / featherPx; blendAlpha[i] = t * t * (3 - 2 * t); }
      }
    }
    clusters.push({ x: cx, y: cy, w: cw, h: ch, lamaMask, blendAlpha });
  }
  return clusters;
}

// Lưu / dựng lại mask theo % kích thước ảnh để áp cho loạt ảnh cùng kích thước
export function serializeMaskPct(alpha, w, h) {
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0, row = y * w; x < w; x++) if (alpha[row + x]) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + 1); y1 = Math.max(y1, y + 1); }
  if (x0 >= x1) return null;
  const bw = x1 - x0, bh = y1 - y0, patch = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) patch.set(alpha.subarray((y0 + y) * w + x0, (y0 + y) * w + x1), y * bw);
  return { refW: w, refH: h, fx: x0 / w, fy: y0 / h, fw: bw / w, fh: bh / h, bw, bh, patch };
}

export function rasterizeMaskPct(tpl, w, h) {
  const out = new Uint8Array(w * h);
  const x0 = Math.max(0, Math.round(tpl.fx * w)), y0 = Math.max(0, Math.round(tpl.fy * h));
  const dw = Math.min(w - x0, Math.max(1, Math.round(tpl.fw * w))), dh = Math.min(h - y0, Math.max(1, Math.round(tpl.fh * h)));
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(tpl.bh - 1, Math.floor((y + 0.5) * tpl.bh / dh)) * tpl.bw;
    for (let x = 0, dr = (y0 + y) * w + x0; x < dw; x++) out[dr + x] = tpl.patch[sy + Math.min(tpl.bw - 1, Math.floor((x + 0.5) * tpl.bw / dw))] ? 255 : 0;
  }
  return out;
}

const getAlphaRect = (ctx, x, y, w, h) => {
  const d = ctx.getImageData(x, y, w, h).data, out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3] ? 255 : 0;
  return out;
};
const putAlphaRect = (ctx, x, y, w, h, alpha) => {
  const img = new ImageData(w, h), d = img.data;
  for (let i = 0; i < alpha.length; i++) if (alpha[i]) { const k = i * 4; d[k] = 239; d[k + 1] = 68; d[k + 2] = 68; d[k + 3] = 255; }
  ctx.putImageData(img, x, y);
};

// Quản lý canvas mask (cọ/tẩy, Undo/Redo tối đa 20 bước theo patch, nút góc phải dưới)
export function createMaskPad(canvas, imgCanvas, maxSteps = 20) {
  const w = canvas.width, h = canvas.height, ctx = canvas.getContext('2d', { willReadFrequently: true });
  const imgCtx = imgCanvas.getContext('2d', { willReadFrequently: true });
  const cur = new Uint8Array(w * h), acc = new Uint8Array(w * h), undo = [], redo = [];
  let stroke = null, presetIdx = 0;

  const push = (step) => { undo.push(step); if (undo.length > maxSteps) undo.shift(); redo.length = 0; };
  const readBuf = (buf, b) => { const o = new Uint8Array(b.w * b.h); for (let r = 0; r < b.h; r++) o.set(buf.subarray((b.y + r) * w + b.x, (b.y + r) * w + b.x + b.w), r * b.w); return o; };
  const writeBuf = (buf, b, p) => { for (let r = 0; r < b.h; r++) buf.set(p.subarray(r * b.w, (r + 1) * b.w), (b.y + r) * w + b.x); };
  const clipBox = (x0, y0, x1, y1) => {
    const rx0 = Math.max(0, Math.floor(x0)), ry0 = Math.max(0, Math.floor(y0)), rx1 = Math.min(w, Math.ceil(x1)), ry1 = Math.min(h, Math.ceil(y1));
    return rx1 > rx0 && ry1 > ry0 ? { x: rx0, y: ry0, w: rx1 - rx0, h: ry1 - ry0 } : null;
  };
  const drawSeg = (x0, y0, x1, y1, size, erase) => {
    ctx.save(); ctx.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = '#ef4444'; ctx.lineWidth = size; ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 === x0 && y1 === y0 ? x1 + 0.01 : x1, y1); ctx.stroke(); ctx.restore();
  };

  return {
    beginStroke(x, y, size, erase) { stroke = { x, y, size, erase, x0: x - size, y0: y - size, x1: x + size, y1: y + size }; drawSeg(x, y, x, y, size, erase); },
    moveStroke(x, y) {
      if (!stroke) return;
      drawSeg(stroke.x, stroke.y, x, y, stroke.size, stroke.erase);
      stroke.x = x; stroke.y = y;
      stroke.x0 = Math.min(stroke.x0, x - stroke.size); stroke.y0 = Math.min(stroke.y0, y - stroke.size);
      stroke.x1 = Math.max(stroke.x1, x + stroke.size); stroke.y1 = Math.max(stroke.y1, y + stroke.size);
    },
    endStroke() {
      if (!stroke) return false;
      const box = clipBox(stroke.x0 - 2, stroke.y0 - 2, stroke.x1 + 2, stroke.y1 + 2); stroke = null;
      if (!box) return false;
      const before = readBuf(cur, box), after = getAlphaRect(ctx, box.x, box.y, box.w, box.h);
      writeBuf(cur, box, after); push({ kind: 'mask', ...box, before, after }); return true;
    },
    paintBox(x, y, bw, bh) {
      const box = clipBox(x, y, x + bw, y + bh); if (!box) return;
      const before = readBuf(cur, box);
      ctx.save(); ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = '#ef4444'; ctx.fillRect(box.x, box.y, box.w, box.h); ctx.restore();
      const after = getAlphaRect(ctx, box.x, box.y, box.w, box.h);
      writeBuf(cur, box, after); push({ kind: 'mask', ...box, before, after });
    },
    paintCorner(profile = 'auto') {
      const cands = getCandidates(w, h, profile);
      const c = cands.length ? cands[presetIdx++ % cands.length] : { profile: 'Góc', size: Math.min(64, w, h), x: Math.max(0, w - 72), y: Math.max(0, h - 72) };
      const pad = Math.max(6, Math.round(c.size * 0.18));
      this.paintBox(c.x - pad, c.y - pad, c.size + pad * 2, c.size + pad * 2);
      return `${c.profile} ${c.size}px`;
    },
    clearMask() {
      const tpl = serializeMaskPct(cur, w, h); if (!tpl) return false;
      const box = { x: Math.round(tpl.fx * w), y: Math.round(tpl.fy * h), w: tpl.bw, h: tpl.bh }, after = new Uint8Array(box.w * box.h);
      ctx.clearRect(box.x, box.y, box.w, box.h); writeBuf(cur, box, after); push({ kind: 'mask', ...box, before: tpl.patch, after }); return true;
    },
    commitInpaint(activeAlpha, imgPatches) {
      const tpl = serializeMaskPct(activeAlpha, w, h), prevAcc = acc.slice();
      for (let i = 0; i < acc.length; i++) if (activeAlpha[i]) acc[i] = 255;
      ctx.clearRect(0, 0, w, h); cur.fill(0);
      const maskBox = tpl ? { x: Math.round(tpl.fx * w), y: Math.round(tpl.fy * h), w: tpl.bw, h: tpl.bh, before: tpl.patch } : null;
      push({ kind: 'inpaint', imgPatches, maskBox, prevAcc, nextAcc: acc.slice() });
    },
    applyStep(step, dir) {
      if (step.kind === 'mask') { const p = dir < 0 ? step.before : step.after; putAlphaRect(ctx, step.x, step.y, step.w, step.h, p); writeBuf(cur, step, p); return; }
      for (const p of step.imgPatches) imgCtx.putImageData(new ImageData(new Uint8ClampedArray(dir < 0 ? p.before : p.after), p.w, p.h), p.x, p.y);
      ctx.clearRect(0, 0, w, h); cur.fill(0);
      if (dir < 0 && step.maskBox) { putAlphaRect(ctx, step.maskBox.x, step.maskBox.y, step.maskBox.w, step.maskBox.h, step.maskBox.before); writeBuf(cur, step.maskBox, step.maskBox.before); }
      acc.set(dir < 0 ? step.prevAcc : step.nextAcc);
    },
    undo() { const s = undo.pop(); if (!s) return false; this.applyStep(s, -1); redo.push(s); return true; },
    redo() { const s = redo.pop(); if (!s) return false; this.applyStep(s, 1); undo.push(s); return true; },
    canUndo: () => undo.length > 0, canRedo: () => redo.length > 0,
    hasActiveMask: () => cur.some(Boolean), hasInpainted: () => undo.some((s) => s.kind === 'inpaint'),
    getActiveMask: () => cur.slice(),
    getCombinedMaskPct() { const u = new Uint8Array(w * h); for (let i = 0; i < u.length; i++) u[i] = acc[i] || cur[i] ? 255 : 0; return serializeMaskPct(u, w, h); },
    destroy() { undo.length = redo.length = 0; stroke = null; canvas.width = canvas.height = 0; },
  };
}
