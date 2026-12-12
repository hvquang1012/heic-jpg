// Điều phối AI inpainting ở main thread: cắt cụm → resize 512×512 → Worker LaMa → feather 4px + dán chỉ vùng mask; áp mask cả loạt.
import { decode, encode, createPool } from '../pipeline.js';
import { updateStats } from '../workspace.js';
import { extractClusters, rasterizeMaskPct } from './mask.js';
import { ASSETS, resizeAlpha } from './gemini.js';
import { buildStarMaskBox } from './refine.js';
import { loadModelBuffer } from './model-cache.js';
import { toast } from '../util.js';

const workerPool = createPool(new URL('./inpaint.worker.js', import.meta.url), 1);
const statusListeners = new Set();
let ready = false, modelSize = 512, activeProvider = '', initPromise = null;

const providerLabel = (ep) => (ep === 'webgpu' ? 'AI: WebGPU' : 'AI: CPU');
const emitStatus = (ep) => { activeProvider = ep; statusListeners.forEach((fn) => fn(providerLabel(ep))); };
export function onAiStatus(fn) { statusListeners.add(fn); if (activeProvider) fn(providerLabel(activeProvider)); }

export async function ensureInpaintReady({ onProgress, confirmDownload, forceWasm = false } = {}) {
  if (ready && (!forceWasm || activeProvider === 'wasm')) return { provider: activeProvider, size: modelSize };
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const { buffer } = await loadModelBuffer({ onProgress, confirmDownload });
    const info = await workerPool.run({ cmd: 'init', modelBuffer: buffer, forceWasm }, [buffer]);
    ready = true; modelSize = info.io?.size || 512; emitStatus(info.provider);
    return { provider: info.provider, size: modelSize, io: info.io };
  })().finally(() => { initPromise = null; });
  return initPromise;
}

// Thu/phóng mask nhị phân (cw×ch → S×S): mọi ô đích chạm pixel mask > 0 đều gán 255 để không rò viền logo
function resizeMaskToModel(src, cw, ch, S) {
  const out = new Uint8Array(S * S);
  if (cw === S && ch === S) { out.set(src); return out; }
  const sx = cw / S, sy = ch / S;
  for (let y = 0; y < S; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.min(ch - 1, Math.max(y0, Math.ceil((y + 1) * sy) - 1));
    for (let x = 0; x < S; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.min(cw - 1, Math.max(x0, Math.ceil((x + 1) * sx) - 1));
      let hit = 0;
      for (let py = y0; py <= y1 && !hit; py++) for (let px = x0; px <= x1; px++) if (src[py * cw + px]) { hit = 255; break; }
      out[y * S + x] = hit;
    }
  }
  return out;
}

// Inpaint trực tiếp trên canvas ảnh: pixel ngoài vùng mask giữ nguyên 100% (không sửa byte nào)
export async function inpaintCanvas(canvas, maskAlpha, { dilatePx = 8, featherPx = 4, onProgress, onStep, confirmDownload, forceWasm = false, silentWarn = false } = {}) {
  const clusters = extractClusters(maskAlpha, canvas.width, canvas.height, dilatePx, featherPx);
  if (!clusters.length) return { count: 0, patches: [], provider: activeProvider, large: false };
  const large = clusters.some((c) => c.w > 2048 || c.h > 2048);
  if (large && !silentWarn) toast('Vùng xoá > 2048 px: thu về 512×512 nên có thể hơi mờ, nên tô gọn từng phần');
  await ensureInpaintReady({ onProgress, confirmDownload, forceWasm });

  const ctx = canvas.getContext('2d', { willReadFrequently: true }), S = modelSize, patches = [];
  let inCv = null, outCv = null, resCv = null;
  try {
    inCv = Object.assign(document.createElement('canvas'), { width: S, height: S });
    outCv = Object.assign(document.createElement('canvas'), { width: S, height: S });
    resCv = document.createElement('canvas');
    const inCtx = inCv.getContext('2d', { willReadFrequently: true }), outCtx = outCv.getContext('2d');
    inCtx.imageSmoothingEnabled = true; inCtx.imageSmoothingQuality = 'high';

    for (let i = 0; i < clusters.length; i++) {
      const c = clusters[i]; onStep?.(i + 1, clusters.length);
      inCtx.clearRect(0, 0, S, S);
      inCtx.drawImage(canvas, c.x, c.y, c.w, c.h, 0, 0, S, S);
      const rgba512 = inCtx.getImageData(0, 0, S, S).data;
      const mask512 = resizeMaskToModel(c.lamaMask, c.w, c.h, S);
      const res = await workerPool.run({ cmd: 'run', rgbaBuffer: rgba512.buffer, maskBuffer: mask512.buffer }, [rgba512.buffer, mask512.buffer])
        .catch((err) => { ready = false; throw err; });
      if (res.provider && res.provider !== activeProvider) emitStatus(res.provider);

      let predData;
      if (c.w === S && c.h === S) {
        predData = new Uint8ClampedArray(res.outBuffer);
      } else {
        outCtx.putImageData(new ImageData(new Uint8ClampedArray(res.outBuffer), S, S), 0, 0);
        resCv.width = c.w; resCv.height = c.h;
        const rCtx = resCv.getContext('2d', { willReadFrequently: true });
        rCtx.imageSmoothingEnabled = true; rCtx.imageSmoothingQuality = 'high';
        rCtx.drawImage(outCv, 0, 0, S, S, 0, 0, c.w, c.h);
        predData = rCtx.getImageData(0, 0, c.w, c.h).data;
      }

      const orig = ctx.getImageData(c.x, c.y, c.w, c.h), before = new Uint8ClampedArray(orig.data);
      const dst = orig.data, alpha = c.blendAlpha;
      for (let p = 0; p < alpha.length; p++) {
        const a = alpha[p];
        if (a <= 0) continue; // Ngoài vùng mask: không đụng bất kỳ byte nào
        const k = p * 4, inv = 1 - a;
        dst[k] = Math.round(dst[k] * inv + predData[k] * a);
        dst[k + 1] = Math.round(dst[k + 1] * inv + predData[k + 1] * a);
        dst[k + 2] = Math.round(dst[k + 2] * inv + predData[k + 2] * a);
      }
      ctx.putImageData(orig, c.x, c.y);
      patches.push({ x: c.x, y: c.y, w: c.w, h: c.h, before, after: new Uint8ClampedArray(dst) });
    }
    return { count: clusters.length, patches, provider: activeProvider, large };
  } finally {
    if (inCv) inCv.width = inCv.height = 0;
    if (outCv) outCv.width = outCv.height = 0;
    if (resCv) resCv.width = resCv.height = 0;
  }
}

// Áp mask theo % cho mọi ảnh cùng kích thước chưa tô tay (chạy tuần tự, có tiến độ & dừng)
export async function applyBatchMask(ws, savedMask, getOpts, { signal, onProgress } = {}) {
  const queue = ws.items.filter((i) => i.status !== 'working' && i.badge !== 'Đã xoá (tô tay)');
  if (!queue.length) return toast('Không có ảnh nào khác để áp mask');

  ws.busy = true; ws.render();
  const t0 = performance.now(), o = getOpts(), newDone = [];
  let done = 0, diffSize = 0, errs = 0, stopped = false;
  try {
    await ensureInpaintReady({ onProgress: ({ pct }) => onProgress?.(pct, `Đang tải model AI… ${pct}%`) });
    for (let i = 0; i < queue.length; i++) {
      if (signal?.aborted) { stopped = true; break; }
      const it = queue[i];
      if (!ws.items.includes(it)) continue;
      onProgress?.(Math.round((i / queue.length) * 100), `Đang xử lý ảnh ${i + 1}/${queue.length}: ${it.file.name}`);
      if (it.width && (it.width !== savedMask.refW || it.height !== savedMask.refH)) { diffSize++; continue; }

      const wasDone = it.status === 'done';
      let cv = null, bmp = null;
      try {
        bmp = it.out ? await createImageBitmap(it.out) : await decode(it.file);
        const w = bmp.width, h = bmp.height;
        if (w !== savedMask.refW || h !== savedMask.refH) { it.width = w; it.height = h; diffSize++; continue; }
        it.status = 'working'; it.error = ''; ws.render();
        cv = Object.assign(document.createElement('canvas'), { width: w, height: h });
        cv.getContext('2d').drawImage(bmp, 0, 0); bmp.close?.(); bmp = null;
        const maskAlpha = rasterizeMaskPct(savedMask, w, h);
        await inpaintCanvas(cv, maskAlpha);
        const enc = await encode(cv, o.type, { level: o.type === 'image/png' ? 'none' : 'custom', quality: o.quality });
        if (!ws.items.includes(it)) continue;
        if (it.url) URL.revokeObjectURL(it.url);
        Object.assign(it, {
          out: enc.blob, outType: o.type, url: URL.createObjectURL(enc.blob), width: w, height: h,
          status: 'done', badge: 'Đã xoá (tô tay)', note: `Áp mask cả loạt (${providerLabel(activeProvider)})`,
        });
        done++; if (!wasDone) newDone.push(it);
      } catch (err) {
        if (err?.cancelled) { stopped = true; break; }
        console.error(err); errs++;
        if (ws.items.includes(it)) {
          if (it.url) { URL.revokeObjectURL(it.url); it.url = null; }
          Object.assign(it, { out: null, outType: null, status: 'error', error: String(err?.message || err) });
        }
      } finally { bmp?.close?.(); if (cv) cv.width = cv.height = 0; }
      ws.render();
    }
  } catch (err) {
    if (!err?.cancelled) { console.error(err); toast(`Lỗi AI: ${err?.message || err}`); }
  } finally { ws.busy = false; ws.render(); }

  const ms = performance.now() - t0;
  if (newDone.length) updateStats(newDone, ms);
  onProgress?.(100, '');
  toast(`${stopped ? 'Đã dừng · ' : ''}Đã áp mask cho ${done} ảnh${diffSize ? ` · bỏ qua ${diffSize} ảnh khác kích thước` : ''}${errs ? ` · ${errs} lỗi` : ''}`);
}

// Bước 1b: vá viền sót cục bộ bằng LaMa (cắt ô quanh logo, mask sao ✦ nới 8px, mờ mép 1px; chỉ dán lại ô vá)
export async function repairHaloWithAi(cv, logo, setAiText) {
  if (setAiText) onAiStatus(setAiText);
  const star = await buildStarMaskBox(logo, ASSETS, resizeAlpha);
  const w = cv.width, h = cv.height, side = Math.min(w, h, Math.max(256, Math.min(512, logo.size * 4)));
  const pw = Math.min(w, Math.max(logo.size + 32, side)), ph = Math.min(h, Math.max(logo.size + 32, side));
  const px = Math.max(0, Math.min(w - pw, Math.round(logo.x + logo.size / 2 - pw / 2)));
  const py = Math.max(0, Math.min(h - ph, Math.round(logo.y + logo.size / 2 - ph / 2)));
  const patchCv = Object.assign(document.createElement('canvas'), { width: pw, height: ph });
  try {
    const pCtx = patchCv.getContext('2d', { willReadFrequently: true });
    pCtx.drawImage(cv, px, py, pw, ph, 0, 0, pw, ph);
    const mask = new Uint8Array(pw * ph);
    for (let r = 0; r < star.h; r++) for (let c = 0, dy = star.y + r - py; c < star.w && dy >= 0 && dy < ph; c++) {
      const dx = star.x + c - px; if (dx >= 0 && dx < pw && star.patch[r * star.w + c]) mask[dy * pw + dx] = 255;
    }
    await inpaintCanvas(patchCv, mask, { dilatePx: 8, featherPx: 1, silentWarn: true, confirmDownload: () => false });
    const bx0 = Math.max(px, logo.x - 10), by0 = Math.max(py, logo.y - 10);
    const bx1 = Math.min(px + pw, logo.x + logo.size + 10), by1 = Math.min(py + ph, logo.y + logo.size + 10);
    cv.getContext('2d').putImageData(pCtx.getImageData(bx0 - px, by0 - py, bx1 - bx0, by1 - by0), bx0, by0);
  } finally { patchCv.width = patchCv.height = 0; }
}
