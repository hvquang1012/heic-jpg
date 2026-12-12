#!/usr/bin/env node
// Công cụ kiểm thử hồi quy cho tab Xoá logo (chạy bằng Node thuần, không cần npm).
// Cách dùng: node tools/test-unmark.mjs [thu-muc-mau] [--neg thu-muc-anh-sach]
// Không commit ảnh mẫu vào repo; có thể trỏ tới thư mục chứa ảnh Gemini + thư mục con nologo/clean.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ASSETS, getRoiBounds, processGeminiRoi, resizeAlpha } from '../js/unmark/gemini.js';
import { shiftAlpha } from '../js/unmark/refine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IMG_EXT = /\.(png|jpe?g|webp)$/i;
const NEG_DIR = /^(neg|negative|nologo|no[-_]?logo|clean)$/i;
const NEG_FILE = /^(neg|nologo|no[-_]?logo)/i;
const SKIP_PAIR = /([-_]clean|unmarked|expected|after)\.(png|jpe?g|webp)$/i;

// Giải mã PNG 8-bit (Gray/RGB/RGBA) bằng node:zlib; JPG/WEBP đổi tạm sang PNG qua sips (macOS)
function decodePng(buf) {
  let pos = 8, w = 0, h = 0, ct = 6;
  const idats = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('ascii', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; }
    else if (type === 'IDAT') idats.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : ct === 4 ? 2 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idats)), stride = w * bpp, scan = new Uint8Array(h * stride);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x], a = x >= bpp ? scan[dst + x - bpp] : 0, b = y > 0 ? scan[dst - stride + x] : 0, c = x >= bpp && y > 0 ? scan[dst - stride + x - bpp] : 0;
      scan[dst + x] = (v + (f === 1 ? a : f === 2 ? b : f === 3 ? ((a + b) >> 1) : f === 4 ? paeth(a, b, c) : 0)) & 255;
    }
  }
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    if (bpp === 4) rgba.set(scan.subarray(i * 4, i * 4 + 4), i * 4);
    else if (bpp === 3) { rgba[i * 4] = scan[i * 3]; rgba[i * 4 + 1] = scan[i * 3 + 1]; rgba[i * 4 + 2] = scan[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
    else { rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = scan[i * bpp]; rgba[i * 4 + 3] = 255; }
  }
  return { w, h, rgba };
}

function decodeImageFile(filePath, tmpDir) {
  const buf = fs.readFileSync(filePath);
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    try { return decodePng(buf); } catch { /* rơi về sips nếu PNG 16-bit/interlaced/palette */ }
  }
  const out = path.join(tmpDir, `${path.basename(filePath)}.png`);
  execFileSync('sips', ['-s', 'format', 'png', filePath, '--out', out], { stdio: 'ignore' });
  const dec = decodePng(fs.readFileSync(out));
  fs.rmSync(out, { force: true });
  return dec;
}

function loadTemplates() {
  const out = {};
  for (const [k, [file, size]] of Object.entries(ASSETS)) {
    const { rgba } = decodePng(fs.readFileSync(path.join(ROOT, 'assets/unmark', file)));
    out[k] = { size, data: Float32Array.from({ length: size * size }, (_, p) => Math.max(rgba[p * 4], rgba[p * 4 + 1], rgba[p * 4 + 2]) / 255) };
  }
  return out;
}

function runOnRgba(rgba, w, h, templates) {
  const roi = getRoiBounds(w, h, 'auto');
  if (!roi) return { res: { detected: false, score: 0 }, changedPixels: 0, roi: null, buf: null };
  const buf = new Uint8ClampedArray(roi.w * roi.h * 4);
  for (let r = 0; r < roi.h; r++) buf.set(rgba.subarray(((roi.y + r) * w + roi.x) * 4, ((roi.y + r) * w + roi.x + roi.w) * 4), r * roi.w * 4);
  const before = buf.slice();
  const res = processGeminiRoi(buf, { roiX: roi.x, roiY: roi.y, roiW: roi.w, roiH: roi.h, imgW: w, imgH: h, smooth: true }, templates);
  let changedPixels = 0;
  for (let i = 0; i < buf.length; i += 4) if (buf[i] !== before[i] || buf[i + 1] !== before[i + 1] || buf[i + 2] !== before[i + 2]) changedPixels++;
  return { res, changedPixels, roi, buf };
}

function walkFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, out);
    else if (IMG_EXT.test(e.name)) out.push(full);
  }
  return out.sort();
}

function makeScene(w, h, mode) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    let r = 90 + (x / w) * 60, g = 75 + (y / h) * 55, b = 60 + ((x + y) / (w + h)) * 50;
    if (mode === 'tex') { const t = Math.sin(x * 0.31) * 18 + Math.cos(y * 0.27) * 14 + (((x * 37) ^ (y * 19)) & 15); r += t; g += t; b += t; }
    else if (mode === 'dark') { r = 38 + (x / w) * 28; g = 34 + (y / h) * 24; b = 30 + ((x + y) / (w + h)) * 20; }
    else if (mode === 'sky') { r = 135 + (y / h) * 40; g = 175 + (y / h) * 35; b = 215 + (y / h) * 25; }
    rgba[i] = Math.max(0, Math.min(255, Math.round(r))); rgba[i + 1] = Math.max(0, Math.min(255, Math.round(g))); rgba[i + 2] = Math.max(0, Math.min(255, Math.round(b))); rgba[i + 3] = 255;
  }
  return rgba;
}

function stampLogo(rgba, w, h, x, y, s, alpha, gain = 1) {
  for (let r = 0; r < s; r++) for (let c = 0; c < s; c++) {
    const a = Math.min(0.99, alpha[r * s + c] * gain); if (!a) continue;
    const px = x + c, py = y + r; if (px < 0 || py < 0 || px >= w || py >= h) continue;
    const i = (py * w + px) * 4;
    for (let ch = 0; ch < 3; ch++) rgba[i + ch] = Math.round(a * 255 + (1 - a) * rgba[i + ch]);
  }
}

// Parse CLI args
const args = process.argv.slice(2);
let sampleDir = null, negDir = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--neg' && args[i + 1]) negDir = args[++i];
  else if (!sampleDir) sampleDir = args[i];
}

const templates = loadTemplates();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unmark-test-'));
let posTotal = 0, fnCount = 0, negTotal = 0, fpCount = 0, cleanModified = 0;
const notable = [];

try {
  // 1. Quét thư mục mẫu người dùng truyền vào (nếu có)
  if (sampleDir && fs.existsSync(sampleDir)) {
    for (const full of walkFiles(sampleDir)) {
      const rel = path.relative(sampleDir, full), parts = rel.split(path.sep), base = path.basename(full);
      if (SKIP_PAIR.test(base)) continue;
      const isNeg = parts.slice(0, -1).some((p) => NEG_DIR.test(p)) || NEG_FILE.test(base);
      const { w, h, rgba } = decodeImageFile(full, tmpDir);
      const { res, changedPixels } = runOnRgba(rgba, w, h, templates);
      if (isNeg) {
        negTotal++; if (res.detected) fpCount++; if (changedPixels > 0) cleanModified++;
      } else {
        posTotal++; if (!res.detected) fnCount++;
        notable.push({ rel, w, h, ...res });
      }
    }
  }
  if (negDir && fs.existsSync(negDir)) {
    for (const full of walkFiles(negDir)) {
      const { w, h, rgba } = decodeImageFile(full, tmpDir);
      const { res, changedPixels } = runOnRgba(rgba, w, h, templates);
      negTotal++; if (res.detected) fpCount++; if (changedPixels > 0) cleanModified++;
    }
  }

  // 2. Bộ kiểm thử chuẩn không logo (bổ sung luôn có ít nhất 6 ảnh sạch)
  for (const [w, h, mode] of [[1400, 1200, 'grad'], [1400, 1200, 'tex'], [1200, 900, 'sky'], [1000, 750, 'dark'], [800, 600, 'tex'], [1376, 768, 'sky']]) {
    const { res, changedPixels } = runOnRgba(makeScene(w, h, mode), w, h, templates);
    negTotal++; if (res.detected) fpCount++; if (changedPixels > 0) cleanModified++;
  }

  // 3. Kiểm thử logo lệch size ±2px (đo max |khôi phục - gốc| trên toàn ô ROI)
  const misCases = [
    ['V2_96_s-2', 1400, 1200, 'v2_96', 96, 192, 94, 0, 0, 'grad'],
    ['V2_96_s+2', 1400, 1200, 'v2_96', 96, 192, 98, 0, 0, 'grad'],
    ['V2_96_s+2_sub', 1400, 1200, 'v2_96', 96, 192, 98, 0.5, 0.5, 'grad'],
    ['V2_96_s-2_tex', 1400, 1200, 'v2_96', 96, 192, 94, 0, 0, 'tex'],
    ['V2_48_s-2', 1200, 896, 'v2_96', 48, 96, 46, 0, 0, 'grad'],
    ['V2_48_s+2', 1200, 896, 'v2_96', 48, 96, 50, 0, 0, 'dark'],
    ['V1_48_s-2', 1000, 750, 'v1_48', 48, 32, 46, 0, 0, 'grad'],
    ['V1_48_s+2', 1000, 750, 'v1_48', 48, 32, 50, 0.5, 0, 'grad'],
  ];
  let misHalo = 0;
  const misDetails = [];
  for (const [name, w, h, tpl, s0, mg, sz, dx, dy, mode] of misCases) {
    const gt = makeScene(w, h, mode), img = gt.slice();
    const alpha = shiftAlpha(resizeAlpha(templates[tpl].data, templates[tpl].size, sz), sz, dx, dy);
    const lx = w - mg - Math.round((s0 + sz) / 2), ly = h - mg - Math.round((s0 + sz) / 2);
    stampLogo(img, w, h, lx, ly, sz, alpha);
    const { res, roi, buf } = runOnRgba(img, w, h, templates);
    let maxDiff = 0;
    if (roi && buf) {
      for (let r = 0; r < roi.h; r++) for (let c = 0; c < roi.w; c++) {
        const bi = (r * roi.w + c) * 4, gi = ((roi.y + r) * w + roi.x + c) * 4;
        for (let ch = 0; ch < 3; ch++) maxDiff = Math.max(maxDiff, Math.abs(buf[bi + ch] - gt[gi + ch]));
      }
    }
    if (!res.detected || maxDiff > 15) misHalo++;
    misDetails.push(`${name}:sz=${res.size},max=${maxDiff},corr=${(res.residual || 0).toFixed(2)}`);
  }

  // 4. Kiểm thử logo tối (gain < 1: chống xoá quá tay như 20260616)
  let darkOverFail = 0;
  for (const gTrue of [0.60, 0.72]) {
    const w = 1400, h = 1200, gt = makeScene(w, h, 'grad'), img = gt.slice();
    stampLogo(img, w, h, w - 192 - 96, h - 192 - 96, 96, templates.v2_96.data, gTrue);
    const { res, roi, buf } = runOnRgba(img, w, h, templates);
    let maxDiff = 0;
    for (let r = 0; r < roi.h; r++) for (let c = 0; c < roi.w; c++) {
      const bi = (r * roi.w + c) * 4, gi = ((roi.y + r) * w + roi.x + c) * 4;
      for (let ch = 0; ch < 3; ch++) maxDiff = Math.max(maxDiff, Math.abs(buf[bi + ch] - gt[gi + ch]));
    }
    if (!res.detected || maxDiff > 15) darkOverFail++;
  }

  // 5. Kiểm thử lệch bảng vị trí: ảnh 896×1200, logo 48px ở margin 76 (@772, 1076)
  let offCatFail = 0;
  const offCatDetails = [];
  for (const mode of ['grad', 'tex', 'dark']) {
    const w = 896, h = 1200, sz = 48, mg = 76, lx = w - mg - sz, ly = h - mg - sz;
    const gt = makeScene(w, h, mode), img = gt.slice();
    stampLogo(img, w, h, lx, ly, sz, resizeAlpha(templates.v2_96.data, 96, sz));
    const { res, roi, buf } = runOnRgba(img, w, h, templates);
    let sumErr = 0, maxDiff = 0;
    if (roi && buf) {
      for (let r = 0; r < sz; r++) for (let c = 0; c < sz; c++) {
        const bi = ((ly - roi.y + r) * roi.w + (lx - roi.x + c)) * 4, gi = ((ly + r) * w + (lx + c)) * 4;
        for (let ch = 0; ch < 3; ch++) { const d = Math.abs(buf[bi + ch] - gt[gi + ch]); sumErr += d; if (d > maxDiff) maxDiff = d; }
      }
    }
    const meanErr = sumErr / (sz * sz * 3);
    if (!res.detected || res.size !== 48 || res.hasHalo || meanErr >= 1) offCatFail++;
    offCatDetails.push(`${mode}:sz=${res.size}@${res.x},${res.y},halo=${res.hasHalo},err=${meanErr.toFixed(2)}/255,max=${maxDiff}`);
  }

  // In báo cáo gọn để kiểm tra & dán commit message
  if (notable.length) {
    console.log('=== Mẫu thực tế ===');
    for (const r of notable) {
      console.log(`  ${r.rel} (${r.w}x${r.h}): ${r.detected ? `${r.profile} ${r.size}px ncc=${r.score.toFixed(2)} g=${r.gain} corr=${r.residual.toFixed(2)} halo=${r.hasHalo}` : `BỎ SÓT ncc=${r.score.toFixed(2)}`}`);
    }
  }
  console.log('=== Lệch size ±2px ===');
  console.log('  ' + misDetails.join(' | '));
  console.log('=== Lệch bảng vị trí (896×1200, 48px @772,1076) ===');
  console.log('  ' + offCatDetails.join(' | '));
  console.log('=== Tóm tắt test-unmark ===');
  console.log(`Nhận nhầm (FP): ${fpCount}/${negTotal} | Bỏ sót (FN): ${fnCount}/${posTotal}`);
  console.log(`Logo lệch size ±2px còn viền (max lệch > 15): ${misHalo}/${misCases.length}`);
  console.log(`Logo lệch bảng vị trí (896×1200, 48px @margin 76) lỗi: ${offCatFail}/3`);
  console.log(`Logo tối (gain 0.60/0.72) xoá quá tay (max lệch > 15): ${darkOverFail}/2`);
  console.log(`Ảnh sạch bị sửa pixel: ${cleanModified}/${negTotal}`);
  if (fpCount || misHalo || offCatFail || darkOverFail || cleanModified) process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
