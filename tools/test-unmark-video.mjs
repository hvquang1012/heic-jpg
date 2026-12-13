#!/usr/bin/env node
// Kiểm thử xoá logo video: unit test catalog + E2E WebCodecs (HW & SW padded decoder) + ΔRGB/PSNR ffmpeg thuần.
// Cách dùng: node tools/test-unmark-video.mjs [thu-muc-mau] [--sheet-out sheet.png] [--compare-out compare.png]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getVideoCandidates, getVideoRoiBounds } from '../js/unmark/video-catalog.js';
import { makeSyntheticVideos, verifyColorAndPsnr, renderColorComparePng } from './video-quality-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };

function runCatalogUnitTests() {
  const c1080 = getVideoCandidates(1920, 1080), c1080p = getVideoCandidates(1080, 1920);
  assert.equal(c1080[0].size, 72); assert.equal(c1080[0].x, 1740); assert.equal(c1080[1].x, 1704);
  assert.equal(c1080p[0].x, 900); assert.equal(c1080p[1].y, 1704);
  const c720 = getVideoCandidates(1280, 720), c720p = getVideoCandidates(720, 1280);
  assert.equal(c720[0].size, 48); assert.equal(c720[1].x, 1136); assert.equal(c720p[1].y, 1136);
  assert.equal(getVideoCandidates(3840, 2160)[0].size, 144);
  assert.equal(getVideoCandidates(854, 480)[0].size, 32);
  assert.ok(getVideoRoiBounds(1920, 1080).w > 120);
  assert.deepEqual(getVideoCandidates(0, 0), []);
  console.log('PASS [unit] video-catalog.js (1080p, 720p ngang/doc, 4K, 480p, scale canh ngan)');
}

function findChrome() {
  const cands = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].filter(Boolean);
  const pwDir = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  if (fs.existsSync(pwDir)) for (const d of fs.readdirSync(pwDir).sort().reverse()) {
    if (!d.startsWith('chromium-')) continue;
    for (const arch of ['chrome-mac-arm64', 'chrome-mac']) cands.push(path.join(pwDir, d, arch, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
  }
  const hit = cands.find((p) => fs.existsSync(p));
  if (hit) return hit;
  if (process.platform === 'darwin') {
    try {
      const apps = execFileSync('mdfind', ["kMDItemCFBundleIdentifier == 'com.google.Chrome' || kMDItemCFBundleIdentifier == 'com.google.chrome.for.testing' || kMDItemCFBundleIdentifier == 'org.chromium.Chromium' || kMDItemCFBundleIdentifier == 'com.microsoft.edgemac'"]).toString().trim().split('\n').filter(Boolean);
      for (const app of apps) { const bin = path.join(app, 'Contents/MacOS', path.basename(app, '.app')); if (fs.existsSync(bin)) return bin; }
    } catch { /* bỏ qua */ }
  }
  return null;
}

function startServer(sampleMap, outDir) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
      if (req.method === 'POST' && urlPath.startsWith('/__out__/')) {
        const dst = path.join(outDir, path.basename(urlPath.slice('/__out__/'.length)));
        const ws = fs.createWriteStream(dst); req.pipe(ws);
        ws.on('finish', () => { res.writeHead(200, headers); res.end('ok'); });
        return;
      }
      const filePath = urlPath.startsWith('/__samples__/') ? sampleMap.get(urlPath.slice('/__samples__/'.length)) : path.join(ROOT, urlPath.replace(/^\/+/, ''));
      if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { ...headers, 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': fs.statSync(filePath).size });
      fs.createReadStream(filePath).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

async function runBrowserE2E(chromeBin, port, sampleList, { sheetName = '', cancelName = '', extraFlags = [] } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-video-cdp-'));
  const q = new URLSearchParams({ run: '1', upload: '1', samples: sampleList.map((s) => `${s.name}:${s.expectFound ? 1 : 0}:${s.audioMode || 'exact'}`).join(','), sheet: sheetName, cancel: cancelName });
  const url = `http://127.0.0.1:${port}/tools/video-test.html?${q}`;
  const proc = spawn(chromeBin, ['--headless=new', '--no-first-run', '--no-default-browser-check', ...extraFlags, `--user-data-dir=${userDir}`, '--remote-debugging-port=0', url], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    let wsUrl = null;
    for await (const chunk of proc.stderr) { const m = chunk.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/); if (m) { wsUrl = m[1]; break; } }
    const cdpPort = new URL(wsUrl).port; let page = null;
    for (let i = 0; i < 30 && !page; i++) {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json().catch(() => []);
      page = targets.find((t) => t.type === 'page'); if (!page) await new Promise((r) => setTimeout(r, 150));
    }
    if (!page) throw new Error('Không tìm thấy tab trình duyệt qua CDP');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r, { once: true }));
    let seq = 1;
    const evalJs = (expression) => new Promise((resolve, reject) => {
      const id = seq++;
      const onMsg = (ev) => {
        const d = JSON.parse(ev.data); if (d.id !== id) return;
        ws.removeEventListener('message', onMsg);
        if (d.result?.exceptionDetails) reject(new Error(d.result.exceptionDetails.text)); else resolve(d.result?.result?.value);
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { awaitPromise: true, returnByValue: true, expression } }));
    });
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const done = await evalJs('window.__VIDEO_TEST_DONE__ || null');
      if (done) { ws.close(); return done; }
      await new Promise((r) => setTimeout(r, 400));
    }
    ws.close(); throw new Error('Hết thời gian chờ kết quả kiểm thử trình duyệt');
  } finally {
    proc.kill(); await new Promise((r) => setTimeout(r, 300)); fs.rmSync(userDir, { recursive: true, force: true });
  }
}

function reportPass(label, res, sampleByName, outDir) {
  console.log(`=== ${label} ===`);
  let allOk = Boolean(res.ok);
  for (const r of res.results) {
    if (!r.expectFound) { console.log(`  ${r.ok ? 'PASS' : 'FAIL'} [no-logo] ${r.name}: type=${r.type} ncc=${(r.score || 0).toFixed(3)} (${r.elapsedMs}ms)`); continue; }
    const spec = sampleByName.get(r.name), outPath = path.join(outDir, r.name);
    const qm = r.ok && fs.existsSync(outPath) ? verifyColorAndPsnr({ inPath: spec.filePath, outPath, gtPath: spec.gtPath, width: r.srcW, height: r.srcH, logo: { x: r.pos.x, y: r.pos.y, size: r.size } }) : null;
    const matrixOk = !spec.expectMatrix || qm?.outColorSpace === spec.expectMatrix;
    const rowOk = r.ok && Boolean(qm?.colorOk && qm?.psnrOk && matrixOk);
    if (!rowOk) allOk = false;
    const psnrStr = qm?.logoPsnr != null ? ` psnr=${qm.logoPsnr.toFixed(1)}dB` : '';
    const warnStr = r.warnings?.length ? ` [${r.warnings.join('; ')}]` : '', errStr = r.error ? ` err=${r.error}` : '';
    console.log(`  ${rowOk ? 'PASS' : 'FAIL'} ${r.name} (${r.srcW}x${r.srcH}): fr=${r.outFrames}/${r.srcFrames} aud=${r.outAudio}/${r.srcAudio}(${r.audioMode === 'transcode' ? 'transcoded' : `exact=${r.audioExact}`}) cs=${qm?.outColorSpace}/${qm?.outColorRange} ΔRGB=${qm?.outsideMeanAbsDiff.toFixed(2)}${psnrStr} time=${(r.elapsedMs / 1000).toFixed(2)}s${warnStr}${errStr}`);
  }
  if (res.cancelTest) console.log(`  ${res.cancelTest.ok ? 'PASS' : 'FAIL'} [cancel]: type=${res.cancelTest.type} prog=${res.cancelTest.progCount} (${res.cancelTest.elapsedMs}ms)`);
  return allOk;
}

runCatalogUnitTests();
const args = process.argv.slice(2); let sampleDir = null, sheetOut = null, compareOut = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--sheet-out' && args[i + 1]) sheetOut = args[++i];
  else if (args[i] === '--compare-out' && args[i + 1]) compareOut = args[++i];
  else if (!sampleDir) sampleDir = args[i];
}
const chromeBin = findChrome();
if (!chromeBin) { console.log('Bỏ qua E2E WebCodecs (không tìm thấy Chrome/Chromium; mở tools/video-test.html trong trình duyệt).'); process.exit(0); }

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-video-samples-')), outDir = path.join(tmpDir, 'out');
fs.mkdirSync(outDir); const sampleList = [];
try {
  if (sampleDir && fs.existsSync(sampleDir)) {
    for (const f of fs.readdirSync(sampleDir).filter((n) => /\.(mp4|mov|webm)$/i.test(n)).sort()) {
      sampleList.push({ name: f, filePath: path.join(sampleDir, f), gtPath: null, expectFound: !/^(veo-|clean|nologo)/i.test(f), audioMode: /\.webm$/i.test(f) ? 'transcode' : 'exact' });
    }
  }
  for (const syn of makeSyntheticVideos(tmpDir, ROOT)) sampleList.push(syn);
  const sampleByName = new Map(sampleList.map((s) => [s.name, s]));
  const { srv, port } = await startServer(new Map(sampleList.map((s) => [s.name, s.filePath])), outDir);
  try {
    const sheetName = sampleList.find((s) => s.expectFound && s.name === '20260615-2.mp4')?.name || 'bench-1080p-8s.mp4';
    const res1 = await runBrowserE2E(chromeBin, port, sampleList, { sheetName, cancelName: 'bench-1080p-8s.mp4' });
    let ok = reportPass('E2E WebCodecs (Hardware NV12 + màu ffmpeg thuần + PSNR + Audio)', res1, sampleByName, outDir);
    if (sheetOut && res1.sheetPng) fs.writeFileSync(sheetOut, Buffer.from(res1.sheetPng.replace(/^data:image\/png;base64,/, ''), 'base64'));
    if (compareOut) {
      const cmpPairs = ['bt601-sample.mp4', '20260615-2.mp4'].filter((n) => sampleByName.has(n) && fs.existsSync(path.join(outDir, n))).map((n) => ({ inPath: sampleByName.get(n).filePath, outPath: path.join(outDir, n), timeSec: 1.0 }));
      if (cmpPairs.length) renderColorComparePng(cmpPairs, compareOut);
    }
    // Lượt 2: Software decoder (--disable-accelerated-video-decode) tạo khung I420 đệm 864×482 / 1920×1088 như Chrome Win/Linux
    const swSamples = ['bt601-sample.mp4', 'untagged-sample.mp4', 'bench-1080p-8s.mp4'].map((n) => sampleByName.get(n)).filter(Boolean);
    const res2 = await runBrowserE2E(chromeBin, port, swSamples, { extraFlags: ['--disable-accelerated-video-decode'] });
    ok = reportPass('E2E Software Decoder mô phỏng Win/Linux (I420 padded 864×482 / 1920×1088)', res2, sampleByName, outDir) && ok;
    if (!ok) process.exitCode = 1;
  } finally { srv.close(); }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
