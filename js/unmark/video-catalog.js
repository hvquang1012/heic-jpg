// Bảng vị trí logo Gemini ✦ trên video Veo / Flow & nhận diện trung vị đa khung (pure JS, chạy trong Worker & Node).
// Port từ GargantuaX/gemini-watermark-remover (src/video/videoWatermarkCatalog.js) – © 2025 Jad, MIT License.
// Alpha map dùng lại assets/unmark/bg_96.png – © 2024 AllenK (Kwyshell), MIT License.
import { NCC_THRESHOLD, SEARCH_RADIUS, resizeAlpha, matchCandidate, scanSizeByGrad, bestGain } from './gemini.js';

export const VIDEO_ALPHA_FILE = 'bg_96.png';
export const VIDEO_ALPHA_SIZE = 96;
export const VIDEO_ALPHA_KEY = 'v1_96';

const REF_SHORT = 1080;

// Cấu hình gốc ở 1080p: logo 72px, lề 108 (standard) / 144 (inset); 720p (scale 2/3) → 48px, lề 72 / 96.
const BASE_CANDS = [
  { id: 'veo-standard', profile: 'Veo standard', size: 72, marginRight: 108, marginBottom: 108, rankWeight: 1 },
  { id: 'veo-inset', profile: 'Veo inset', size: 72, marginRight: 144, marginBottom: 144, rankWeight: 1 },
];

// Biến thể 720p đặc thù xác nhận trong GargantuaX/gemini-watermark-remover (rankWeight nhẹ để không lấn át 48px).
const EXPLICIT_720P = {
  '1280x720': [
    { id: 'veo-720p-compact', profile: 'Veo compact', size: 44, marginRight: 29, marginBottom: 40, rankWeight: 0.96 },
  ],
  '720x1280': [
    { id: 'veo-720x1280-compact', profile: 'Veo compact', size: 44, marginRight: 29, marginBottom: 40, rankWeight: 0.96 },
    { id: 'veo-720x1280-vinset', profile: 'Veo v-inset', size: 35, marginRight: 102, marginBottom: 96, rankWeight: 0.92 },
    { id: 'veo-720x1280-anim24', profile: 'Veo compact 24', size: 24, marginRight: 48, marginBottom: 48, rankWeight: 0.92 },
  ],
};

export const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b), m = s.length >> 1;
  return s.length & 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
};

function toCandidate(spec, w, h, scale = 1) {
  const size = Math.round(spec.size * scale);
  const marginRight = Math.round(spec.marginRight * scale);
  const marginBottom = Math.round(spec.marginBottom * scale);
  return {
    id: spec.id, profile: spec.profile, size, marginRight, marginBottom,
    x: w - marginRight - size, y: h - marginBottom - size,
    tpl: VIDEO_ALPHA_KEY, rankWeight: spec.rankWeight ?? 1,
  };
}

// Danh sách ứng viên vị trí cho khung hình w×h (dọc/ngang đều scale theo cạnh ngắn).
export function getVideoCandidates(w, h) {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return [];
  const scale = Math.min(w, h) / REF_SHORT;
  const raw = BASE_CANDS.map((c) => toCandidate(c, w, h, scale));
  for (const ex of EXPLICIT_720P[`${w}x${h}`] || []) raw.push(toCandidate(ex, w, h, 1));
  const seen = new Set(), out = [];
  for (const c of raw) {
    const key = `${c.size}:${c.marginRight}:${c.marginBottom}`;
    if (c.size < 16 || c.x < 0 || c.y < 0 || c.x + c.size > w || c.y + c.size > h || seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

// Khung ROI góc dưới phải bao mọi ứng viên + đệm tìm kiếm ±8px + dò cỡ 1.25×.
export function getVideoRoiBounds(w, h) {
  const cands = getVideoCandidates(w, h);
  if (!cands.length) return null;
  const maxSize = cands.reduce((m, c) => Math.max(m, c.size), 0);
  const pad = SEARCH_RADIUS + Math.ceil(maxSize * 0.3) + 8;
  let x1 = w, y1 = h, x2 = 0, y2 = 0;
  for (const c of cands) {
    x1 = Math.min(x1, Math.max(0, c.x - pad));
    y1 = Math.min(y1, Math.max(0, c.y - pad));
    x2 = Math.max(x2, Math.min(w, c.x + c.size + pad));
    y2 = Math.max(y2, Math.min(h, c.y + c.size + pad));
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export const getVideoAlpha = (baseTpl, size) => resizeAlpha(baseTpl.data, baseTpl.size, size, VIDEO_ALPHA_KEY);

// Nhận diện 1 vị trí + 1 cỡ + 1 gain cố định bằng trung vị NCC qua tập khung ROI + quét cỡ 0.8–1.25× theo gradient-NCC.
export function detectLogoAcrossFrames(frames, roi, w, h, baseTpl) {
  const cands = getVideoCandidates(w, h);
  if (!cands.length || !frames.length) return { detected: false, score: 0 };
  let best = null;
  for (const cand of cands) {
    const alpha = getVideoAlpha(baseTpl, cand.size), scores = [], rxs = [], rys = [], perFrame = [];
    for (const f of frames) {
      const hit = matchCandidate(f.luma, f.minC, roi.w, roi.h, roi.x, roi.y, cand, alpha);
      scores.push(hit.score); perFrame.push(hit);
      if (hit.score >= 0.25) { rxs.push(hit.rx); rys.push(hit.ry); }
    }
    const medScore = median(scores), medRank = medScore * (cand.rankWeight ?? 1);
    const rx = rxs.length ? Math.round(median(rxs)) : cand.x - roi.x;
    const ry = rys.length ? Math.round(median(rys)) : cand.y - roi.y;
    if (!best || medRank > best.medRank) best = { cand, alpha, medScore, medRank, rx, ry, perFrame };
  }
  let { rx, ry, alpha, medScore, perFrame } = best, size = best.cand.size;
  const gradHits = [], valid = perFrame.filter((x) => x.score >= 0.25).length;
  for (let i = 0; i < frames.length; i++) if (perFrame[i].score >= 0.25) {
    const gHit = scanSizeByGrad(frames[i].luma, roi.w, roi.h, rx, ry, size, baseTpl, VIDEO_ALPHA_KEY);
    if (gHit) gradHits.push(gHit);
  }
  if (valid && gradHits.length >= Math.ceil(valid / 2)) {
    const ns = Math.round(median(gradHits.map((g) => g.size)));
    const nx = Math.round(median(gradHits.map((g) => g.rx))), ny = Math.round(median(gradHits.map((g) => g.ry)));
    if (ns !== size && nx >= 0 && ny >= 0 && nx + ns <= roi.w && ny + ns <= roi.h) {
      const cand2 = { ...best.cand, size: ns, x: roi.x + nx, y: roi.y + ny }, a2 = getVideoAlpha(baseTpl, ns);
      const pf2 = frames.map((f) => matchCandidate(f.luma, f.minC, roi.w, roi.h, roi.x, roi.y, cand2, a2));
      const s2 = median(pf2.map((h) => h.score));
      if (s2 >= medScore - 0.02) { size = ns; rx = nx; ry = ny; alpha = a2; medScore = s2; perFrame = pf2; }
    }
  }
  if (medScore < NCC_THRESHOLD) {
    // TODO(Bước 3b): trả khung giữa clip để người dùng chọn/tô tay vùng logo khi NCC thấp
    return { detected: false, score: medScore };
  }
  const gains = [];
  for (let i = 0; i < frames.length; i++) {
    if (perFrame[i].score >= NCC_THRESHOLD * 0.8) gains.push(bestGain(frames[i].luma, roi.w, rx, ry, size, alpha));
  }
  return { detected: true, x: roi.x + rx, y: roi.y + ry, size, score: medScore, gain: gains.length ? median(gains) : 1, profile: best.cand.profile, alpha };
}
