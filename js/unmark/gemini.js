// Nhận diện NCC & khôi phục logo spark ✦ Gemini (V1/V2) bằng reverse alpha blending.
// Module JS thuần (không dùng DOM): chạy trong Web Worker và script kiểm thử Node.
import { refineRemoval } from './refine.js';

export const ALPHA_MIN = 0.002, ALPHA_MAX = 0.99, NCC_THRESHOLD = 0.35, SEARCH_RADIUS = 8;
export const ASSETS = { v1_48: ['bg_48.png', 48], v1_96: ['bg_96.png', 96], v2_36: ['bg_v2_36.png', 36], v2_96: ['bg_v2_96.png', 96] };
const ONE_K_REFS = [[1200, 896], [896, 1200], [1264, 848], [848, 1264], [1376, 768], [768, 1376]];
const GAINS = [0.5, 0.65, 0.82, 0.94, 1.0, 1.15, 1.3, 1.45, 1.6];
const resizeCache = new Map(), gradCache = new Map();

function v2SmallFormula(w, h) {
  const longSide = Math.max(w, h), shortSide = Math.min(w, h);
  const base = longSide > 1100 ? [2752, 2816, 2848].reduce((a, b) => (Math.abs(2 * longSide - b) < Math.abs(2 * longSide - a) ? b : a)) : shortSide >= 566 ? 2752 : shortSide >= 550 ? 2816 : 2848;
  const s = longSide / base, ideal = Math.round(96 * s), size = ideal <= 40 ? 36 : ideal;
  return { profile: 'V2', size, margin: Math.round(192 * s), tpl: size === 36 ? 'v2_36' : 'v2_96' };
}

// Danh sách ứng viên vị trí (thử V2 trước, rồi V1 – tham chiếu allenk + GargantuaX)
export function getCandidates(w, h, mode = 'auto') {
  const large = w > 1024 && h > 1024, raw = [];
  if (mode === 'auto' || mode === 'v2') {
    if (large) {
      raw.push({ profile: 'V2', size: 96, margin: 192, tpl: 'v2_96' });
      if ((w === 2048 && h === 2048) || (w === 2400 && h === 1792)) raw.push({ profile: 'V2', size: 48, margin: 96, tpl: 'v2_96' });
    } else {
      raw.push({ profile: 'V2', size: 48, margin: 96, tpl: 'v2_96' }, v2SmallFormula(w, h));
      for (const [rw, rh] of ONE_K_REFS) { const sx = w / rw, sc = (sx + h / rh) / 2; if (sc >= 0.5 && sc < 0.96 && Math.abs(w / h - rw / rh) / (rw / rh) <= 0.02) { raw.push({ profile: 'V2', size: Math.ceil(48 * sc), margin: Math.round(96 * sx), tpl: 'v2_96' }); break; } }
    }
  }
  if (mode === 'auto' || mode === 'v1') raw.push(large ? { profile: 'V1', size: 96, margin: 64, tpl: 'v1_96' } : { profile: 'V1', size: 48, margin: 32, tpl: 'v1_48' });
  const seen = new Set(), out = [];
  for (const c of raw) { const x = w - c.margin - c.size, y = h - c.margin - c.size, key = `${c.size}:${c.margin}:${c.tpl}`; if (c.size >= 12 && x >= 0 && y >= 0 && !seen.has(key)) { seen.add(key); out.push({ ...c, x, y }); } }
  return out;
}

// Khung cắt góc phải dưới đủ bao mọi ứng viên + tìm kiếm ±8px + dò size 1.25×
export function getRoiBounds(w, h, mode = 'auto') {
  const cands = getCandidates(w, h, mode); if (!cands.length) return null;
  const pad = SEARCH_RADIUS + 20;
  let x1 = w, y1 = h, x2 = 0, y2 = 0;
  for (const c of cands) { x1 = Math.min(x1, Math.max(0, c.x - pad)); y1 = Math.min(y1, Math.max(0, c.y - pad)); x2 = Math.max(x2, Math.min(w, c.x + c.size + pad)); y2 = Math.max(y2, Math.min(h, c.y + c.size + pad)); }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// Thu/phóng alpha map bằng tích phân diện tích (tương đương cv::INTER_AREA)
export function resizeAlpha(src, srcSize, dstSize, cacheKey) {
  if (srcSize === dstSize) return src;
  const k = cacheKey ? `${cacheKey}:${dstSize}` : ''; if (k && resizeCache.has(k)) return resizeCache.get(k);
  const out = new Float32Array(dstSize * dstSize), scale = srcSize / dstSize;
  for (let y = 0; y < dstSize; y++) {
    const y0 = y * scale, y1 = (y + 1) * scale, iy0 = Math.floor(y0), iy1 = Math.min(srcSize - 1, Math.floor(y1 - 1e-6));
    for (let x = 0; x < dstSize; x++) {
      const x0 = x * scale, x1 = (x + 1) * scale, ix0 = Math.floor(x0), ix1 = Math.min(srcSize - 1, Math.floor(x1 - 1e-6));
      let sum = 0, area = 0;
      for (let sy = iy0; sy <= iy1; sy++) for (let sx = ix0, wy = Math.min(y1, sy + 1) - Math.max(y0, sy); sx <= ix1; sx++) { const wt = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx)); sum += src[sy * srcSize + sx] * wt; area += wt; }
      out[y * dstSize + x] = area > 0 ? sum / area : 0;
    }
  }
  if (k) resizeCache.set(k, out); return out;
}

function boxBlur(src, s, r) {
  const pass = (inp, vert) => {
    const out = new Float32Array(s * s);
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      let sum = 0, n = 0, a = vert ? y : x;
      for (let k = Math.max(0, a - r); k <= Math.min(s - 1, a + r); k++, n++) sum += inp[vert ? k * s + x : y * s + k];
      out[y * s + x] = sum / n;
    }
    return out;
  };
  return pass(pass(src, false), true);
}

export function rawNcc(a, b) {
  let ma = 0, mb = 0, dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  for (let i = 0; i < a.length; i++) { const da = a[i] - ma, db = b[i] - mb; dot += da * db; na += da * da; nb += db * db; }
  return na > 1e-9 && nb > 1e-9 ? dot / Math.sqrt(na * nb) : 0;
}

// Chấm điểm kết hợp: NCC thô + NCC high-pass bỏ vùng loá trắng + kiểm tra cận dưới vật lý
function scorePatch(luma, minC, roiW, ox, oy, s, alpha, bgA) {
  const n = s * s, pL = new Float32Array(n), pM = new Float32Array(n);
  let core = 0, viol = 0;
  for (let r = 0; r < s; r++) for (let c = 0, b = (oy + r) * roiW + ox; c < s; c++) {
    const k = r * s + c, a = alpha[k], m = minC[b + c]; pL[k] = luma[b + c]; pM[k] = m;
    if (a >= 0.20) { core++; if (m + 0.03 < a * 0.60) viol++; }
  }
  if (core && viol / core > 0.08) return 0;
  const rad = Math.max(4, Math.round(s / 6));
  const wNcc = (sig) => {
    const bg = boxBlur(sig, s, rad), xs = new Float32Array(n), ys = new Float32Array(n), ws = new Float32Array(n);
    let sw = 0, mx = 0, my = 0, dot = 0, nx = 0, ny = 0;
    for (let i = 0; i < n; i++) { const hr = Math.max(0, 0.96 - bg[i]), w = hr * hr; ws[i] = w; xs[i] = sig[i] - bg[i]; ys[i] = (alpha[i] - bgA[i]) * Math.max(0.1, 1 - bg[i]); sw += w; mx += w * xs[i]; my += w * ys[i]; }
    if (sw < 1) return 0; mx /= sw; my /= sw;
    for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my, w = ws[i]; dot += w * dx * dy; nx += w * dx * dx; ny += w * dy * dy; }
    return nx > 1e-9 && ny > 1e-9 ? dot / Math.sqrt(nx * ny) : 0;
  };
  const hp = Math.max(wNcc(pL), wNcc(pM));
  return Math.max(hp, Math.min(rawNcc(pL, alpha), hp + 0.2));
}

// Quét chọn vị trí snap, chỉ dịch khỏi (0,0) khi vượt ngưỡng tin cậy rõ rệt
export function matchCandidate(luma, minC, roiW, roiH, roiX, roiY, cand, alpha) {
  const s = cand.size, cx = cand.x - roiX, cy = cand.y - roiY, bgA = boxBlur(alpha, s, Math.max(4, Math.round(s / 6)));
  const zeroScore = scorePatch(luma, minC, roiW, cx, cy, s, alpha, bgA), rad = s <= 48 ? 4 : SEARCH_RADIUS, patch = new Float32Array(s * s);
  let best = zeroScore, bx = cx, by = cy, topRaw = -1, tx = cx, ty = cy;
  for (let y = Math.max(0, cy - rad); y <= Math.min(roiH - s, cy + rad); y++) for (let x = Math.max(0, cx - rad); x <= Math.min(roiW - s, cx + rad); x++) {
    for (let r = 0; r < s; r++) patch.set(luma.subarray((y + r) * roiW + x, (y + r) * roiW + x + s), r * s);
    const sc = rawNcc(patch, alpha); if (sc > topRaw) { topRaw = sc; tx = x; ty = y; }
  }
  if (tx !== cx || ty !== cy) { const shifted = scorePatch(luma, minC, roiW, tx, ty, s, alpha, bgA); if (shifted >= 0.50 && shifted >= zeroScore + 0.06) { best = shifted; bx = tx; by = ty; } }
  return { score: best, rank: best * (s === 36 ? 0.92 : 1), rx: bx, ry: by, cx, cy };
}

// Độ lớn gradient |∇| sai phân trung tâm & quét cỡ 0.8·s0..1.25·s0 theo tâm cố định (logo ≥ 64px dò thô 2px + tinh ±1px)
function gradMag(buf, s, key) {
  if (key && gradCache.has(key)) return gradCache.get(key);
  const out = new Float32Array(s * s);
  for (let r = 1; r < s - 1; r++) for (let c = 1, k = r * s + 1; c < s - 1; c++, k++) out[k] = Math.hypot(buf[k + 1] - buf[k - 1], buf[k + s] - buf[k - s]);
  if (key) gradCache.set(key, out); return out;
}
export function scanSizeByGrad(luma, roiW, roiH, rx0, ry0, s0, base, tpl) {
  const roiG = new Float32Array(roiW * roiH);
  for (let y = 1; y < roiH - 1; y++) for (let x = 1, k = y * roiW + 1; x < roiW - 1; x++, k++) roiG[k] = Math.hypot(luma[k + 1] - luma[k - 1], luma[k + roiW] - luma[k - roiW]);
  const cx = rx0 + s0 / 2, cy = ry0 + s0 / 2, sMin = Math.max(12, Math.round(0.8 * s0)), sMax = Math.round(1.25 * s0), memo = new Map();
  const evalSize = (s) => {
    if (memo.has(s)) return memo.get(s);
    const alpha = resizeAlpha(base.data, base.size, s, tpl), gA = gradMag(alpha, s, `${tpl}:${s}`), pG = new Float32Array(s * s);
    let best = { size: s, alpha, rx: rx0, ry: ry0, score: -1 };
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const x = Math.round(cx + dx - s / 2), y = Math.round(cy + dy - s / 2); if (x < 0 || y < 0 || x + s > roiW || y + s > roiH) continue;
      for (let r = 1; r < s - 1; r++) pG.set(roiG.subarray((y + r) * roiW + x + 1, (y + r) * roiW + x + s - 1), r * s + 1);
      const sc = rawNcc(pG, gA); if (sc > best.score) best = { size: s, alpha, rx: x, ry: y, score: sc };
    }
    memo.set(s, best); return best;
  };
  const baseHit = evalSize(s0), step = s0 >= 64 ? 2 : 1; let top = baseHit;
  for (let s = sMin; s <= sMax; s += step) { const h = evalSize(s); if (h.score > top.score) top = h; }
  if (step > 1) for (const s of [top.size - 1, top.size + 1]) if (s >= sMin && s <= sMax) { const h = evalSize(s); if (h.score > top.score) top = h; }
  return top.size !== s0 && top.score > baseHit.score + 0.04 ? top : null;
}

// Tự cân chỉnh gain theo |residual NCC| nhỏ nhất để khớp cả biến thể đậm/nhạt V1/V2
export function bestGain(luma, roiW, rx, ry, s, alpha) {
  const patch = new Float32Array(s * s), test = new Float32Array(s * s);
  for (let r = 0; r < s; r++) patch.set(luma.subarray((ry + r) * roiW + rx, (ry + r) * roiW + rx + s), r * s);
  let pick = 1, minErr = Infinity;
  for (const g of GAINS) {
    for (let i = 0; i < patch.length; i++) { const a = alpha[i] < ALPHA_MIN ? 0 : Math.min(ALPHA_MAX, alpha[i] * g); test[i] = a ? Math.max(0, Math.min(1, (patch[i] - a) / (1 - a))) : patch[i]; }
    const err = Math.abs(rawNcc(test, alpha)) + 0.025 * Math.abs(g - 1); if (err < minErr) { minErr = err; pick = g; }
  }
  return pick;
}

const median9 = (b) => { for (let i = 1; i < 9; i++) { const v = b[i]; let j = i - 1; while (j >= 0 && b[j] > v) b[j + 1] = b[j--]; b[j + 1] = v; } return b[4]; };

// Reverse alpha blending + (tuỳ chọn) làm mịn viền bằng trung vị 3×3 tại pixel α > 0.05 lệch nhiều
export function applyRemoval(rgba, roiW, roiH, rx, ry, s, alpha, gain, smooth) {
  for (let r = 0; r < s; r++) for (let c = 0; c < s; c++) {
    const a0 = alpha[r * s + c]; if (a0 < ALPHA_MIN) continue;
    const a = Math.min(ALPHA_MAX, a0 * gain), inv = 1 / (1 - a), a255 = a * 255, idx = ((ry + r) * roiW + rx + c) * 4;
    for (let ch = 0; ch < 3; ch++) rgba[idx + ch] = Math.max(0, Math.min(255, Math.round((rgba[idx + ch] - a255) * inv)));
  }
  if (!smooth) return;
  const src = new Uint8ClampedArray(rgba), w0 = new Float32Array(9), w1 = new Float32Array(9), w2 = new Float32Array(9), dv = new Float32Array(9);
  for (let r = 0; r < s; r++) for (let c = 0, py = ry + r; c < s && py >= 1 && py < roiH - 1; c++) {
    const px = rx + c; if (alpha[r * s + c] <= 0.05 || px < 1 || px >= roiW - 1) continue;
    for (let k = 0, dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++, k++) { const i = ((py + dy) * roiW + px + dx) * 4; w0[k] = src[i]; w1[k] = src[i + 1]; w2[k] = src[i + 2]; }
    const m0 = median9(w0), m1 = median9(w1), m2 = median9(w2), cur = (py * roiW + px) * 4;
    const diff = Math.max(Math.abs(src[cur] - m0), Math.abs(src[cur + 1] - m1), Math.abs(src[cur + 2] - m2));
    if (diff <= 18) continue;
    for (let k = 0, dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++, k++) { const i = ((py + dy) * roiW + px + dx) * 4; dv[k] = Math.max(Math.abs(src[i] - m0), Math.abs(src[i + 1] - m1), Math.abs(src[i + 2] - m2)); }
    if (diff > Math.max(18, 2.5 * median9(dv))) { rgba[cur] = m0; rgba[cur + 1] = m1; rgba[cur + 2] = m2; }
  }
}

export function processGeminiRoi(rgba, { roiX, roiY, roiW, roiH, imgW, imgH, profile = 'auto', force = false, smooth = true }, templates) {
  const cands = getCandidates(imgW, imgH, profile); if (!cands.length) return { detected: false, score: 0 };
  const luma = new Float32Array(roiW * roiH), minC = new Float32Array(roiW * roiH);
  for (let i = 0, p = 0; p < luma.length; i += 4, p++) { luma[p] = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) / 255; minC[p] = Math.min(rgba[i], rgba[i + 1], rgba[i + 2]) / 255; }
  let best = null;
  for (const cand of cands) { const base = templates[cand.tpl]; if (!base) continue; const alpha = resizeAlpha(base.data, base.size, cand.size, cand.tpl), hit = matchCandidate(luma, minC, roiW, roiH, roiX, roiY, cand, alpha); if (!best || hit.rank > best.rank) best = { cand, alpha, ...hit }; }
  if (!best || (best.score < NCC_THRESHOLD && !force)) return { detected: false, score: best?.score || 0 };
  const passed = best.score >= NCC_THRESHOLD, useSnap = passed || best.score >= 0.25;
  let rx = useSnap ? best.rx : best.cx, ry = useSnap ? best.ry : best.cy, size = best.cand.size, alpha = best.alpha;
  if (useSnap && templates[best.cand.tpl]) {
    const hit = scanSizeByGrad(luma, roiW, roiH, rx, ry, size, templates[best.cand.tpl], best.cand.tpl);
    if (hit) { size = hit.size; alpha = hit.alpha; rx = hit.rx; ry = hit.ry; best.cand = { ...best.cand, size }; best.alpha = alpha; best.rx = rx; best.ry = ry; }
  }
  const ref = refineRemoval(rgba, luma, roiW, roiH, { size, rx, ry, alpha, tpl: best.cand.tpl, useSnap }, templates[best.cand.tpl], { resizeAlpha, bestGain, applyRemoval }, { passed, smooth });
  return { detected: true, forced: !passed, profile: best.cand.profile, tpl: best.cand.tpl, size: ref.size, score: best.score, gain: ref.gain, x: roiX + ref.rx, y: roiY + ref.ry, dx: ref.dx, dy: ref.dy, residual: ref.residual, hasHalo: ref.hasHalo };
}
