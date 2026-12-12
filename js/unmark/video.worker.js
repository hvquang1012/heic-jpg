// Web Worker xoá logo Gemini ✦ trên video Veo/Flow: demux/mux mediabunny + WebCodecs + reverse alpha.
import {
  ALL_FORMATS, BlobSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket,
  EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, VideoSampleSink,
} from '../../vendor/mediabunny/mediabunny.min.mjs';
import { applyRemoval } from './gemini.js';
import { VIDEO_ALPHA_FILE, VIDEO_ALPHA_SIZE, getVideoRoiBounds, detectLogoAcrossFrames } from './video-catalog.js';

const PATCH_PAD = 32, BATCH_SIZE = 32, MAX_QUEUE = 8, PROG_EVERY = 10, KEYFRAME_SEC = 2;
const BT709 = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
const yieldMacro = () => new Promise((r) => setTimeout(r, 0));
let tplPromise = null, activeJob = null;

function loadVideoTemplate() {
  return (tplPromise ||= (async () => {
    const res = await fetch(new URL(`../../assets/unmark/${VIDEO_ALPHA_FILE}`, import.meta.url));
    if (!res.ok) throw new Error(`Không tải được alpha map ${VIDEO_ALPHA_FILE}`);
    const bmp = await createImageBitmap(await res.blob()), cv = new OffscreenCanvas(VIDEO_ALPHA_SIZE, VIDEO_ALPHA_SIZE), ctx = cv.getContext('2d');
    ctx.drawImage(bmp, 0, 0, VIDEO_ALPHA_SIZE, VIDEO_ALPHA_SIZE); bmp.close();
    const { data } = ctx.getImageData(0, 0, VIDEO_ALPHA_SIZE, VIDEO_ALPHA_SIZE); cv.width = cv.height = 0;
    return { size: VIDEO_ALPHA_SIZE, data: Float32Array.from({ length: VIDEO_ALPHA_SIZE * VIDEO_ALPHA_SIZE }, (_, p) => Math.max(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]) / 255) };
  })().catch((e) => { tplPromise = null; throw e; }));
}

async function readMeta(input, vTrack, aTrack) {
  if (!(await vTrack.canDecode().catch(() => true))) throw new Error('Trình duyệt không giải mã được codec video này');
  const [width, height, firstTs, codec, durMeta, stats, audioCodec] = await Promise.all([
    vTrack.getDisplayWidth(), vTrack.getDisplayHeight(),
    vTrack.getFirstTimestamp().catch(() => 0), vTrack.getCodec().catch(() => null),
    input.getDurationFromMetadata([vTrack], { skipLiveWait: true }).catch(() => null),
    vTrack.computePacketStats().catch(() => null), aTrack ? aTrack.getCodec().catch(() => null) : null,
  ]);
  if (width % 2 || height % 2) throw new Error(`Kích thước ${width}×${height} lẻ, H.264 yêu cầu rộng và cao chẵn`);
  const duration = Number.isFinite(durMeta) && durMeta > 0 ? durMeta : await vTrack.computeDuration({ skipLiveWait: true }).catch(() => 0);
  const fps = Number.isFinite(stats?.averagePacketRate) && stats.averagePacketRate > 0 ? stats.averagePacketRate : 30;
  const frameCount = stats?.packetCount > 0 ? stats.packetCount : Math.max(1, Math.round(duration * fps));
  return {
    width, height, firstTimestamp: Number.isFinite(firstTs) ? firstTs : 0, duration: Number.isFinite(duration) ? duration : 0,
    fps, frameCount, codec, bitrate: Number.isFinite(stats?.averageBitrate) ? stats.averageBitrate : 0, hasAudio: Boolean(aTrack), audioCodec,
  };
}

async function sampleRoiFrames(vTrack, meta, roi, isCancelled) {
  const skip = meta.duration > 0.8 ? 0.5 : meta.duration * 0.1, n = Math.min(12, Math.max(1, meta.frameCount));
  const t0 = meta.firstTimestamp + skip, span = Math.max(0.05, meta.duration - skip);
  const stamps = Array.from({ length: n }, (_, i) => t0 + span * ((i + 0.5) / n));
  const roiCv = new OffscreenCanvas(roi.w, roi.h), roiCtx = roiCv.getContext('2d', { willReadFrequently: true }), frames = [];
  try {
    for await (const sample of new VideoSampleSink(vTrack).samplesAtTimestamps(stamps)) {
      if (isCancelled()) { sample?.close(); break; }
      if (!sample) continue;
      try {
        roiCtx.clearRect(0, 0, roi.w, roi.h); sample.draw(roiCtx, roi.x, roi.y, roi.w, roi.h, 0, 0, roi.w, roi.h);
        const { data } = roiCtx.getImageData(0, 0, roi.w, roi.h), luma = new Float32Array(roi.w * roi.h), minC = new Float32Array(roi.w * roi.h);
        for (let i = 0, p = 0; p < luma.length; i += 4, p++) {
          luma[p] = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255;
          minC[p] = Math.min(data[i], data[i + 1], data[i + 2]) / 255;
        }
        frames.push({ luma, minC });
      } finally { sample.close(); }
      await yieldMacro();
    }
  } finally { roiCv.width = roiCv.height = 0; }
  return frames;
}

async function pickAvcConfig(width, height, fps, bitrate) {
  const mbs = Math.ceil(width / 16) * Math.ceil(height / 16), allLv = ['1f', '28', '29', '2a', '32', '33'];
  const minIdx = mbs <= 3600 && bitrate <= 14e6 ? 0 : mbs <= 8192 && bitrate <= 20e6 ? 1 : mbs <= 8704 && bitrate <= 50e6 ? 3 : mbs <= 22080 ? 4 : 5;
  for (const hw of ['no-preference', 'prefer-software']) for (const prof of ['6400', '4d00', '4200', '42e0']) for (const lv of allLv.slice(minIdx)) {
    const cfg = { codec: `avc1.${prof}${lv}`, width, height, bitrate, framerate: fps, latencyMode: 'quality', hardwareAcceleration: hw, avc: { format: 'avc' } };
    const sup = await VideoEncoder.isConfigSupported(cfg).catch(() => null);
    if (sup?.supported) return sup.config ? { ...cfg, ...sup.config, avc: { format: 'avc' } } : cfg;
  }
  throw new Error(`Trình duyệt không hỗ trợ mã hoá video H.264 (AVC) ở độ phân giải ${width}×${height}`);
}

async function zoomPatch3x(img, srcCtx, dstCtx, dstCv) {
  srcCtx.putImageData(img, 0, 0); dstCtx.imageSmoothingEnabled = false;
  dstCtx.drawImage(srcCtx.canvas, 0, 0, dstCv.width, dstCv.height);
  return dstCv.convertToBlob({ type: 'image/png' });
}

async function copyAudioTrack(aTrack, aSource, isCancelled) {
  const decoderConfig = await aTrack.getDecoderConfig().catch(() => null); let first = true;
  try {
    for await (const pkt of new EncodedPacketSink(aTrack).packets()) {
      if (isCancelled()) return;
      await aSource.add(pkt, first && decoderConfig ? { decoderConfig } : undefined); first = false;
    }
  } finally { if (!isCancelled()) aSource.close(); }
}

async function processVideo({ id, file, smooth = true }, job) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS }), isCancelled = () => job.cancelled;
  let encoder = null, output = null, frameCv = null, zoomSrc = null, zoomDst = null, audioPromise = null;
  try {
    const vTrack = await input.getPrimaryVideoTrack(); if (!vTrack) throw new Error('File không có luồng video hợp lệ');
    const aTrack = await input.getPrimaryAudioTrack().catch(() => null), meta = await readMeta(input, vTrack, aTrack);
    self.postMessage({ id, type: 'meta', meta }); if (isCancelled()) return self.postMessage({ id, type: 'cancelled' });

    const roi = getVideoRoiBounds(meta.width, meta.height);
    const frames = roi ? await sampleRoiFrames(vTrack, meta, roi, isCancelled) : [];
    if (isCancelled()) return self.postMessage({ id, type: 'cancelled' });
    const logo = roi ? detectLogoAcrossFrames(frames, roi, meta.width, meta.height, await loadVideoTemplate()) : { detected: false, score: 0 };
    if (!logo.detected) return self.postMessage({ id, type: 'not-found', detected: false, score: logo.score, meta, error: 'Không thấy logo Gemini' });

    const { width: w, height: h, fps, firstTimestamp, duration } = meta;
    const px0 = Math.max(0, logo.x - PATCH_PAD), py0 = Math.max(0, logo.y - PATCH_PAD);
    const patch = { x: px0, y: py0, w: Math.min(w, logo.x + logo.size + PATCH_PAD) - px0, h: Math.min(h, logo.y + logo.size + PATCH_PAD) - py0 };
    const minBr = Math.max(6_000_000, Math.round(12_000_000 * ((w * h) / (1920 * 1080))));
    const encCfg = await pickAvcConfig(w, h, fps, Math.round(Math.max(minBr, (meta.bitrate || 0) * 1.05)));

    const format = new Mp4OutputFormat(), target = new BufferTarget(); output = new Output({ format, target });
    const vSource = new EncodedVideoPacketSource('avc'); output.addVideoTrack(vSource);
    const canCopyAudio = Boolean(aTrack && meta.audioCodec && format.getSupportedAudioCodecs().includes(meta.audioCodec));
    const aSource = canCopyAudio ? new EncodedAudioPacketSource(meta.audioCodec) : null;
    if (aSource) output.addAudioTrack(aSource);
    await output.start(); if (aSource) audioPromise = copyAudioTrack(aTrack, aSource, isCancelled);

    let encErr = null, muxChain = Promise.resolve(), wakeDeq = null;
    job.onCancel = () => { wakeDeq?.(); wakeDeq = null; };
    encoder = new VideoEncoder({
      output: (chunk, cMeta) => {
        if (isCancelled() || encErr) return;
        const pkt = EncodedPacket.fromEncodedChunk(chunk);
        const m = cMeta?.decoderConfig ? { ...cMeta, decoderConfig: { colorSpace: BT709, ...cMeta.decoderConfig } } : cMeta;
        muxChain = muxChain.then(() => (isCancelled() ? undefined : vSource.add(pkt, m))).catch((e) => { encErr ||= e; });
      },
      error: (e) => { encErr ||= e; wakeDeq?.(); },
    });
    encoder.configure(encCfg);

    frameCv = new OffscreenCanvas(w, h); const frameCtx = frameCv.getContext('2d', { willReadFrequently: true });
    zoomSrc = new OffscreenCanvas(patch.w, patch.h); const zSrcCtx = zoomSrc.getContext('2d');
    zoomDst = new OffscreenCanvas(patch.w * 3, patch.h * 3); const zDstCtx = zoomDst.getContext('2d');
    const shotCount = Math.min(8, Math.max(1, meta.frameCount));
    const shotTargets = Array.from({ length: shotCount }, (_, i) => firstTimestamp + duration * ((i + 0.5) / shotCount));
    const pairs = [], tStart = performance.now(); let done = 0, nextShot = 0, lastKeyTs = -Infinity;

    for await (const sample of new VideoSampleSink(vTrack).samples()) {
      if (isCancelled() || encErr) { sample.close(); break; }
      let ts = 0, usTs = 0, usDur = Math.round(1e6 / fps);
      try {
        ts = sample.timestamp; usTs = sample.microsecondTimestamp; usDur = sample.microsecondDuration > 0 ? sample.microsecondDuration : usDur;
        sample.draw(frameCtx, 0, 0, w, h);
        const img = frameCtx.getImageData(patch.x, patch.y, patch.w, patch.h);
        const hitTime = duration > 0 ? ts >= shotTargets[nextShot] : done >= Math.floor(((nextShot + 0.5) / shotCount) * meta.frameCount);
        const takeShot = nextShot < shotCount && (hitTime || done + (shotCount - nextShot) >= meta.frameCount);
        const beforeP = takeShot ? zoomPatch3x(img, zSrcCtx, zDstCtx, zoomDst) : null;
        // TODO(Bước 3b): tinh chỉnh α từng khung (0.9..1.1×, kẹp ±0.05) chống nhấp nháy
        applyRemoval(img.data, patch.w, patch.h, logo.x - patch.x, logo.y - patch.y, logo.size, logo.alpha, logo.gain, smooth);
        // TODO(Bước 3b): đo residual viền và chạy LaMa WebGPU theo lô ô vá khi còn viền
        if (takeShot) { pairs.push({ time: Math.max(0, ts - firstTimestamp), before: await beforeP, after: await zoomPatch3x(img, zSrcCtx, zDstCtx, zoomDst) }); nextShot++; }
        frameCtx.putImageData(img, patch.x, patch.y);
      } finally { sample.close(); }

      const outFrame = new VideoFrame(frameCv, { timestamp: usTs, duration: usDur });
      const keyFrame = done === 0 || ts - lastKeyTs >= KEYFRAME_SEC - 1e-4; if (keyFrame) lastKeyTs = ts;
      try { encoder.encode(outFrame, { keyFrame }); } finally { outFrame.close(); }
      done++;

      while (!isCancelled() && !encErr && encoder.state === 'configured' && encoder.encodeQueueSize >= MAX_QUEUE) {
        await new Promise((res) => { wakeDeq = res; encoder.addEventListener('dequeue', res, { once: true }); }); wakeDeq = null;
      }
      if (done === 1 || done % PROG_EVERY === 0) {
        const total = Math.max(done, meta.frameCount), elapsed = (performance.now() - tStart) / 1000;
        self.postMessage({ id, type: 'progress', done, total, etaSec: done >= 4 ? Math.max(0, Math.round((elapsed / done) * (total - done))) : null });
        await yieldMacro();
      }
      if (done % BATCH_SIZE === 0) { await muxChain; await yieldMacro(); }
    }

    if (isCancelled()) return self.postMessage({ id, type: 'cancelled' });
    if (encErr) throw encErr;
    await encoder.flush(); encoder.close(); encoder = null;
    await muxChain; if (encErr) throw encErr;
    vSource.close(); if (audioPromise) await audioPromise;
    if (isCancelled()) return self.postMessage({ id, type: 'cancelled' });
    await output.finalize();
    self.postMessage({ id, type: 'done', blob: new Blob([target.buffer], { type: 'video/mp4' }), info: { pos: { x: logo.x, y: logo.y }, size: logo.size, score: logo.score, gain: logo.gain, profile: logo.profile }, meta: { ...meta, frameCount: done, hasAudio: canCopyAudio }, pairs });
  } catch (err) {
    self.postMessage(isCancelled() ? { id, type: 'cancelled' } : { id, type: 'error', error: String(err?.message || err) });
  } finally {
    if (encoder && encoder.state !== 'closed') try { encoder.close(); } catch { /* bỏ qua */ }
    if (output && output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
    await audioPromise?.catch(() => {}); input.dispose();
    [frameCv, zoomSrc, zoomDst].forEach((c) => { if (c) c.width = c.height = 0; });
  }
}

if (typeof self !== 'undefined') self.onmessage = (e) => {
  const d = e.data;
  if (d === 'cancel' || d?.type === 'cancel') { if (activeJob && (!d?.id || activeJob.id === d.id)) { activeJob.cancelled = true; activeJob.onCancel?.(); } return; }
  const job = { id: d.id, cancelled: false, onCancel: null }; activeJob = job;
  processVideo(d, job).finally(() => { if (activeJob === job) activeJob = null; });
};
