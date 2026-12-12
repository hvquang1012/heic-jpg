// Web Worker chạy AI inpainting LaMa 512×512 bằng onnxruntime-web (ưu tiên WebGPU, tự rơi về WASM).
// TODO(Bước 3): mở rộng hỗ trợ MI-GAN (MIT) cho xử lý từng khung video.
import * as ort from '../../vendor/onnxruntime-web/ort.webgpu.min.mjs';

const wasmDir = new URL('../../vendor/onnxruntime-web/', import.meta.url).href;
ort.env.wasm.wasmPaths = wasmDir;
ort.env.wasm.proxy = false;
ort.env.wasm.numThreads = 1; // Tránh lỗi treo pthread lồng nhau trong module Worker (Safari/COEP)
ort.env.logLevel = 'error';

// Khế ước tensor của LaMa ONNX (lama_int4_int8_r4.onnx, đã kiểm thực tế khi khởi tạo):
// - Input ảnh: float32 [1, 3, 512, 512] NCHW, RGB chuẩn hoá dải 0..1 (chia 255).
// - Input mask: float32 [1, 1, 512, 512] NCHW, nhị phân 0 hoặc 1 (1 = vùng cần xoá, mọi pixel > 0 gán 1).
// - Output: float32 [1, 3, 512, 512] NCHW, RGB dải 0..255 (cố định scale = 1 cho lama_int4_int8_r4.onnx; chỉ hiệu chuẩn 1 lần trên pixel sáng chưa mask nếu dùng model khác).
let session = null, provider = '', io = null, backupBytes = null, verifiedRun = false, outScale = 0;

function readMeta(sess) {
  const names = sess.inputNames || [], outs = sess.outputNames || [];
  const raw = sess.inputMetadata || [];
  const metaList = Array.isArray(raw) ? raw : names.map((name) => ({ name, ...(raw[name] || {}) }));
  const findByCh = (ch) => metaList.find((m) => Array.isArray(m?.shape) && m.shape[1] === ch);
  const imgMeta = findByCh(3) || metaList.find((m) => /image|img/i.test(m?.name || '')) || { name: names[0] };
  const maskMeta = findByCh(1) || metaList.find((m) => /mask/i.test(m?.name || '')) || { name: names[1] };
  const s = imgMeta?.shape?.[2];
  return {
    imgName: imgMeta?.name || names[0], maskName: maskMeta?.name || names[1], outName: outs[0],
    size: typeof s === 'number' && s > 0 ? s : 512,
    inputNames: names, outputNames: outs, imgShape: imgMeta?.shape || null, maskShape: maskMeta?.shape || null,
  };
}

async function createSession(bytes, ep) {
  const sess = await ort.InferenceSession.create(bytes, {
    executionProviders: [ep],
    // Bắt buộc với bản lượng tử hoá othytenk/lama-int4-int8: gập trọng số QDQ sang FP32 lúc nạp
    extra: { session: { disable_quant_qdq: '1' } },
  });
  return { sess, meta: readMeta(sess) };
}

async function initSession(modelBuffer, forceWasm = false) {
  const bytes = new Uint8Array(modelBuffer);
  if (session && (!forceWasm || provider === 'wasm')) return { provider, io };
  if (session) { try { await session.release?.(); } catch {} session = null; }
  verifiedRun = false; outScale = 0;

  const hasGpu = !forceWasm && typeof navigator !== 'undefined' && 'gpu' in navigator
    && !!(await navigator.gpu.requestAdapter().catch(() => null));
  if (hasGpu) {
    try {
      const r = await createSession(bytes, 'webgpu');
      session = r.sess; io = r.meta; provider = 'webgpu';
      backupBytes = bytes; // Giữ tạm tới lần chạy đầu tiên phòng Safari WebGPU lỗi shader
      return { provider, io };
    } catch (err) { console.warn('WebGPU khởi tạo lỗi, chuyển sang WASM:', err); }
  }
  const r = await createSession(bytes, 'wasm');
  session = r.sess; io = r.meta; provider = 'wasm'; backupBytes = null;
  return { provider, io };
}

async function runModel(rgba, mask) {
  const S = io.size, plane = S * S;
  const imgArr = new Float32Array(3 * plane), maskArr = new Float32Array(plane);
  for (let i = 0, k = 0; i < plane; i++, k += 4) {
    imgArr[i] = rgba[k] / 255;
    imgArr[plane + i] = rgba[k + 1] / 255;
    imgArr[2 * plane + i] = rgba[k + 2] / 255;
    maskArr[i] = mask[i] > 16 ? 1 : 0;
  }
  const feeds = {
    [io.imgName]: new ort.Tensor('float32', imgArr, [1, 3, S, S]),
    [io.maskName]: new ort.Tensor('float32', maskArr, [1, 1, S, S]),
  };
  let outMap;
  try {
    outMap = await session.run(feeds);
    verifiedRun = true; backupBytes = null;
  } catch (err) {
    // Nếu WebGPU lỗi khi chạy shader lần đầu → tự rơi về WASM không treo UI
    if (provider === 'webgpu' && !verifiedRun && backupBytes) {
      console.warn('WebGPU lỗi khi chạy, tự chuyển sang WASM:', err);
      const b = backupBytes; backupBytes = null;
      try { await session.release?.(); } catch {}
      const r = await createSession(b, 'wasm');
      session = r.sess; io = r.meta; provider = 'wasm';
      outMap = await session.run(feeds);
      verifiedRun = true;
    } else throw err;
  }
  const outTensor = outMap[io.outName];
  const out = outTensor.data;
  // Xác định thang output 1 lần theo pixel sáng ngoài mask (mặc định 1 để crop tối/đen không bị nhân 255)
  if (!outScale) {
    let bestIn = 0, bestOut = 0;
    for (let i = 0; i < plane; i += 17) {
      if (mask[i] > 16) continue;
      for (let c = 0; c < 3; c++) { const v = rgba[i * 4 + c]; if (v > bestIn) { bestIn = v; bestOut = Math.abs(out[c * plane + i]); } }
    }
    if (bestIn >= 64) outScale = bestOut <= 2 ? 255 : 1;
  }
  const scale = outScale || 1;
  const outRgba = new Uint8ClampedArray(plane * 4);
  for (let i = 0, k = 0; i < plane; i++, k += 4) {
    outRgba[k] = Math.max(0, Math.min(255, Math.round(out[i] * scale)));
    outRgba[k + 1] = Math.max(0, Math.min(255, Math.round(out[plane + i] * scale)));
    outRgba[k + 2] = Math.max(0, Math.min(255, Math.round(out[2 * plane + i] * scale)));
    outRgba[k + 3] = 255;
  }
  outTensor.dispose?.();
  return outRgba;
}

self.onmessage = async (e) => {
  const { id, cmd, modelBuffer, forceWasm, rgbaBuffer, maskBuffer } = e.data;
  try {
    if (cmd === 'init') {
      const info = await initSession(modelBuffer, !!forceWasm);
      self.postMessage({ id, ...info });
    } else if (cmd === 'run') {
      if (!session) throw new Error('Session AI chưa được khởi tạo');
      const outRgba = await runModel(new Uint8ClampedArray(rgbaBuffer), new Uint8Array(maskBuffer));
      self.postMessage({ id, provider, size: io.size, outBuffer: outRgba.buffer }, [outRgba.buffer]);
    } else throw new Error(`Lệnh worker không hợp lệ: ${cmd}`);
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
