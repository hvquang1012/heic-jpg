// Xử lý 1 ảnh trong tab Xoá logo: decode → Worker reverse alpha Gemini → vá viền AI (nếu đã có model) → encode.
import { decode, encode, needsDecoder, createPool } from '../pipeline.js';
import { ASSETS, getRoiBounds } from './gemini.js';
import { loadMainTemplates } from './refine.js';
import { checkModelCached } from './model-cache.js';

const geminiPool = createPool(new URL('./gemini.worker.js', import.meta.url), Math.min(3, navigator.hardwareConcurrency || 2));
const getFallbackTemplates = () => (typeof OffscreenCanvas !== 'undefined' ? undefined : loadMainTemplates(ASSETS));

export async function processUnmarkImage(it, o, ws, forceOverride = false) {
  it.status = 'working'; it.error = it.note = it.badge = ''; it.needAiFix = false; it.logo = null; ws.render();
  let cv = null;
  try {
    const bmp = await decode(it.file), w = bmp.width, h = bmp.height;
    const ctx = (cv = Object.assign(document.createElement('canvas'), { width: w, height: h })).getContext('2d');
    ctx.drawImage(bmp, 0, 0); bmp.close?.();
    const roi = getRoiBounds(w, h, o.profile), templates = await getFallbackTemplates();
    const canAi = o.aiFix && !ws.aiBroken && !!(await checkModelCached());
    let res = { detected: false, score: 0 };
    if (roi) {
      const imgData = ctx.getImageData(roi.x, roi.y, roi.w, roi.h);
      res = await geminiPool.run({
        buffer: imgData.data.buffer, roiX: roi.x, roiY: roi.y, roiW: roi.w, roiH: roi.h,
        imgW: w, imgH: h, profile: o.profile, force: o.force || forceOverride, smooth: o.smooth, templates,
      }, [imgData.data.buffer]);
    }
    if (!res.detected) {
      if (it.url) { URL.revokeObjectURL(it.url); it.url = null; }
      if (!it.thumbUrl && !needsDecoder(it.file)) it.thumbUrl = URL.createObjectURL(it.file);
      Object.assign(it, { out: null, outType: null, width: w, height: h, status: 'skipped', score: res.score, note: `Không thấy logo (NCC ${res.score.toFixed(2)})` });
    } else {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(res.buffer), roi.w, roi.h), roi.x, roi.y);
      const logo = { x: res.x, y: res.y, dx: res.dx || 0, dy: res.dy || 0, size: res.size, tpl: res.tpl, profile: res.profile, residual: res.residual };
      let aiFixed = false;
      if (canAi && !ws.aiBroken) {
        try { const { repairHaloWithAi } = await import('./inpaint.js'); await repairHaloWithAi(cv, logo, ws.manual.setAiText); aiFixed = true; }
        catch (e) { ws.aiBroken = true; console.warn('Vá viền AI lỗi, tạm tắt AI cho lượt chạy này:', e); }
      }
      const enc = await encode(cv, o.type, { level: o.type === 'image/png' ? 'none' : 'custom', quality: o.quality });
      if (it.url) URL.revokeObjectURL(it.url);
      Object.assign(it, {
        out: enc.blob, outType: o.type, url: URL.createObjectURL(enc.blob), width: w, height: h, status: 'done',
        score: res.score, logo, residual: res.residual, needAiFix: Boolean(res.hasHalo && !aiFixed),
        badge: aiFixed ? (res.forced ? 'Đã ép xoá + vá AI' : 'Đã xoá + vá AI') : (res.forced ? 'Đã ép xoá' : 'Đã xoá'),
        note: `${res.profile} ${res.size}px, độ tin cậy ${res.score.toFixed(2)}`,
      });
    }
  } catch (err) {
    console.error(err); if (it.url) { URL.revokeObjectURL(it.url); it.url = null; }
    Object.assign(it, { out: null, outType: null, status: 'error', error: String(err?.message || err) });
  } finally { if (cv) cv.width = cv.height = 0; }
  if (!ws.items.includes(it)) return ws.revoke(it);
  ws.render();
}
