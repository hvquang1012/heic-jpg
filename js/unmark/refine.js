// Bước 1b: khớp tinh kích thước (s-3..s+3) & sub-pixel (±0.5px) theo tương quan cạnh |∇luma| vs |∇α|,
// hạ gain khi ruột bị xoá quá tối (α ≥ 0.2), và dựng mask dải cạnh (0.01 < α < 0.35) cho LaMa.

export const HALO_CORR_LIMIT = 0.25;
const ALPHA_MIN = 0.002, ALPHA_MAX = 0.99, NOISE_FLOOR = 2.0 / 255;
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

// Bản đồ độ lớn cạnh |∇α| của logo trên lưới (s + 2*pad)²
function buildGradMap(alpha, s, pad = 4) {
  const gw = s + pad * 2, g = new Float32Array(gw * gw);
  const at = (c, r) => (c >= 0 && c < s && r >= 0 && r < s ? alpha[r * s + c] : 0);
  for (let y = 0; y < gw; y++) for (let x = 0, r = y - pad; x < gw; x++) {
    const c = x - pad;
    g[y * gw + x] = Math.hypot(0.5 * (at(c + 1, r) - at(c - 1, r)), 0.5 * (at(c, r + 1) - at(c, r - 1)));
  }
  return { gw, pad, gd: g };
}

// Tương quan chuẩn hoá có sàn nhiễu giữa |∇luma| sau khôi phục và |∇α| của logo
function regCorr(sig, ww, wh, wx0, wy0, gx0, gy0, { gw, pad, gd }) {
  const ox = gx0 - pad, oy = gy0 - pad;
  const x0 = Math.max(wx0 + 1, ox), y0 = Math.max(wy0 + 1, oy), x1 = Math.min(wx0 + ww - 1, ox + gw), y1 = Math.min(wy0 + wh - 1, oy + gw);
  let n = 0, ms = 0, mg = 0, dot = 0, ns = 0, ng = 0;
  for (let y = y0; y < y1; y++) for (let x = x0, sr = (y - wy0) * ww, gr = (y - oy) * gw; x < x1; x++, n++) { ms += sig[sr + x - wx0]; mg += gd[gr + x - ox]; }
  if (n < 16) return 0;
  ms /= n; mg /= n;
  for (let y = y0; y < y1; y++) for (let x = x0, sr = (y - wy0) * ww, gr = (y - oy) * gw; x < x1; x++) {
    const ds = sig[sr + x - wx0] - ms, dg = gd[gr + x - ox] - mg; dot += ds * dg; ns += ds * ds; ng += dg * dg;
  }
  return ng > 1e-9 ? dot / Math.sqrt((ns + n * NOISE_FLOOR * NOISE_FLOOR) * ng) : 0;
}

// Chấm tương quan viền sót: so sánh bản đồ cạnh |∇luma| sau reverse alpha với bản đồ cạnh |∇α| của logo
function measureEdgeCorr(rgba, roiW, roiH, ix, iy, s, alpha, gain, refX, refY, refS, gradC, gradRef) {
  const wx0 = Math.max(0, Math.min(ix, refX) - 5), wy0 = Math.max(0, Math.min(iy, refY) - 5);
  const wx1 = Math.min(roiW, Math.max(ix + s, refX + refS) + 5), wy1 = Math.min(roiH, Math.max(iy + s, refY + refS) + 5);
  const ww = wx1 - wx0, wh = wy1 - wy0, lum = new Float32Array(ww * wh), gl = new Float32Array(ww * wh);
  for (let y = wy0; y < wy1; y++) for (let x = wx0, row = (y - wy0) * ww; x < wx1; x++) {
    const i = (y * roiW + x) * 4; let r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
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
  for (let y = 1; y < wh - 1; y++) for (let x = 1, r = y * ww; x < ww - 1; x++) {
    gl[r + x] = Math.hypot(0.5 * (lum[r + x + 1] - lum[r + x - 1]), 0.5 * (lum[r + ww + x] - lum[r - ww + x]));
  }
  const c1 = Math.abs(regCorr(gl, ww, wh, wx0, wy0, ix, iy, gradC));
  return gradRef ? Math.max(c1, Math.abs(regCorr(gl, ww, wh, wx0, wy0, refX, refY, gradRef))) : c1;
}

const medianArr = (a) => { if (!a.length) return 0; a.sort((x, y) => x - y); return a[a.length >> 1]; };

// Chống xoá quá tay (logo tối, vd 20260616): dùng trung vị bỏ pixel loá trắng để đo residual ruột (α ≥ 0.2)
// Nếu residual ruột âm rõ → giảm gain từng 0.05 đến khi residual ruột ≈ 0
function clampDarkCoreGain(rgba, roiW, roiH, ix, iy, s, alpha, gain) {
  const bgVals = [];
  for (let r = -4; r < s + 4; r++) for (let c = -4, py = iy + r; c < s + 4 && py >= 0 && py < roiH; c++) {
    const px = ix + c; if (px < 0 || px >= roiW) continue;
    if (c >= 0 && c < s && r >= 0 && r < s && alpha[r * s + c] >= ALPHA_MIN) continue;
    const i = (py * roiW + px) * 4;
    if (Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) >= 245) continue;
    bgVals.push((0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255);
  }
  if (bgVals.length < 16) return gain;
  const bgMed = medianArr(bgVals);
  let maxA = 0; for (let i = 0; i < alpha.length; i++) if (alpha[i] > maxA) maxA = alpha[i];
  const coreTh = Math.min(0.20, maxA * 0.5), peakTh = maxA * 0.8, skirtHi = Math.min(0.18, maxA * 0.35);
  const stats = (g) => {
    const core = [], peak = [], skirt = [];
    for (let r = 0; r < s; r++) for (let c = 0; c < s; c++) {
      const a0 = alpha[r * s + c]; if (a0 < 0.03) continue;
      const i = ((iy + r) * roiW + ix + c) * 4;
      if (Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) >= 245) continue;
      const a = Math.min(ALPHA_MAX, a0 * g), inv = 1 / (1 - a), a255 = a * 255;
      const rv = Math.max(0, Math.min(255, (rgba[i] - a255) * inv)), gv = Math.max(0, Math.min(255, (rgba[i + 1] - a255) * inv)), bv = Math.max(0, Math.min(255, (rgba[i + 2] - a255) * inv));
      const d = (0.299 * rv + 0.587 * gv + 0.114 * bv) / 255 - bgMed;
      if (a0 >= coreTh) core.push(d);
      if (a0 >= peakTh) peak.push(d); else if (a0 < skirtHi) skirt.push(d);
    }
    const cm = medianArr(core), pm = peak.length ? medianArr(peak) : cm, sm = skirt.length ? medianArr(skirt) : 0;
    return { core: cm, dip: pm - sm, cnt: core.length };
  };
  let cur = stats(gain);
  if (cur.cnt < 12 || cur.core >= -0.02 || cur.dip >= -0.012 || stats(0).core <= 0.01) return gain;
  let bestG = gain, bestAbs = Math.abs(cur.core);
  for (let g = +(gain - 0.05).toFixed(3); g >= 0.40; g = +(g - 0.05).toFixed(3)) {
    const st = stats(g), ab = Math.abs(st.core);
    if (ab < bestAbs) { bestAbs = ab; bestG = g; }
    if (st.core >= -0.004) break;
  }
  return bestG;
}

// Luôn quét khớp tinh cỡ s-3..s+3 & ±0.5px quanh (rx0, ry0) theo |tương quan cạnh |∇α|| nhỏ nhất
export function refineRemoval(rgba, luma, roiW, roiH, hit, baseTpl, { resizeAlpha, bestGain, applyRemoval }, { passed, smooth }) {
  const { size: s0, rx: rx0, ry: ry0, alpha: a0, tpl } = hit;
  const g0 = passed || hit.useSnap ? bestGain(luma, roiW, rx0, ry0, s0, a0) : 1, grad0 = buildGradMap(a0, s0, 4);
  const baseCorr = measureEdgeCorr(rgba, roiW, roiH, rx0, ry0, s0, a0, g0, rx0, ry0, s0, grad0, null);
  let pick = { size: s0, ix: rx0, iy: ry0, dx: 0, dy: 0, alpha: a0, gain: g0, corr: baseCorr, cost: baseCorr };

  if (passed && baseTpl) {
    const cx0 = rx0 + s0 / 2, cy0 = ry0 + s0 / 2, seen = new Set(), bySize = new Map();
    const evalCand = (sz, aS, gradS, dcx, dcy) => {
      const fx = Math.round((cx0 - sz / 2 + dcx) * 2) / 2, fy = Math.round((cy0 - sz / 2 + dcy) * 2) / 2;
      const ix = Math.floor(fx), iy = Math.floor(fy), dx = fx - ix, dy = fy - iy;
      if (ix < 0 || iy < 0 || ix + sz > roiW || iy + sz > roiH) return null;
      const key = `${sz}:${ix}:${iy}:${dx}:${dy}`;
      if (seen.has(key)) return null; seen.add(key);
      const a = shiftAlpha(aS, sz, dx, dy), gr = dx || dy ? buildGradMap(a, sz, 4) : gradS;
      const g = bestGain(luma, roiW, ix, iy, sz, a);
      const corr = measureEdgeCorr(rgba, roiW, roiH, ix, iy, sz, a, g, rx0, ry0, s0, gr, grad0);
      const cost = corr + 0.008 * (Math.abs(sz - s0) + Math.hypot(dcx, dcy));
      return { size: sz, ix, iy, dx, dy, dcx, dcy, alpha: a, alphaS: aS, gradS, gain: g, corr, cost };
    };
    for (let sz = Math.max(12, s0 - 3); sz <= s0 + 3; sz++) {
      const aS = resizeAlpha(baseTpl.data, baseTpl.size, sz, tpl), gradS = sz === s0 ? grad0 : buildGradMap(aS, sz, 4);
      for (let dcy = -1; dcy <= 1; dcy++) for (let dcx = -1; dcx <= 1; dcx++) {
        const c = evalCand(sz, aS, gradS, dcx, dcy); if (c && (!bySize.has(sz) || c.cost < bySize.get(sz).cost)) bySize.set(sz, c);
      }
    }
    let best = [...bySize.values()].sort((a, b) => a.cost - b.cost)[0] || pick;
    for (const sd of bySize.values()) {
      for (const [bx0, by0] of [[sd.dcx, sd.dcy], [0, 0]]) {
        for (let sy = -0.5; sy <= 0.5; sy += 0.5) for (let sx = -0.5; sx <= 0.5; sx += 0.5) {
          const c = evalCand(sd.size, sd.alphaS, sd.gradS, bx0 + sx, by0 + sy); if (c && c.cost < best.cost) best = c;
        }
      }
    }
    // Chỉ rời vị trí gốc (rx0, ry0, s0) khi biến thể mới giảm tương quan viền rõ rệt (tránh dịch nhầm trên ảnh sạch/nhiều chữ)
    if (best.corr < baseCorr * 0.78 && baseCorr - best.corr >= 0.05) pick = best;
  }

  const finalGain = passed ? clampDarkCoreGain(rgba, roiW, roiH, pick.ix, pick.iy, pick.size, pick.alpha, pick.gain) : pick.gain;
  applyRemoval(rgba, roiW, roiH, pick.ix, pick.iy, pick.size, pick.alpha, finalGain, smooth);
  const residual = measureEdgeCorr(rgba, roiW, roiH, pick.ix, pick.iy, pick.size, pick.alpha, 0, pick.ix, pick.iy, pick.size, buildGradMap(pick.alpha, pick.size, 4), null);
  return { size: pick.size, rx: pick.ix, ry: pick.iy, dx: pick.dx, dy: pick.dy, gain: finalGain, residual, hasHalo: passed && residual > HALO_CORR_LIMIT };
}

// Nạp alpha map trên main thread (dùng cho dự phòng Safari cũ và dựng mask dải cạnh Bước 1b)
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

// Dựng mask nhị phân DẢI CẠNH rỗng ruột (theo |∇α| + ngưỡng tỉ lệ tâm sao) – giữ nguyên ruột reverse alpha
export async function buildEdgeMaskBox(logo, assets, resizeAlpha) {
  const templates = await loadMainTemplates(assets), base = templates[logo.tpl], s = logo.size;
  const alpha = shiftAlpha(resizeAlpha(base.data, base.size, s, logo.tpl), s, logo.dx || 0, logo.dy || 0);
  let maxA = 0; for (let i = 0; i < alpha.length; i++) if (alpha[i] > maxA) maxA = alpha[i];
  const refA = alpha[(s >> 1) * s + (s >> 1)] || maxA, lo = Math.max(0.035, refA * 0.12), hi = refA * 0.78, gTh = refA * 0.08;
  const { gw, pad, gd } = buildGradMap(alpha, s, 1), patch = new Uint8Array(s * s);
  for (let r = 0; r < s; r++) for (let c = 0; c < s; c++) {
    const a = alpha[r * s + c], g = gd[(r + pad) * gw + c + pad];
    if (g > gTh || (a > lo && a < hi)) patch[r * s + c] = 255;
  }
  return { x: logo.x, y: logo.y, w: s, h: s, patch };
}
