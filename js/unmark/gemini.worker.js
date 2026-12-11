// Web Worker xoá logo Gemini: nạp alpha map 1 lần, xử lý từng vùng ROI không làm đơ UI.
import { processGeminiRoi } from './gemini.js';

const ASSETS = {
  v1_48: ['bg_48.png', 48],
  v1_96: ['bg_96.png', 96],
  v2_36: ['bg_v2_36.png', 36],
  v2_96: ['bg_v2_96.png', 96],
};

let templatesPromise = null;

// Giải mã PNG alpha map: α = max(R, G, B) / 255
async function decodeAlphaPng(file, size) {
  const url = new URL(`../../assets/unmark/${file}`, import.meta.url);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Không tải được alpha map ${file}`);
  const bmp = await createImageBitmap(await res.blob());
  const cv = new OffscreenCanvas(size, size);
  const ctx = cv.getContext('2d');
  ctx.drawImage(bmp, 0, 0, size, size);
  bmp.close();
  const { data } = ctx.getImageData(0, 0, size, size);
  const alpha = new Float32Array(size * size);
  for (let i = 0, p = 0; p < alpha.length; i += 4, p++) {
    alpha[p] = Math.max(data[i], data[i + 1], data[i + 2]) / 255;
  }
  return { size, data: alpha };
}

function loadTemplates(fallback) {
  if (fallback) {
    const map = {};
    for (const [k, v] of Object.entries(fallback)) map[k] = { size: v.size, data: new Float32Array(v.data) };
    templatesPromise = Promise.resolve(map);
    return templatesPromise;
  }
  templatesPromise ||= Promise.all(
    Object.entries(ASSETS).map(async ([k, [file, size]]) => [k, await decodeAlphaPng(file, size)])
  ).then(Object.fromEntries);
  return templatesPromise;
}

self.onmessage = async (e) => {
  const { id, buffer, templates: fallback, ...opts } = e.data;
  try {
    const templates = await loadTemplates(fallback);
    const rgba = new Uint8ClampedArray(buffer);
    const res = processGeminiRoi(rgba, opts, templates);
    if (res.detected) {
      self.postMessage({ id, ...res, buffer: rgba.buffer }, [rgba.buffer]);
    } else {
      self.postMessage({ id, ...res });
    }
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
