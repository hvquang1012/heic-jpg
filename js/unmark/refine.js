// Bước 1b: khớp tinh kích thước (s-3..s+3) & sub-pixel (±0.5px), đo residual viền (median 7×7),
// vá khuếch tán 30 lượt khi chưa có model, và dựng mask hình sao ✦ (α > 0.01).

export const RESIDUAL_LIMIT = 4 / 255;
const ALPHA_MIN = 0.002, ALPHA_MAX = 0.99, win49 = new Float32Array(49);
let mainTemplatesPromise = null;

// Dịch alpha map theo độ lệch sub-pixel (dx, dy) bằng nội suy song tuyến
export function shiftAlpha(alpha, s, dx, dy) {
  if (!dx && !dy) return alpha;
  const out = new Float32Array(s * s);
  for (let r = 0; r < s; r++) {
    const v = r - dy, y0 = Math.floor(v), fy = v - y0, y1 = y0 + 1;
    for (let c = 0; c < s; c++) {
      const u = c - dx, x0 = Math.floor(u), fx = u - x0, x1 = x0 + 1;
      const a00 = x0 >= 0 && x0 < s && y0 >= 0 && y0 < s ? alpha[y0 * s + x0] : 0;
      const a10 = x1 >= 0 && x1 < s && y0 >= 0 && y0 < s ? alpha[y0 * s + x1] : 0;
      const a01 = x0 >= 0 && x0 < s && y1 >= 0 && y1 < s ? alpha[y1 * s + x0] : 0;
      const a11 = x1 >= 0 && x1 < s && y1 >= 0 && y1 < s ? alpha[y1 * s + x1] : 0;
      out[r * s + c] = (a00 * (1 - fx) + a10 * fx) * (1 - fy) + (a01 * (1 - fx) + a11 * fx) * fy;
    }
  }
  return out;
}

// Trung vị nhanh tại chỗ cho cửa sổ 7×7 (quickselect)
function medianOf(arr, len) {
  let lo = 0, hi = len - 1, mid = len >> 1;
  while (lo < hi) {
    const pivot = arr[(lo + hi) >> 1];
    let i = lo, j = hi;
    while (i <= j) {
      while (arr[i] < pivot) i++;
      while (arr[j] > pivot) j--;
      if (i <= j) { const t = arr[i]; arr[i++] = arr[j]; arr[j--] = t; }
    }
    if (j < mid && mid < i) return arr[mid];
    if (j < mid) lo = i; else hi = j;
  }
  return arr[mid];
}

// Vòng viền (0.02 < α < 0.35 nới 2px) và vòng tham chiếu nền ngoài (4..7px ngoài α > 0.01)
function buildRings(alpha, s, withOuter = false) {
  const pad = 2, gw = s + 4, g = new Uint8Array(gw * gw), ring = [];
  for (let r = 0; r < s; r++) for (let c = 0; c < s; c++) {
    const a = alpha[r * s + c]; if (a <= 0.02 || a >= 0.35) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (dx * dx + dy * dy <= 4) g[(r + pad + dy) * gw + c + pad + dx] = 1;
  }
  for (let y = 0; y < gw; y++) for (let x = 0; x < gw; x++) if (g[y * gw + x]) ring.push(x - pad, y - pad);
  if (!withOuter) return { ring };

  const op = 7, ow = s + 14, near = new Uint8Array(ow * ow), far = new Uint8Array(ow * ow), outer = [];
  for (let r = 0; r < s; r++) for (let c = 0; c < s; c++) if (alpha[r * s + c] > 0.01) {
    for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) {
      const d2 = dx * dx + dy * dy, idx = (r + op + dy) * ow + c + op + dx;
      if (d2 <= 9) near[idx] = 1;
      if (d2 <= 49) far[idx] = 1;
    }
  }
  for (let y = 0; y < ow; y++) for (let x = 0; x < ow; x++) if (far[y * ow + x] && !near[y * ow + x]) outer.push(x - op, y - op);
  return { ring, outer };
}
function evalPoints(lum, ww, wh, wx0, wy0, ix, iy, pts) {
  let sum = 0, cnt = 0;
  for (let k = 0; k < pts.length; k += 2) {
    const lx = ix + pts[k] - wx0, ly = iy + pts[k + 1] - wy0;
    if (lx < 0 || ly < 0 || lx >= ww || ly >= wh) continue;
    let n = 0;
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3, yy = Math.max(0, Math.min(wh - 1, ly + dy)) * ww; dx <= 3; dx++) win49[n++] = lum[yy + Math.max(0, Math.min(ww - 1, lx + dx))];
    sum += Math.abs(lum[ly * ww + lx] - medianOf(win49, n)); cnt++;
  }
  return cnt ? sum / cnt : 0;
}

// Trung bình |luma - nền median 7×7| trên tập điểm cố định (evalX/evalY) sau khi giả lập reverse alpha tại (ix, iy, s)
function measurePatch(rgba, roiW, roiH, ix, iy, s, alpha, gain, ring, outer, evalX = ix, evalY = iy) {
  const m = outer ? 10 : 8, wx0 = Math.max(0, Math.min(ix, evalX) - m), wy0 = Math.max(0, Math.min(iy, evalY) - m);
  const wx1 = Math.min(roiW, Math.max(ix + s, evalX + s) + m), wy1 = Math.min(roiH, Math.max(iy + s, evalY + s) + m);
  const ww = wx1 - wx0, wh = wy1 - wy0, lum = new Float32Array(ww * wh);
  for (let y = wy0; y < wy1; y++) for (let x = wx0, row = (y - wy0) * ww; x < wx1; x++) {
    const i = (y * roiW + x) * 4;
    let r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    if (gain > 0 && x >= ix && x < ix + s && y >= iy && y < iy + s) {
      const a0 = alpha[(y - iy) * s + x - ix];
      if (a0 >= ALPHA_MIN) {
        const a = Math.min(ALPHA_MAX, a0 * gain), inv = 1 / (1 - a), a255 = a * 255;
        r = Math.max(0, Math.min(255, Math.round((r - a255) * inv)));
        g = Math.max(0, Math.min(255, Math.round((g - a255) * inv)));
        b = Math.max(0, Math.min(255, Math.round((b - a255) * inv)));
      }
    }
    lum[row + x - wx0] = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }
  const raw = evalPoints(lum, ww, wh, wx0, wy0, evalX, evalY, ring);
  return outer ? { raw, outer: evalPoints(lum, ww, wh, wx0, wy0, evalX, evalY, outer) } : raw;
}

// Vá khuếch tán Laplace (~30 lượt trung bình 4 lân cận) chỉ trên pixel vòng viền khi chưa có model AI
export function diffuseHalo(rgba, roiW, roiH, ix, iy, s, alpha, iters = 30) {
  const { ring } = buildRings(alpha, s, false), pts = [];
  for (let k = 0; k < ring.length; k += 2) {
    const px = ix + ring[k], py = iy + ring[k + 1];
    if (px >= 1 && py >= 1 && px < roiW - 1 && py < roiH - 1) pts.push(py * roiW + px);
  }
  if (!pts.length) return;
  const n = roiW * roiH, r0 = new Float32Array(n), g0 = new Float32Array(n), b0 = new Float32Array(n);
  for (let i = 0, p = 0; p < n; i += 4, p++) { r0[p] = rgba[i]; g0[p] = rgba[i + 1]; b0[p] = rgba[i + 2]; }
  let sr = r0, sg = g0, sb = b0, dr = r0.slice(), dg = g0.slice(), db = b0.slice();
  for (let it = 0; it < iters; it++) {
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      dr[p] = 0.25 * (sr[p - 1] + sr[p + 1] + sr[p - roiW] + sr[p + roiW]);
      dg[p] = 0.25 * (sg[p - 1] + sg[p + 1] + sg[p - roiW] + sg[p + roiW]);
      db[p] = 0.25 * (sb[p - 1] + sb[p + 1] + sb[p - roiW] + sb[p + roiW]);
    }
    [sr, dr] = [dr, sr]; [sg, dg] = [dg, sg]; [sb, db] = [db, sb];
  }
  for (let k = 0; k < pts.length; k++) { const p = pts[k], i = p * 4; rgba[i] = Math.round(sr[p]); rgba[i + 1] = Math.round(sg[p]); rgba[i + 2] = Math.round(sb[p]); }
}

// Khớp tinh size (s-3..s+3) + lệch ±0.5px → chạy reverse alpha → đo residual cuối → (tuỳ chọn) khuếch tán
export function refineRemoval(rgba, luma, roiW, roiH, hit, baseTpl, { resizeAlpha, bestGain, applyRemoval }, { passed, smooth, diffuse }) {
  const { size: s0, rx: rx0, ry: ry0, alpha: a0, tpl } = hit;
  const g0 = passed || hit.useSnap ? bestGain(luma, roiW, rx0, ry0, s0, a0) : 1;
  const baseRings = buildRings(a0, s0, true);
  const baseMeas = measurePatch(rgba, roiW, roiH, rx0, ry0, s0, a0, g0, baseRings.ring, baseRings.outer);
  const haloOf = (raw) => Math.max(0, raw - 0.85 * baseMeas.outer);
  let pick = { size: s0, ix: rx0, iy: ry0, dx: 0, dy: 0, alpha: a0, gain: g0, raw: baseMeas.raw, halo: haloOf(baseMeas.raw) };

  if (passed && baseTpl && pick.halo >= 1.5 / 255) {
    const cx0 = rx0 + s0 / 2, cy0 = ry0 + s0 / 2, seen = new Set(), bySize = new Map();
    const evalCand = (sz, aS, dcx, dcy, g) => {
      const fx = cx0 - sz / 2 + dcx, fy = cy0 - sz / 2 + dcy, ix = Math.round(fx), iy = Math.round(fy);
      if (ix < 0 || iy < 0 || ix + sz > roiW || iy + sz > roiH) return null;
      const dx = Math.round((fx - ix) * 2) / 2, dy = Math.round((fy - iy) * 2) / 2, key = `${sz}:${ix}:${iy}:${dx}:${dy}`;
      if (seen.has(key)) return null; seen.add(key);
      // Chấm mọi biến thể trên cùng vòng viền cố định (baseRings.ring) để so sánh công bằng giữa các cỡ
      const a = shiftAlpha(aS, sz, dx, dy), raw = measurePatch(rgba, roiW, roiH, ix, iy, sz, a, g, baseRings.ring, null, rx0, ry0);
      return { size: sz, ix, iy, dx, dy, dcx, dcy, alpha: a, alphaS: aS, gain: g, raw, halo: haloOf(raw) };
    };
    for (let sz = Math.max(12, s0 - 3); sz <= s0 + 3; sz++) {
      const aS = resizeAlpha(baseTpl.data, baseTpl.size, sz, tpl);
      const ixC = Math.max(0, Math.min(roiW - sz, Math.round(cx0 - sz / 2))), iyC = Math.max(0, Math.min(roiH - sz, Math.round(cy0 - sz / 2)));
      const g = bestGain(luma, roiW, ixC, iyC, sz, aS);
      for (let dcy = -1; dcy <= 1; dcy++) for (let dcx = -1; dcx <= 1; dcx++) {
        const c = evalCand(sz, aS, dcx, dcy, g);
        if (c && (!bySize.has(sz) || c.halo < bySize.get(sz).halo)) bySize.set(sz, c);
      }
    }
    const ranked = [...bySize.values()].sort((a, b) => a.halo - b.halo);
    let best = ranked[0] || pick;
    const seedSizes = new Set([s0, best.size, best.size - 1, best.size + 1]);
    for (const sz of seedSizes) {
      const sd = bySize.get(sz); if (!sd) continue;
      for (let sy = -0.5; sy <= 0.5; sy += 0.5) for (let sx = -0.5; sx <= 0.5; sx += 0.5) {
        const c = evalCand(sd.size, sd.alphaS, sd.dcx + sx, sd.dcy + sy, sd.gain);
        if (c && c.halo < best.halo) best = c;
      }
    }
    // Chỉ nhận biến thể tinh chỉnh nếu giảm residual viền ≥ 20% so với cỡ gốc
    if (best && best.halo <= pick.halo * 0.80 && pick.raw - best.raw >= 0.4 / 255) {
      best.gain = bestGain(luma, roiW, best.ix, best.iy, best.size, best.alpha);
      pick = best;
    }
  }

  applyRemoval(rgba, roiW, roiH, pick.ix, pick.iy, pick.size, pick.alpha, pick.gain, smooth);
  const finalRing = buildRings(pick.alpha, pick.size, false).ring;
  const residual = haloOf(measurePatch(rgba, roiW, roiH, pick.ix, pick.iy, pick.size, pick.alpha, 0, finalRing, null));
  const hasHalo = passed && residual > RESIDUAL_LIMIT;
  if (hasHalo && diffuse) diffuseHalo(rgba, roiW, roiH, pick.ix, pick.iy, pick.size, pick.alpha, 30);
  return { size: pick.size, rx: pick.ix, ry: pick.iy, dx: pick.dx, dy: pick.dy, residual, hasHalo };
}

// Nạp alpha map trên main thread (dùng cho dự phòng Safari cũ và dựng mask hình sao ✦ Bước 1b)
export function loadMainTemplates(assets) {
  return (mainTemplatesPromise ||= Promise.all(Object.entries(assets).map(async ([k, [file, size]]) => {
    const res = await fetch(new URL(`../../assets/unmark/${file}`, import.meta.url));
    if (!res.ok) throw new Error(`Không tải được alpha map ${file}`);
    const bmp = await createImageBitmap(await res.blob());
    const c = Object.assign(document.createElement('canvas'), { width: size, height: size }), ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0, size, size); bmp.close();
    const { data } = ctx.getImageData(0, 0, size, size); c.width = c.height = 0;
    return [k, { size, data: Float32Array.from({ length: size * size }, (_, p) => Math.max(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]) / 255) }];
  })).then(Object.fromEntries).catch((e) => { mainTemplatesPromise = null; throw e; }));
}

// Dựng khung mask nhị phân hình sao ✦ (α > 0.01) tại đúng vị trí đã khớp
export async function buildStarMaskBox(logo, assets, resizeAlpha) {
  const templates = await loadMainTemplates(assets), base = templates[logo.tpl];
  const alpha = shiftAlpha(resizeAlpha(base.data, base.size, logo.size, logo.tpl), logo.size, logo.dx || 0, logo.dy || 0);
  const patch = new Uint8Array(logo.size * logo.size);
  for (let i = 0; i < alpha.length; i++) if (alpha[i] > 0.01) patch[i] = 255;
  return { x: logo.x, y: logo.y, w: logo.size, h: logo.size, patch };
}
