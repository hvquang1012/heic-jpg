// Vá ô logo trực tiếp trên buffer YUV (NV12/I420) theo đúng visibleRect + colorSpace; fallback Canvas tự đổi RGBA→I420 BT.709 limited.
import { applyRemoval } from './gemini.js';

const PATCH_PAD = 32;
export const BT709_LIMITED = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
export const EMPTY_COLOR_SPACE = { primaries: null, transfer: null, matrix: null, fullRange: null };
const clamp8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

export const isHdrTransfer = (transfer) => /^(pq|smpte2084|hlg|arib-std-b67)$/i.test(String(transfer || ''));

export function resolveColorSpace(cs, width, height) {
  const def = width >= 1280 || height >= 720 ? 'bt709' : 'smpte170m';
  const matrix = cs?.matrix || def, is601 = matrix === 'smpte170m' || matrix === 'bt470bg';
  return { primaries: cs?.primaries || (is601 ? 'smpte170m' : def), transfer: cs?.transfer || (is601 ? 'smpte170m' : 'bt709'), matrix, fullRange: Boolean(cs?.fullRange) };
}

function matrixCoeffs(matrix) {
  if (matrix === 'smpte170m' || matrix === 'bt470bg') return [0.299, 0.587, 0.114];
  if (matrix === 'bt2020-ncl' || matrix === 'bt2020-cl') return [0.2627, 0.678, 0.0593];
  if (matrix === 'smpte240m') return [0.212, 0.701, 0.087];
  if (matrix === 'fcc') return [0.3, 0.59, 0.11];
  return [0.2126, 0.7152, 0.0722];
}

// Gỡ thẻ màu ép buộc (BT.709) trong VUI của SPS (avcC) → đặt primaries/transfer/matrix = 2 (Unspecified) cho nguồn không gắn thẻ
function stripSpsColor(sps) {
  const rbsp = [];
  for (let i = 0; i < sps.length; i++) if (!(i >= 2 && sps[i] === 3 && sps[i - 1] === 0 && sps[i - 2] === 0)) rbsp.push(sps[i]);
  const buf = Uint8Array.from(rbsp); let p = 0;
  const rBit = () => (buf[p >> 3] >> (7 - (p++ & 7))) & 1;
  const rBits = (n) => { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | rBit(); return v; };
  const wBits = (pos, n, val) => { for (let i = 0; i < n; i++) { const b = (val >> (n - 1 - i)) & 1, q = pos + i; if (b) buf[q >> 3] |= 1 << (7 - (q & 7)); else buf[q >> 3] &= ~(1 << (7 - (q & 7))); } };
  const rUE = () => { let z = 0; while (p < buf.length * 8 && !rBit()) z++; return z ? ((1 << z) - 1 + rBits(z)) : 0; };
  const rSE = () => { const v = rUE(); return v & 1 ? (v + 1) >> 1 : -(v >> 1); };
  if ((rBits(8) & 0x1f) !== 7) return sps;
  const prof = rBits(8); rBits(16); rUE();
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135, 144].includes(prof)) {
    const cf = rUE(); if (cf === 3) rBit(); rUE(); rUE(); rBit();
    if (rBit()) for (let i = 0; i < (cf !== 3 ? 8 : 12); i++) if (rBit()) {
      for (let j = 0, sz = i < 6 ? 16 : 64, last = 8, next = 8; j < sz; j++) { if (next) next = (last + rSE() + 256) & 255; last = next || last; }
    }
  }
  rUE(); const poc = rUE();
  if (poc === 0) rUE(); else if (poc === 1) { rBit(); rSE(); rSE(); for (let n = rUE(); n--; ) rSE(); }
  rUE(); rBit(); rUE(); rUE(); if (!rBit()) rBit(); rBit();
  if (rBit()) { rUE(); rUE(); rUE(); rUE(); }
  if (!rBit()) return sps;
  if (rBit() && rBits(8) === 255) rBits(32);
  if (rBit()) rBit();
  if (!rBit()) return sps;
  rBits(3); wBits(p, 1, 0); rBit();
  if (rBit()) wBits(p, 24, (2 << 16) | (2 << 8) | 2);
  const out = []; let zeros = 0;
  for (let i = 0; i < buf.length; i++) { const b = buf[i]; if (zeros === 2 && b <= 3) { out.push(3); zeros = 0; } out.push(b); zeros = b === 0 ? zeros + 1 : 0; }
  return Uint8Array.from(out);
}

export function stripAvcDescColor(desc) {
  if (!desc) return desc;
  const u8 = desc instanceof Uint8Array ? desc : new Uint8Array(desc instanceof ArrayBuffer ? desc : desc.buffer, desc.byteOffset || 0, desc.byteLength);
  if (u8.length < 8 || u8[0] !== 1) return desc;
  const out = [...u8.subarray(0, 6)]; let pos = 6;
  for (let i = 0, n = u8[5] & 0x1f; i < n; i++) {
    const len = (u8[pos] << 8) | u8[pos + 1]; pos += 2;
    const patched = stripSpsColor(u8.subarray(pos, pos + len)); pos += len;
    out.push((patched.length >> 8) & 255, patched.length & 255, ...patched);
  }
  for (let i = pos; i < u8.length; i++) out.push(u8[i]);
  return Uint8Array.from(out);
}

// Giải mã YUV → RGBA chỉ trong ô vá (layout của copyTo có gốc (0, 0) tại visibleRect)
function yuvPatchToRgba(view, layout, fmt, patch, cs, rgba) {
  const [kr, kg, kb] = matrixCoeffs(cs.matrix);
  const rv = 2 * (1 - kr), bu = 2 * (1 - kb), gu = (2 * kb * (1 - kb)) / kg, gv = (2 * kr * (1 - kr)) / kg;
  const y0 = layout[0].offset, ys = layout[0].stride, p1 = layout[1].offset, s1 = layout[1].stride;
  const isNv12 = fmt === 'NV12', p2 = isNv12 ? 0 : layout[2].offset, s2 = isNv12 ? 0 : layout[2].stride;
  const yBias = cs.fullRange ? 0 : 16, yInv = cs.fullRange ? 1 / 255 : 1 / 219, cInv = cs.fullRange ? 1 / 255 : 1 / 224;
  for (let ry = 0; ry < patch.h; ry++) {
    const fy = patch.y + ry, yRow = y0 + fy * ys, cy = fy >> 1;
    for (let rx = 0; rx < patch.w; rx++) {
      const fx = patch.x + rx, cx = fx >> 1, Y = view[yRow + fx];
      let U, V;
      if (isNv12) { const uv = p1 + cy * s1 + (cx << 1); U = view[uv]; V = view[uv + 1]; }
      else { U = view[p1 + cy * s1 + cx]; V = view[p2 + cy * s2 + cx]; }
      const ey = (Y - yBias) * yInv, ecb = (U - 128) * cInv, ecr = (V - 128) * cInv, i = (ry * patch.w + rx) * 4;
      rgba[i] = clamp8(255 * (ey + rv * ecr)); rgba[i + 1] = clamp8(255 * (ey - gu * ecb - gv * ecr));
      rgba[i + 2] = clamp8(255 * (ey + bu * ecb)); rgba[i + 3] = 255;
    }
  }
}

// Ghi ngược RGBA → YUV chỉ cho các khối 2×2 có điểm ảnh thay đổi (pixel chưa sửa giữ nguyên byte gốc)
function rgbaPatchToYuv(rgba, before, view, layout, fmt, patch, cs) {
  const [kr, kg, kb] = matrixCoeffs(cs.matrix), inv2b = 0.5 / (1 - kb), inv2r = 0.5 / (1 - kr);
  const y0 = layout[0].offset, ys = layout[0].stride, p1 = layout[1].offset, s1 = layout[1].stride;
  const isNv12 = fmt === 'NV12', p2 = isNv12 ? 0 : layout[2].offset, s2 = isNv12 ? 0 : layout[2].stride;
  const yBias = cs.fullRange ? 0 : 16, yScale = cs.fullRange ? 255 : 219, cScale = cs.fullRange ? 255 : 224;
  for (let by = 0; by < patch.h; by += 2) for (let bx = 0; bx < patch.w; bx += 2) {
    let dirty = false;
    for (let dy = 0; dy < 2 && !dirty; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = ((by + dy) * patch.w + bx + dx) * 4;
      if (rgba[i] !== before[i] || rgba[i + 1] !== before[i + 1] || rgba[i + 2] !== before[i + 2]) { dirty = true; break; }
    }
    if (!dirty) continue;
    let sumCb = 0, sumCr = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const i = ((by + dy) * patch.w + bx + dx) * 4, r = rgba[i] / 255, g = rgba[i + 1] / 255, b = rgba[i + 2] / 255;
      const ey = kr * r + kg * g + kb * b;
      sumCb += (b - ey) * inv2b; sumCr += (r - ey) * inv2r;
      if (rgba[i] !== before[i] || rgba[i + 1] !== before[i + 1] || rgba[i + 2] !== before[i + 2]) view[y0 + (patch.y + by + dy) * ys + patch.x + bx + dx] = clamp8(yBias + yScale * ey);
    }
    const u8 = clamp8(128 + cScale * (sumCb * 0.25)), v8 = clamp8(128 + cScale * (sumCr * 0.25));
    const cy = (patch.y + by) >> 1, cx = (patch.x + bx) >> 1;
    if (isNv12) { const uv = p1 + cy * s1 + (cx << 1); view[uv] = u8; view[uv + 1] = v8; }
    else { view[p1 + cy * s1 + cx] = u8; view[p2 + cy * s2 + cx] = v8; }
  }
}

// Đổi toàn khung RGBA (fallback canvas) sang I420 BT.709 limited bằng JS để không bị Chrome encode lệch sang BT.601
function rgbaToI420Bt709(full, w, h, out) {
  const ySize = w * h, cw = w >> 1, uOff = ySize, vOff = ySize + cw * (h >> 1);
  for (let by = 0; by < h; by += 2) for (let bx = 0; bx < w; bx += 2) {
    let sCb = 0, sCr = 0;
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
      const y = by + dy, x = bx + dx, i = (y * w + x) * 4;
      const r = full[i] / 255, g = full[i + 1] / 255, b = full[i + 2] / 255, ey = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      out[y * w + x] = clamp8(16 + 219 * ey); sCb += (b - ey) / 1.8556; sCr += (r - ey) / 1.5748;
    }
    const ci = (by >> 1) * cw + (bx >> 1);
    out[uOff + ci] = clamp8(128 + 56 * sCb); out[vOff + ci] = clamp8(128 + 56 * sCr);
  }
}

export function createFramePatcher({ width, height, logo, smooth, hasColorTag = true }) {
  const px0 = Math.max(0, (logo.x - PATCH_PAD) & ~1), py0 = Math.max(0, (logo.y - PATCH_PAD) & ~1);
  const px1 = Math.min(width, (logo.x + logo.size + PATCH_PAD + 1) & ~1), py1 = Math.min(height, (logo.y + logo.size + PATCH_PAD + 1) & ~1);
  const patch = { x: px0, y: py0, w: px1 - px0, h: py1 - py0 }, rgba = new Uint8ClampedArray(patch.w * patch.h * 4);
  const zoomSrc = new OffscreenCanvas(patch.w, patch.h), zSrcCtx = zoomSrc.getContext('2d');
  const zoomDst = new OffscreenCanvas(patch.w * 3, patch.h * 3), zDstCtx = zoomDst.getContext('2d');
  let yuvBuf = null, fbCv = null, fbCtx = null;

  const zoom3x = (buf) => {
    zSrcCtx.putImageData(new ImageData(new Uint8ClampedArray(buf), patch.w, patch.h), 0, 0);
    zDstCtx.imageSmoothingEnabled = false; zDstCtx.drawImage(zoomSrc, 0, 0, zoomDst.width, zoomDst.height);
    return zoomDst.convertToBlob({ type: 'image/png' });
  };
  const ensureBuf = (need) => (!yuvBuf || yuvBuf.byteLength < need ? (yuvBuf = new Uint8Array(need)) : yuvBuf).subarray(0, need);

  const state = {
    patch, colorSpace: null, outputColorSpace: null, isHdr: false, fallbackReason: null,
    async process(sample, { takeShot, usTs, usDur }) {
      const vf = sample.toVideoFrame();
      try {
        const cs = resolveColorSpace(vf.colorSpace, width, height);
        state.colorSpace ||= cs;
        if (isHdrTransfer(vf.colorSpace?.transfer)) state.isHdr = true;
        const canYuv = (vf.format === 'NV12' || vf.format === 'I420' || vf.format === 'I420A') && !sample.rotation && !sample.flip;
        if (canYuv) {
          const visW = vf.visibleRect?.width || width, visH = vf.visibleRect?.height || height;
          const view = ensureBuf(vf.allocationSize()), layout = await vf.copyTo(view);
          yuvPatchToRgba(view, layout, vf.format, patch, cs, rgba);
          const before = rgba.slice(), beforeP = takeShot ? zoom3x(before) : null;
          // TODO(Bước 3b): tinh chỉnh α từng khung (0.9..1.1×, kẹp ±0.05) chống nhấp nháy
          applyRemoval(rgba, patch.w, patch.h, logo.x - patch.x, logo.y - patch.y, logo.size, logo.alpha, logo.gain, smooth);
          // TODO(Bước 3b): đo residual viền và chạy LaMa WebGPU theo lô ô vá khi còn viền
          rgbaPatchToYuv(rgba, before, view, layout, vf.format, patch, cs);
          state.outputColorSpace = hasColorTag ? cs : null;
          const init = { format: vf.format, codedWidth: visW, codedHeight: visH, layout, timestamp: usTs, duration: usDur };
          if (hasColorTag) init.colorSpace = cs;
          return { outFrame: new VideoFrame(view, init), before: beforeP ? await beforeP : null, after: takeShot ? await zoom3x(rgba) : null };
        }
        state.fallbackReason ||= sample.rotation || sample.flip ? 'xoay/lật khung' : (vf.format || 'khác I420/NV12');
      } finally { vf.close(); }

      if (!fbCv) { fbCv = new OffscreenCanvas(width, height); fbCtx = fbCv.getContext('2d', { willReadFrequently: true }); }
      sample.draw(fbCtx, 0, 0, width, height);
      const img = fbCtx.getImageData(patch.x, patch.y, patch.w, patch.h), beforeP = takeShot ? zoom3x(img.data) : null;
      applyRemoval(img.data, patch.w, patch.h, logo.x - patch.x, logo.y - patch.y, logo.size, logo.alpha, logo.gain, smooth);
      const afterP = takeShot ? zoom3x(img.data) : null;
      fbCtx.putImageData(img, patch.x, patch.y);
      const full = fbCtx.getImageData(0, 0, width, height).data, i420 = ensureBuf((width * height * 3) >> 1);
      rgbaToI420Bt709(full, width, height, i420);
      state.outputColorSpace = BT709_LIMITED;
      return {
        outFrame: new VideoFrame(i420, { format: 'I420', codedWidth: width, codedHeight: height, timestamp: usTs, duration: usDur, colorSpace: BT709_LIMITED }),
        before: beforeP ? await beforeP : null, after: afterP ? await afterP : null,
      };
    },
    dispose() { [zoomSrc, zoomDst, fbCv].forEach((c) => { if (c) c.width = c.height = 0; }); yuvBuf = null; },
  };
  return state;
}
