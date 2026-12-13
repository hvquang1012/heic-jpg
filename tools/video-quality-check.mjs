// Tạo video mẫu chuẩn (BT.709 1080p, BT.601, Untagged, VP9+Vorbis) & đo sai lệch màu RGB / PSNR bằng ffmpeg thuần.
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function runFfmpeg(args) { execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: 'pipe' }); }

// Tạo 1 cặp video sạch (gt) + video đóng logo Gemini ✦ (hỗ trợ cả có tag màu lẫn untagged)
function buildPair({ tmpDir, logoPng, name, gtName, w, h, dur, logoSize, lx, ly, matrix, primaries, trc, untagged = false }) {
  const gtPath = path.join(tmpDir, gtName), outPath = path.join(tmpDir, name);
  const bars = `color=c=#00ff00:s=160x120:r=24:d=${dur}[g];color=c=#ff0000:s=160x120:r=24:d=${dur}[r];color=c=#0000ff:s=160x120:r=24:d=${dur}[b]`;
  const baseScene = `[0:v][g]overlay=20:20[s1];[s1][r]overlay=200:20[s2];[s2][b]overlay=380:20[sc]`;
  const toYuv = untagged ? 'format=yuv420p' : `scale=out_color_matrix=${matrix}:out_range=tv,format=yuv420p`;
  const colorFlags = untagged ? [] : ['-colorspace', primaries === 'smpte170m' ? 'smpte170m' : 'bt709', '-color_primaries', primaries, '-color_trc', trc, '-color_range', 'tv'];

  runFfmpeg([
    '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=24:duration=${dur}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${dur}`,
    '-filter_complex', `${bars};${baseScene};[sc]${toYuv}[v]`,
    '-map', '[v]', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', ...colorFlags, '-c:a', 'aac', '-b:a', '128k', gtPath,
  ]);
  runFfmpeg([
    '-f', 'lavfi', '-i', `testsrc2=size=${w}x${h}:rate=24:duration=${dur}`,
    '-loop', '1', '-i', logoPng,
    '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=48000:duration=${dur}`,
    '-filter_complex', `${bars};${baseScene};[1:v]scale=${logoSize}:${logoSize}:flags=area,format=gray[a];color=white:s=${logoSize}x${logoSize}:d=${dur},format=rgba[w];[w][a]alphamerge[lg];[sc][lg]overlay=${lx}:${ly}:shortest=1,${toYuv}[v]`,
    '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '14', ...colorFlags, '-c:a', 'aac', '-b:a', '128k', outPath,
  ]);
  return { name, filePath: outPath, gtPath, expectFound: true, audioMode: 'exact', expectMatrix: untagged ? 'unknown' : (primaries === 'smpte170m' ? 'smpte170m' : 'bt709') };
}

export function makeSyntheticVideos(tmpDir, rootDir) {
  const logoPng = path.join(rootDir, 'assets/unmark/bg_96.png');
  const bt709 = buildPair({ tmpDir, logoPng, name: 'bench-1080p-8s.mp4', gtName: 'gt-1080p.mp4', w: 1920, h: 1080, dur: 8, logoSize: 72, lx: 1704, ly: 864, matrix: 'bt709', primaries: 'bt709', trc: 'bt709' });
  const bt601 = buildPair({ tmpDir, logoPng, name: 'bt601-sample.mp4', gtName: 'gt-bt601.mp4', w: 854, h: 480, dur: 2.5, logoSize: 32, lx: 758, ly: 384, matrix: 'bt601', primaries: 'smpte170m', trc: 'smpte170m' });
  const untagged = buildPair({ tmpDir, logoPng, name: 'untagged-sample.mp4', gtName: 'gt-untagged.mp4', w: 1280, h: 720, dur: 2, logoSize: 48, lx: 1136, ly: 576, untagged: true });

  const vorbisPath = path.join(tmpDir, 'vorbis-sample.webm');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=2',
    '-loop', '1', '-i', logoPng,
    '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000:duration=2',
    '-filter_complex', 'color=c=#3a4a5a:s=320x240:r=24:d=2[bg];[0:v][bg]overlay=960:480[base];[1:v]scale=48:48:flags=area,format=gray[a];color=white:s=48x48:d=2,format=rgba[w];[w][a]alphamerge[lg];[base][lg]overlay=1136:576:shortest=1,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]',
    '-map', '[v]', '-map', '2:a', '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-crf', '16', '-b:v', '0', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', '-c:a', 'libvorbis', '-q:a', '4', vorbisPath,
  ]);
  const cleanPath = path.join(tmpDir, 'clean-nologo.mp4');
  runFfmpeg([
    '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=2.5',
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=2.5',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', cleanPath,
  ]);
  return [
    bt709, bt601, untagged,
    { name: 'vorbis-sample.webm', filePath: vorbisPath, gtPath: null, expectFound: true, audioMode: 'transcode', expectMatrix: 'bt709' },
    { name: 'clean-nologo.mp4', filePath: cleanPath, gtPath: null, expectFound: false, audioMode: 'none' },
  ];
}

function probeColor(filePath) {
  const raw = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_space,color_range,color_transfer,color_primaries', '-of', 'json', filePath]).toString();
  return JSON.parse(raw).streams?.[0] || {};
}

function decodeRgbFrame(filePath, timeSec) {
  return execFileSync('ffmpeg', ['-v', 'error', '-ss', String(timeSec), '-i', filePath, '-frames:v', '1', '-sws_flags', 'accurate_rnd+full_chroma_int', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 32 * 1024 * 1024 });
}

// Giải mã input & output bằng ffmpeg thuần theo đúng tag màu file (0 cờ ép): đo mean|ΔRGB| ngoài ô vá (< 2) và PSNR vùng logo (≥ 30)
export function verifyColorAndPsnr({ inPath, outPath, gtPath, width, height, logo, timeSec = 1.0, patchPad = 32 }) {
  const inCs = probeColor(inPath), outCs = probeColor(outPath);
  const rgbIn = decodeRgbFrame(inPath, timeSec), rgbOut = decodeRgbFrame(outPath, timeSec);
  const px0 = Math.max(0, logo.x - patchPad), py0 = Math.max(0, logo.y - patchPad);
  const px1 = Math.min(width, logo.x + logo.size + patchPad), py1 = Math.min(height, logo.y + logo.size + patchPad);
  let sumDiff = 0, outCount = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (x >= px0 && x < px1 && y >= py0 && y < py1) continue;
    const i = (y * width + x) * 3;
    sumDiff += Math.abs(rgbOut[i] - rgbIn[i]) + Math.abs(rgbOut[i + 1] - rgbIn[i + 1]) + Math.abs(rgbOut[i + 2] - rgbIn[i + 2]);
    outCount += 3;
  }
  const outsideMeanAbsDiff = outCount ? sumDiff / outCount : 0;

  let logoPsnr = null;
  if (gtPath) {
    const rgbGt = decodeRgbFrame(gtPath, timeSec);
    let sqErr = 0, logoCount = 0;
    for (let y = logo.y; y < logo.y + logo.size; y++) for (let x = logo.x; x < logo.x + logo.size; x++) {
      const i = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) { const d = rgbOut[i + c] - rgbGt[i + c]; sqErr += d * d; logoCount++; }
    }
    const mse = sqErr / Math.max(1, logoCount);
    logoPsnr = mse > 0 ? 10 * Math.log10((255 * 255) / mse) : 99;
  }
  return {
    outsideMeanAbsDiff, logoPsnr, inColorSpace: inCs.color_space || 'unknown', outColorSpace: outCs.color_space || 'unknown',
    outColorRange: outCs.color_range || 'unknown', colorOk: outsideMeanAbsDiff < 2.0, psnrOk: logoPsnr === null || logoPsnr >= 30.0,
  };
}

export function renderColorComparePng(pairs, outPngPath) {
  const inputs = [], filters = [];
  pairs.forEach((p, idx) => {
    inputs.push('-ss', String(p.timeSec ?? 1.0), '-i', p.inPath, '-ss', String(p.timeSec ?? 1.0), '-i', p.outPath);
    const a = idx * 2, b = idx * 2 + 1;
    filters.push(`[${a}:v]scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2:color=#11131a[l${idx}]`);
    filters.push(`[${b}:v]scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2:color=#11131a[r${idx}]`);
    filters.push(`[l${idx}][r${idx}]hstack=inputs=2[row${idx}]`);
  });
  const finalTag = pairs.length > 1 ? '[out]' : '[row0]';
  if (pairs.length > 1) filters.push(`${pairs.map((_, i) => `[row${i}]`).join('')}vstack=inputs=${pairs.length}[out]`);
  runFfmpeg([...inputs, '-filter_complex', filters.join(';'), '-map', finalTag, '-frames:v', '1', outPngPath]);
}
