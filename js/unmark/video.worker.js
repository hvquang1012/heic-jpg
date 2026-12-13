// Web Worker xoá logo Gemini ✦ trên video Veo/Flow: demux/mux mediabunny + WebCodecs + vá trực tiếp YUV.
import {
  ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, EncodedAudioPacketSource,
  EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, VideoSampleSink, canEncodeAudio,
} from '../../vendor/mediabunny/mediabunny.min.mjs';
import { VIDEO_ALPHA_FILE, VIDEO_ALPHA_SIZE, getVideoRoiBounds, detectLogoAcrossFrames } from './video-catalog.js';
import { createFramePatcher, EMPTY_COLOR_SPACE, stripAvcDescColor } from './video-patch.js';

const BATCH_SIZE = 32, MAX_QUEUE = 8, PROG_EVERY = 10, KEYFRAME_SEC = 2, ALIVE_MS = 5000;
const SAFE_MP4_AUDIO = new Set(['aac', 'mp3', 'opus', 'flac', 'ac3', 'eac3', 'pcm-s16', 'pcm-s16be', 'pcm-s24', 'pcm-s24be', 'pcm-f32']);
const AVC_LEVELS = [['1f', 3600, 108000, 14e6], ['20', 5120, 216000, 20e6], ['28', 8192, 245760, 20e6], ['29', 8192, 245760, 50e6], ['2a', 8704, 522240, 50e6], ['32', 22080, 589824, 135e6], ['33', 36864, 983040, 240e6], ['34', 36864, 2073600, 240e6]];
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

async function readMeta(input, vTrack, aTracks) {
  if (!(await vTrack.canDecode().catch(() => true))) throw new Error('Trình duyệt không giải mã được codec video này');
  const [width, height, firstTs, codec, durMeta, stats, audioCodec] = await Promise.all([vTrack.getDisplayWidth(), vTrack.getDisplayHeight(), vTrack.getFirstTimestamp().catch(() => 0), vTrack.getCodec().catch(() => null), input.getDurationFromMetadata([vTrack], { skipLiveWait: true }).catch(() => null), vTrack.computePacketStats().catch(() => null), aTracks[0] ? aTracks[0].getCodec().catch(() => null) : null]);
  if (width % 2 || height % 2) throw new Error(`Kích thước ${width}×${height} lẻ, H.264 yêu cầu rộng và cao chẵn`);
  const duration = Number.isFinite(durMeta) && durMeta > 0 ? durMeta : await vTrack.computeDuration({ skipLiveWait: true }).catch(() => 0);
  const fps = Number.isFinite(stats?.averagePacketRate) && stats.averagePacketRate > 0 ? stats.averagePacketRate : 30;
  const frameCount = stats?.packetCount > 0 ? stats.packetCount : Math.max(1, Math.round(duration * fps));
  return { width, height, firstTimestamp: Number.isFinite(firstTs) ? firstTs : 0, duration: Number.isFinite(duration) ? duration : 0, fps, frameCount, codec, bitrate: Number.isFinite(stats?.averageBitrate) ? stats.averageBitrate : 0, hasAudio: aTracks.length > 0, audioCodec, audioTrackCount: aTracks.length };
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
        for (let i = 0, p = 0; p < luma.length; i += 4, p++) { luma[p] = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) / 255; minC[p] = Math.min(data[i], data[i + 1], data[i + 2]) / 255; }
        frames.push({ luma, minC });
      } finally { sample.close(); }
      await yieldMacro();
    }
  } finally { roiCv.width = roiCv.height = 0; }
  return frames;
}

// Chọn profile + level H.264 theo cả macroblock khung lẫn tốc độ MB/s (có fps)
async function pickAvcConfig(width, height, fps, bitrate) {
  const mbs = Math.ceil(width / 16) * Math.ceil(height / 16), mbps = mbs * Math.max(1, fps);
  let minIdx = AVC_LEVELS.findIndex(([, fs, ps, br]) => mbs <= fs && mbps <= ps && bitrate <= br);
  if (minIdx < 0) minIdx = AVC_LEVELS.length - 1;
  for (const hw of ['no-preference', 'prefer-software']) for (const prof of ['6400', '4d00', '4200', '42e0']) for (const [lv] of AVC_LEVELS.slice(minIdx)) {
    const cfg = { codec: `avc1.${prof}${lv}`, width, height, bitrate, framerate: fps, latencyMode: 'quality', hardwareAcceleration: hw, avc: { format: 'avc' } };
    const sup = await VideoEncoder.isConfigSupported(cfg).catch(() => null);
    if (sup?.supported) return sup.config ? { ...cfg, ...sup.config, avc: { format: 'avc' } } : cfg;
  }
  throw new Error(`Trình duyệt không hỗ trợ mã hoá video H.264 (AVC) ở độ phân giải ${width}×${height}`);
}

async function prepareAudioTracks(aTracks, format, output, isCancelled, warnings) {
  const jobs = [], supported = format.getSupportedAudioCodecs();
  for (const track of aTracks) {
    const codec = await track.getCodec().catch(() => null);
    if (codec && SAFE_MP4_AUDIO.has(codec) && supported.includes(codec)) {
      const src = new EncodedAudioPacketSource(codec); output.addAudioTrack(src);
      jobs.push(async () => {
        const decoderConfig = await track.getDecoderConfig().catch(() => null); let first = true;
        try {
          for await (const pkt of new EncodedPacketSink(track).packets()) { if (isCancelled()) return; await src.add(pkt, first && decoderConfig ? { decoderConfig } : undefined); first = false; }
        } finally { if (!isCancelled()) src.close(); }
      });
      continue;
    }
    const canDec = await track.canDecode().catch(() => false), ch = await track.getNumberOfChannels().catch(() => 2), sr = await track.getSampleRate().catch(() => 48000);
    let outCodec = null;
    if (canDec) outCodec = (await canEncodeAudio('aac', { numberOfChannels: ch, sampleRate: sr, bitrate: 128000 }).catch(() => false)) ? 'aac' : (await canEncodeAudio('opus', { numberOfChannels: ch, sampleRate: sr, bitrate: 128000 }).catch(() => false)) ? 'opus' : null;
    if (canDec && outCodec) {
      const src = new AudioSampleSource({ codec: outCodec, bitrate: 128000 }); output.addAudioTrack(src);
      warnings.push(`Âm thanh ${codec || 'không rõ'} đã chuyển sang ${outCodec.toUpperCase()}`);
      jobs.push(async () => {
        try { for await (const s of new AudioSampleSink(track).samples()) { try { if (isCancelled()) break; await src.add(s); } finally { s.close(); } } }
        finally { if (!isCancelled()) src.close(); }
      });
    } else warnings.push(`Mất âm thanh: ${codec || 'không rõ'}`);
  }
  return jobs;
}

async function processVideo({ id, file, smooth = true }, job) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS }), isCancelled = () => job.cancelled;
  const aliveTimer = setInterval(() => { if (!isCancelled()) self.postMessage({ id, type: 'alive' }); }, ALIVE_MS);
  let encoder = null, output = null, patcher = null, audioPromise = null, audioErr = null;
  try {
    const vTrack = await input.getPrimaryVideoTrack(); if (!vTrack) throw new Error('File không có luồng video hợp lệ');
    const aTracks = await input.getAudioTracks().catch(() => []), meta = await readMeta(input, vTrack, aTracks);
    const srcDecCfg = await vTrack.getDecoderConfig().catch(() => null), scs = srcDecCfg?.colorSpace;
    const hasColorTag = Boolean(scs && (scs.matrix || scs.primaries || scs.transfer));
    self.postMessage({ id, type: 'meta', meta }); if (isCancelled()) return self.postMessage({ id, type: 'cancelled' });

    const roi = getVideoRoiBounds(meta.width, meta.height), frames = roi ? await sampleRoiFrames(vTrack, meta, roi, isCancelled) : [];
    if (isCancelled()) return self.postMessage({ id, type: 'cancelled' });
    const logo = roi ? detectLogoAcrossFrames(frames, roi, meta.width, meta.height, await loadVideoTemplate()) : { detected: false, score: 0 };
    if (!logo.detected) return self.postMessage({ id, type: 'not-found', detected: false, score: logo.score, meta, error: 'Không thấy logo Gemini' });

    const { width: w, height: h, fps, firstTimestamp, duration } = meta, warnings = [];
    const minBr = Math.max(10_000_000, Math.round(12_000_000 * ((w * h) / (1920 * 1080))));
    const encCfg = await pickAvcConfig(w, h, fps, Math.round(Math.max(minBr, (meta.bitrate || 0) * 1.05)));

    const format = new Mp4OutputFormat(), target = new BufferTarget(); output = new Output({ format, target });
    const vSource = new EncodedVideoPacketSource('avc'); output.addVideoTrack(vSource);
    const audioJobs = await prepareAudioTracks(aTracks, format, output, isCancelled, warnings);
    await output.start();
    if (audioJobs.length) audioPromise = Promise.all(audioJobs.map((fn) => fn())).catch((e) => { audioErr ||= e; });

    patcher = createFramePatcher({ width: w, height: h, logo, smooth, hasColorTag });
    let encErr = null, muxChain = Promise.resolve(), wakeDeq = null;
    job.onCancel = () => { wakeDeq?.(); wakeDeq = null; };
    encoder = new VideoEncoder({
      output: (chunk, cMeta) => {
        if (isCancelled() || encErr) return;
        const pkt = EncodedPacket.fromEncodedChunk(chunk);
        const m = !cMeta?.decoderConfig ? cMeta : patcher.outputColorSpace
          ? { ...cMeta, decoderConfig: { ...cMeta.decoderConfig, colorSpace: patcher.outputColorSpace } }
          : { ...cMeta, decoderConfig: { ...cMeta.decoderConfig, description: stripAvcDescColor(cMeta.decoderConfig.description), colorSpace: EMPTY_COLOR_SPACE } };
        muxChain = muxChain.then(() => (isCancelled() ? undefined : vSource.add(pkt, m))).catch((e) => { encErr ||= e; });
      },
      error: (e) => { encErr ||= e; wakeDeq?.(); },
    });
    encoder.configure(encCfg);

    const shotCount = Math.min(8, Math.max(1, meta.frameCount));
    const shotTargets = Array.from({ length: shotCount }, (_, i) => firstTimestamp + duration * ((i + 0.5) / shotCount));
    const pairs = [], tStart = performance.now(); let done = 0, nextShot = 0, lastKeyTs = -Infinity;

    for await (const sample of new VideoSampleSink(vTrack).samples()) {
      if (isCancelled() || encErr) { sample.close(); break; }
      let res = null, ts = 0;
      try {
        ts = sample.timestamp;
        const usTs = sample.microsecondTimestamp, usDur = sample.microsecondDuration > 0 ? sample.microsecondDuration : Math.round(1e6 / fps);
        const hitTime = duration > 0 ? ts >= shotTargets[nextShot] : done >= Math.floor(((nextShot + 0.5) / shotCount) * meta.frameCount);
        const takeShot = nextShot < shotCount && (hitTime || done + (shotCount - nextShot) >= meta.frameCount);
        res = await patcher.process(sample, { takeShot, usTs, usDur });
        if (takeShot && res.before && res.after) { pairs.push({ time: Math.max(0, ts - firstTimestamp), before: res.before, after: res.after }); nextShot++; }
      } finally { sample.close(); }

      const keyFrame = done === 0 || ts - lastKeyTs >= KEYFRAME_SEC - 1e-4; if (keyFrame) lastKeyTs = ts;
      try { encoder.encode(res.outFrame, { keyFrame }); } finally { res.outFrame.close(); }
      done++;

      while (!isCancelled() && !encErr && encoder.state === 'configured' && encoder.encodeQueueSize >= MAX_QUEUE) {
        await new Promise((r) => { wakeDeq = r; encoder.addEventListener('dequeue', r, { once: true }); }); wakeDeq = null;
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
    vSource.close();
    if (audioPromise) { await audioPromise; if (audioErr && !isCancelled()) throw audioErr; }
    if (isCancelled()) return self.postMessage({ id, type: 'cancelled' });
    await output.finalize();
    if (patcher.isHdr) warnings.push('Cảnh báo HDR (PQ/HLG): xuất H.264 8-bit có thể giảm dải sáng');
    if (patcher.fallbackReason) warnings.push(`Định dạng ${patcher.fallbackReason}: dùng fallback Canvas RGB`);
    self.postMessage({ id, type: 'done', blob: new Blob([target.buffer], { type: 'video/mp4' }), warnings, info: { pos: { x: logo.x, y: logo.y }, size: logo.size, score: logo.score, gain: logo.gain, profile: logo.profile }, meta: { ...meta, frameCount: done, hasAudio: audioJobs.length > 0, colorSpace: patcher.colorSpace }, pairs });
  } catch (err) {
    self.postMessage(isCancelled() ? { id, type: 'cancelled' } : { id, type: 'error', error: String(err?.message || err) });
  } finally {
    clearInterval(aliveTimer);
    if (encoder && encoder.state !== 'closed') try { encoder.close(); } catch { /* bỏ qua */ }
    if (output && output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
    await audioPromise; patcher?.dispose(); input.dispose();
  }
}

if (typeof self !== 'undefined') self.onmessage = (e) => {
  const d = e.data;
  if (d === 'cancel' || d?.type === 'cancel') { if (activeJob && (!d?.id || activeJob.id === d.id)) { activeJob.cancelled = true; activeJob.onCancel?.(); } return; }
  const job = { id: d.id, cancelled: false, onCancel: null }; activeJob = job;
  processVideo(d, job).finally(() => { if (activeJob === job) activeJob = null; });
};
