#!/usr/bin/env node
// Kiểm thử xoá logo video Veo/Flow: unit test catalog (Node) + WebCodecs E2E qua Chrome CDP (không cần npm).
// Cách dùng: node tools/test-unmark-video.mjs [thu-muc-video-mau] [--sheet-out duong-dan.png]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getVideoCandidates, getVideoRoiBounds } from '../js/unmark/video-catalog.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' };

function runCatalogUnitTests() {
  const c1080 = getVideoCandidates(1920, 1080);
  assert.equal(c1080[0].size, 72); assert.equal(c1080[0].x, 1740); assert.equal(c1080[0].y, 900);
  assert.equal(c1080[1].size, 72); assert.equal(c1080[1].x, 1704); assert.equal(c1080[1].y, 864);
  const c1080p = getVideoCandidates(1080, 1920);
  assert.equal(c1080p[0].x, 900); assert.equal(c1080p[0].y, 1740);
  assert.equal(c1080p[1].x, 864); assert.equal(c1080p[1].y, 1704);
  const c720 = getVideoCandidates(1280, 720);
  assert.equal(c720[0].size, 48); assert.equal(c720[0].x, 1160); assert.equal(c720[0].y, 600);
  assert.equal(c720[1].size, 48); assert.equal(c720[1].x, 1136); assert.equal(c720[1].y, 576);
  const c720p = getVideoCandidates(720, 1280);
  assert.equal(c720p[0].x, 600); assert.equal(c720p[0].y, 1160);
  assert.equal(c720p[1].x, 576); assert.equal(c720p[1].y, 1136);
  const c4k = getVideoCandidates(3840, 2160);
  assert.equal(c4k[0].size, 144); assert.equal(c4k[0].marginRight, 216);
  const cSmall = getVideoCandidates(848, 478);
  assert.equal(cSmall[0].size, 32); assert.ok(getVideoRoiBounds(1920, 1080).w > 120);
  assert.deepEqual(getVideoCandidates(0, 0), []);
  console.log('PASS [unit] video-catalog.js (1080p, 720p ngang/doc, 4K, scale canh ngan)');
}

function findChrome() {
  const cands = [process.env.CHROME_BIN, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'].filter(Boolean);
  const pwDir = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  if (fs.existsSync(pwDir)) {
    for (const d of fs.readdirSync(pwDir).sort().reverse()) {
      if (!d.startsWith('chromium-')) continue;
      for (const arch of ['chrome-mac-arm64', 'chrome-mac']) {
        cands.push(path.join(pwDir, d, arch, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
      }
    }
  }
  return cands.find((p) => fs.existsSync(p)) || null;
}

function makeSyntheticVideos(tmpDir) {
  const bench = path.join(tmpDir, 'bench-1080p-8s.mp4'), clean = path.join(tmpDir, 'clean-nologo.mp4');
  const logoPng = path.join(ROOT, 'assets/unmark/bg_96.png');
  execFileSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=24:duration=8',
    '-loop', '1', '-i', logoPng, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=8',
    '-filter_complex', '[1:v]scale=72:72:flags=area,format=gray[a];color=white:s=72x72:d=8,format=rgba[w];[w][a]alphamerge[lg];[0:v][lg]overlay=1704:864:shortest=1,format=yuv420p[v]',
    '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-c:a', 'aac', '-b:a', '128k', bench,
  ], { stdio: 'ignore' });
  execFileSync('ffmpeg', [
    '-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=3',
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=3',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', clean,
  ], { stdio: 'ignore' });
  return [
    { name: 'bench-1080p-8s.mp4', filePath: bench, expectFound: true },
    { name: 'clean-nologo.mp4', filePath: clean, expectFound: false },
  ];
}

function startServer(sampleMap) {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
      let filePath = null;
      if (urlPath.startsWith('/__samples__/')) filePath = sampleMap.get(urlPath.slice('/__samples__/'.length));
      else filePath = path.join(ROOT, urlPath.replace(/^\/+/, ''));
      if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { ...headers, 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': fs.statSync(filePath).size });
      fs.createReadStream(filePath).pipe(res);
    });
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

async function runBrowserE2E(chromeBin, port, sampleList, sheetName, cancelName) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-video-cdp-'));
  const q = new URLSearchParams({
    run: '1', samples: sampleList.map((s) => `${s.name}:${s.expectFound ? 1 : 0}`).join(','),
    sheet: sheetName, cancel: cancelName,
  });
  const url = `http://127.0.0.1:${port}/tools/video-test.html?${q}`;
  const proc = spawn(chromeBin, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--user-data-dir=${userDir}`, '--remote-debugging-port=0', url], { stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    let wsUrl = null;
    for await (const chunk of proc.stderr) {
      const m = chunk.toString().match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { wsUrl = m[1]; break; }
    }
    const cdpPort = new URL(wsUrl).port;
    let page = null;
    for (let i = 0; i < 30 && !page; i++) {
      const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json().catch(() => []);
      page = targets.find((t) => t.type === 'page');
      if (!page) await new Promise((r) => setTimeout(r, 150));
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
        if (d.result?.exceptionDetails) reject(new Error(d.result.exceptionDetails.text));
        else resolve(d.result?.result?.value);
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
    ws.close();
    throw new Error('Hết thời gian chờ kết quả kiểm thử trình duyệt');
  } finally {
    proc.kill();
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(userDir, { recursive: true, force: true });
  }
}

runCatalogUnitTests();

const args = process.argv.slice(2);
let sampleDir = null, sheetOut = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--sheet-out' && args[i + 1]) sheetOut = args[++i];
  else if (!sampleDir) sampleDir = args[i];
}
const chromeBin = findChrome();
if (!chromeBin) { console.log('Bỏ qua E2E WebCodecs (không tìm thấy Chrome/Chromium; hãy mở tools/video-test.html trong trình duyệt).'); process.exit(0); }

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-video-samples-'));
const sampleList = [];
try {
  if (sampleDir && fs.existsSync(sampleDir)) {
    for (const f of fs.readdirSync(sampleDir).filter((n) => /\.(mp4|mov|webm)$/i.test(n)).sort()) {
      sampleList.push({ name: f, filePath: path.join(sampleDir, f), expectFound: !/^(veo-|clean|nologo)/i.test(f) });
    }
  }
  for (const syn of makeSyntheticVideos(tmpDir)) sampleList.push(syn);
  const sampleMap = new Map(sampleList.map((s) => [s.name, s.filePath]));
  const { srv, port } = await startServer(sampleMap);
  try {
    const sheetName = sampleList.find((s) => s.expectFound && s.name !== 'bench-1080p-8s.mp4')?.name || 'bench-1080p-8s.mp4';
    const res = await runBrowserE2E(chromeBin, port, sampleList, sheetName, 'bench-1080p-8s.mp4');
    console.log('=== Kết quả kiểm thử video E2E (WebCodecs + mediabunny) ===');
    for (const r of res.results) {
      if (!r.expectFound) {
        console.log(`  ${r.ok ? 'PASS' : 'FAIL'} [no-logo] ${r.name}: type=${r.type} ncc=${(r.score || 0).toFixed(3)} (${r.elapsedMs}ms)`);
      } else {
        console.log(`  ${r.ok ? 'PASS' : 'FAIL'} ${r.name} (${r.srcW}x${r.srcH}): frames=${r.outFrames}/${r.srcFrames} dur=${r.outDur?.toFixed(2)}/${r.srcDur?.toFixed(2)}s audio=${r.outAudio}/${r.srcAudio} exactBytes=${r.audioExact} pairs=${r.pairs} ncc=${r.score?.toFixed(2)} time=${(r.elapsedMs / 1000).toFixed(2)}s`);
      }
    }
    if (res.cancelTest) console.log(`  ${res.cancelTest.ok ? 'PASS' : 'FAIL'} [cancel]: type=${res.cancelTest.type} prog=${res.cancelTest.progCount} (${res.cancelTest.elapsedMs}ms)`);
    if (sheetOut && res.sheetPng) {
      fs.writeFileSync(sheetOut, Buffer.from(res.sheetPng.replace(/^data:image\/png;base64,/, ''), 'base64'));
      console.log(`Đã lưu contact sheet: ${sheetOut}`);
    }
    if (!res.ok) process.exitCode = 1;
  } finally { srv.close(); }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
