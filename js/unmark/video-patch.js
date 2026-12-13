// Vá ô logo trực tiếp trên buffer YUV (NV12 / I420) theo đúng frame.colorSpace; giữ nguyên 100% byte YUV ngoài vùng sao.
// Nếu gặp định dạng khác (10-bit, RGBA, I422/I444) hoặc khung có xoay/lật → fallback sang OffscreenCanvas và báo cảnh báo.
import { applyRemoval } from './gemini.js';

const PATCH_PAD = 32;
const clamp8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v));

export const isHdrTransfer = (transfer) => /^(pq|smpte2084|hlg|arib-std-b67)$/i.test(String(transfer || ''));

// Chuẩn hoá thông số colorSpace nguồn (dùng quy ước độ phân giải nếu stream không gắn thẻ màu)
export function resolveColorSpace(cs, width, height) {
  const def = width >= 1280 || height >= 720 ? 'bt709' : 'smpte170m';
  const matrix = cs?.matrix || def;
  const is601 = matrix === 'smpte170m' || matrix === 'bt470bg';
  return {
    primaries: cs?.primaries || (is601 ? 'smpte170m' : def),
    transfer: cs?.transfer || (is601 ? 'smpte170m' : 'bt709'),
    matrix,
    fullRange: Boolean(cs?.fullRange),
  };
}

function matrixCoeffs(matrix) {
  if (matrix === 'smpte170m' || matrix === 'bt470bg') return [0.299, 0.587, 0.114];
  if (matrix === 'bt2020-ncl' || matrix === 'bt2020-cl') return [0.2627, 0.678, 0.0593];
  if (matrix === 'smpte240m') return [0.212, 0.701, 0.087];
  if (matrix === 'fcc') return [0.3, 0.59, 0.11];
  return [0.2126, 0.7152, 0.0722];
}

// Giải mã YUV → RGBA chỉ trong ô vá (patch.x, patch.y, patch.w, patch.h)
function yuvPatchToRgba(view, layout, fmt, vx, vy, patch, cs, rgba) {
  const [kr, kg, kb] = matrixCoeffs(cs.matrix);
  const rv = 2 * (1 - kr), bu = 2 * (1 - kb), gu = (2 * kb * (1 - kb)) / kg, gv = (2 * kr * (1 - kr)) / kg;
  const yOff0 = layout[0].offset, yStr = layout[0].stride, p1Off = layout[1].offset, p1Str = layout[1].stride;
  const isNv12 = fmt === 'NV12', p2Off = isNv12 ? 0 : layout[2].offset, p2Str = isNv12 ? 0 : layout[2].stride;
  const yBias = cs.fullRange ? 0 : 16, yInv = cs.fullRange ? 1 / 255 : 1 / 219, cInv = cs.fullRange ? 1 / 255 : 1 / 224;
  for (let ry = 0; ry < patch.h; ry++) {
    const fy = vy + patch.y + ry, yRow = yOff0 + fy * yStr, cy = fy >> 1;
    for (let rx = 0; rx < patch.w; rx++) {
      const fx = vx + patch.x + rx, cx = fx >> 1, Y = view[yRow + fx];
      let U, V;
      if (isNv12) { const uv = p1Off + cy * p1Str + (cx << 1); U = view[uv]; V = view[uv + 1]; }
      else { U = view[p1Off + cy * p1Str + cx]; V = view[p2Off + cy * p2Str + cx]; }
      const ey = (Y - yBias) * yInv, ecb = (U - 128) * cInv, ecr = (V - 128) * cInv, i = (ry * patch.w + rx) * 4;
      rgba[i] = clamp8(255 * (ey + rv * ecr));
      rgba[i + 1] = clamp8(255 * (ey - gu * ecb - gv * ecr));
      rgba[i + 2] = clamp8(255 * (ey + bu * ecb));
      rgba[i + 3] = 255;
    }
  }
}

// Ghi ngược RGBA → YUV chỉ cho các khối 2×2 có điểm ảnh thay đổi (pixel chưa sửa giữ nguyên byte gốc)
function rgbaPatchToYuv(rgba, before, view, layout, fmt, vx, vy, patch, cs) {
  const [kr, kg, kb] = matrixCoeffs(cs.matrix);
  const inv2b = 0.5 / (1 - kb), inv2r = 0.5 / (1 - kr);
  const yOff0 = layout[0].offset, yStr = layout[0].stride, p1Off = layout[1].offset, p1Str = layout[1].stride;
  const isNv12 = fmt === 'NV12', p2Off = isNv12 ? 0 : layout[2].offset, p2Str = isNv12 ? 0 : layout[2].stride;
  const yBias = cs.fullRange ? 0 : 16, yScale = cs.fullRange ? 255 : 219, cScale = cs.fullRange ? 255 : 224;
  for (let by = 0; by < patch.h; by += 2) {
    for (let bx = 0; bx < patch.w; bx += 2) {
      let dirty = false;
      for (let dy = 0; dy < 2 && !dirty; dy++) for (let dx = 0; dx < 2; dx++) {
        const i = ((by + dy) * patch.w + bx + dx) * 4;
        if (rgba[i] !== before[i] || rgba[i + 1] !== before[i + 1] || rgba[i + 2] !== before[i + 2]) { dirty = true; break; }
      }
      if (!dirty) continue;
      let sumCb = 0, sumCr = 0;
      for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        const i = ((by + dy) * patch.w + bx + dx) * 4;
        const r = rgba[i] / 255, g = rgba[i + 1] / 255, b = rgba[i + 2] / 255;
        const ey = kr * r + kg * g + kb * b;
        sumCb += (b - ey) * inv2b; sumCr += (r - ey) * inv2r;
        if (rgba[i] !== before[i] || rgba[i + 1] !== before[i + 1] || rgba[i + 2] !== before[i + 2]) {
          view[yOff0 + (vy + patch.y + by + dy) * yStr + vx + patch.x + bx + dx] = clamp8(yBias + yScale * ey);
        }
      }
      const u8 = clamp8(128 + cScale * (sumCb * 0.25)), v8 = clamp8(128 + cScale * (sumCr * 0.25));
      const cy = (vy + patch.y + by) >> 1, cx = (vx + patch.x + bx) >> 1;
      if (isNv12) { const uv = p1Off + cy * p1Str + (cx << 1); view[uv] = u8; view[uv + 1] = v8; }
      else { view[p1Off + cy * p1Str + cx] = u8; view[p2Off + cy * p2Str + cx] = v8; }
    }
  }
}

export function createFramePatcher({ width, height, logo, smooth }) {
  const px0 = Math.max(0, (logo.x - PATCH_PAD) & ~1), py0 = Math.max(0, (logo.y - PATCH_PAD) & ~1);
  const px1 = Math.min(width, (logo.x + logo.size + PATCH_PAD + 1) & ~1), py1 = Math.min(height, (logo.y + logo.size + PATCH_PAD + 1) & ~1);
  const patch = { x: px0, y: py0, w: px1 - px0, h: py1 - py0 };
  const rgba = new Uint8ClampedArray(patch.w * patch.h * 4);
  const zoomSrc = new OffscreenCanvas(patch.w, patch.h), zSrcCtx = zoomSrc.getContext('2d');
  const zoomDst = new OffscreenCanvas(patch.w * 3, patch.h * 3), zDstCtx = zoomDst.getContext('2d');
  let yuvBuf = null, fbCv = null, fbCtx = null;

  const zoom3x = (buf) => {
    zSrcCtx.putImageData(new ImageData(new Uint8ClampedArray(buf), patch.w, patch.h), 0, 0);
    zDstCtx.imageSmoothingEnabled = false;
    zDstCtx.drawImage(zoomSrc, 0, 0, zoomDst.width, zoomDst.height);
    return zoomDst.convertToBlob({ type: 'image/png' });
  };

  const state = {
    patch, colorSpace: null, isHdr: false, fallbackReason: null,
    async process(sample, { takeShot, usTs, usDur }) {
      const vf = sample.toVideoFrame();
      try {
        const cs = resolveColorSpace(vf.colorSpace, width, height);
        state.colorSpace ||= cs;
        if (isHdrTransfer(vf.colorSpace?.transfer)) state.isHdr = true;
        const canYuv = (vf.format === 'NV12' || vf.format === 'I420' || vf.format === 'I420A') && !sample.rotation && !sample.flip;
        if (canYuv) {
          const need = vf.allocationSize();
          if (!yuvBuf || yuvBuf.byteLength < need) yuvBuf = new Uint8Array(need);
          const view = yuvBuf.subarray(0, need), layout = await vf.copyTo(view);
          const vx = (vf.visibleRect?.x || 0) & ~1, vy = (vf.visibleRect?.y || 0) & ~1;
          yuvPatchToRgba(view, layout, vf.format, vx, vy, patch, cs, rgba);
          const before = rgba.slice(), beforeP = takeShot ? zoom3x(before) : null;
          // TODO(Bước 3b): tinh chỉnh α từng khung (0.9..1.1×, kẹp ±0.05) chống nhấp nháy
          applyRemoval(rgba, patch.w, patch.h, logo.x - patch.x, logo.y - patch.y, logo.size, logo.alpha, logo.gain, smooth);
          // TODO(Bước 3b): đo residual viền và chạy LaMa WebGPU theo lô ô vá khi còn viền
          rgbaPatchToYuv(rgba, before, view, layout, vf.format, vx, vy, patch, cs);
          const outFrame = new VideoFrame(view, {
            format: vf.format, codedWidth: vf.codedWidth, codedHeight: vf.codedHeight,
            visibleRect: vf.visibleRect, layout, timestamp: usTs, duration: usDur, colorSpace: cs,
          });
          return { outFrame, before: beforeP ? await beforeP : null, after: takeShot ? await zoom3x(rgba) : null };
        }
        state.fallbackReason ||= sample.rotation || sample.flip ? 'xoay/lật khung' : (vf.format || 'khác I420/NV12');
      } finally { vf.close(); }

      if (!fbCv) { fbCv = new OffscreenCanvas(width, height); fbCtx = fbCv.getContext('2d', { willReadFrequently: true }); }
      sample.draw(fbCtx, 0, 0, width, height);
      const img = fbCtx.getImageData(patch.x, patch.y, patch.w, patch.h);
      const beforeP = takeShot ? zoom3x(img.data) : null;
      applyRemoval(img.data, patch.w, patch.h, logo.x - patch.x, logo.y - patch.y, logo.size, logo.alpha, logo.gain, smooth);
      const afterP = takeShot ? zoom3x(img.data) : null;
      fbCtx.putImageData(img, patch.x, patch.y);
      return { outFrame: new VideoFrame(fbCv, { timestamp: usTs, duration: usDur }), before: beforeP ? await beforeP : null, after: afterP ? await afterP : null };
    },
    dispose() { [zoomSrc, zoomDst, fbCv].forEach((c) => { if (c) c.width = c.height = 0; }); yuvBuf = null; },
  };
  return state;
}
