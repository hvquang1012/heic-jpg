// Tải & lưu đệm model AI LaMa ONNX (~37 MB): ưu tiên file local → Cache Storage → Hugging Face (CORS).
// TODO(Bước 3): bổ sung tuỳ chọn MI-GAN (MIT) khi làm xoá logo video.

export const MODEL_FILE = 'lama_int4_int8_r4.onnx';
export const MODEL_SIZE_BYTES = 36931151;
export const MODEL_SIZE_MB = 37;
export const LOCAL_URL = new URL(`../../vendor/models/${MODEL_FILE}`, import.meta.url).href;
export const HF_URL = `https://huggingface.co/othytenk/lama-int4-int8/resolve/main/${MODEL_FILE}`;

const CACHE_NAME = 'md-studio-models-v1';
const MIN_VALID_BYTES = 10_000_000;
// Chỉ thăm dò vendor/models/ khi chạy cục bộ (start.command); tránh lỗi 404 console trên GitHub Pages
const IS_LOCAL_HOST = typeof location !== 'undefined'
  && (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(location.hostname) || location.hostname.endsWith('.local'));
let inflight = null, localAvail = null;

async function openCache() {
  if (typeof caches === 'undefined') return null;
  try { return await caches.open(CACHE_NAME); } catch { return null; }
}

const looksValidResp = (res) => {
  if (!res?.ok) return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return !ct.includes('text/html') && !ct.includes('text/plain');
};

// Kiểm tra nhanh xem model đã có sẵn (local hoặc Cache Storage) mà không tải về
export async function checkModelCached() {
  if (IS_LOCAL_HOST && localAvail !== false) {
    if (localAvail === true) return 'local';
    try {
      const head = await fetch(LOCAL_URL, { method: 'HEAD' });
      const len = +(head.headers.get('content-length') || 0);
      if (looksValidResp(head) && (!len || len > MIN_VALID_BYTES)) { localAvail = true; return 'local'; }
    } catch { /* không có bản local */ }
    localAvail = false;
  }
  const cache = await openCache();
  if (cache) {
    const hit = await cache.match(HF_URL);
    if (hit) {
      const len = +(hit.headers.get('content-length') || 0);
      if (!len || len > MIN_VALID_BYTES) return 'cache';
    }
  }
  return null;
}

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!res.ok) throw new Error(`Không tải được model AI (HTTP ${res.status})`);
  const total = +(res.headers.get('content-length') || 0) || MODEL_SIZE_BYTES;
  if (!res.body?.getReader) {
    const buf = await res.arrayBuffer();
    onProgress?.({ loaded: buf.byteLength, total: buf.byteLength, pct: 100 });
    return new Uint8Array(buf);
  }
  const reader = res.body.getReader();
  let buf = new Uint8Array(total), loaded = 0, lastTs = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.byteLength > buf.byteLength) {
      const next = new Uint8Array(Math.max(buf.byteLength * 2, loaded + value.byteLength));
      next.set(buf.subarray(0, loaded)); buf = next;
    }
    buf.set(value, loaded); loaded += value.byteLength;
    const now = performance.now();
    if (now - lastTs > 60 || loaded >= total) {
      lastTs = now;
      onProgress?.({ loaded, total: Math.max(total, loaded), pct: Math.min(99, Math.round((loaded / Math.max(total, loaded)) * 100)) });
    }
  }
  onProgress?.({ loaded, total: loaded, pct: 100 });
  return loaded === buf.byteLength ? buf : buf.slice(0, loaded);
}

// Nạp ArrayBuffer của model theo thứ tự: local vendor/models/ → Cache Storage → Hugging Face (hỏi xác nhận 1 lần)
export function loadModelBuffer({ onProgress, confirmDownload } = {}) {
  if (inflight) return inflight;
  inflight = (async () => {
    // 1. Thử file local (chạy offline hoàn toàn qua start.command)
    if (IS_LOCAL_HOST && localAvail !== false) {
      try {
        const res = await fetch(LOCAL_URL);
        if (looksValidResp(res)) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > MIN_VALID_BYTES) { localAvail = true; return { buffer: buf, source: 'local' }; }
        }
      } catch { /* bỏ qua nếu chưa đặt file local */ }
      localAvail = false;
    }

    // 2. Thử Cache Storage (đã tải trước đó)
    const cache = await openCache();
    if (cache) {
      const hit = await cache.match(HF_URL);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength > MIN_VALID_BYTES) return { buffer: buf, source: 'cache' };
        await cache.delete(HF_URL).catch(() => {});
      }
    }

    // 3. Lần đầu: hỏi xác nhận người dùng rồi tải từ Hugging Face
    const ok = confirmDownload
      ? await confirmDownload(MODEL_SIZE_MB)
      : confirm(`Tải model AI ~${MODEL_SIZE_MB} MB (chỉ 1 lần, lưu trên máy để dùng offline)?`);
    if (!ok) throw Object.assign(new Error('Đã huỷ tải model AI'), { cancelled: true });

    const bytes = await fetchWithProgress(HF_URL, onProgress);
    if (bytes.byteLength < MIN_VALID_BYTES) throw new Error('File model AI tải về không đầy đủ');
    if (cache) {
      try {
        await cache.put(HF_URL, new Response(bytes, {
          headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.byteLength) },
        }));
      } catch (e) { console.warn('Không lưu được model vào Cache Storage:', e); }
    }
    return { buffer: bytes.buffer, source: 'remote' };
  })().finally(() => { inflight = null; });
  return inflight;
}
