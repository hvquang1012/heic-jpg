// Điều phối giao diện xoá logo Gemini ✦ trên video Veo/Flow: hàng đợi this.queue, watchdog 30s + alive, render từng thẻ.
import { baseName } from '../rename.js';
import { updateStats, isAutoRun } from '../workspace.js';
import { $, fmtSize, toast } from '../util.js';

export const VIDEO_ACCEPT = /\.(mp4|mov|webm)$/i;
export const isVideoFile = (file) => VIDEO_ACCEPT.test(file.name);

const WATCHDOG_MS = 30_000;
const hasWebCodecs = () => typeof VideoEncoder === 'function' && typeof VideoDecoder === 'function' && typeof OffscreenCanvas !== 'undefined';
const outNameOf = (file) => `${baseName(file.name).replace(/-clean$/i, '')}-clean.mp4`;
const fmtSec = (s) => (s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m${Math.round(s % 60)}s`);
const BADGE = { pending: 'Chờ', working: 'Đang xoá logo…', done: 'Đã xoá logo', skipped: 'Không thấy logo Gemini', cancelled: 'Đã huỷ', error: 'Lỗi' };
const resetItem = (it, status = 'pending', error = '') => Object.assign(it, { status, done: 0, total: it.meta?.frameCount || 0, etaSec: null, out: null, info: null, warnings: [], error, cancelling: false });

class VideoUnmarkController {
  constructor(ws, getOptions) {
    this.ws = ws; this.getOptions = getOptions;
    this.items = []; this.queue = []; this.cards = new Map(); this.nextId = 1; this.busy = false;
    this.worker = null; this.active = null; this.activeResolve = null; this.cancelTimer = null; this.watchdog = null;
    $('.dz-title', ws.root).textContent = 'Kéo thả ảnh, video hoặc thư mục vào đây';
    $('.dz-accept', ws.root).textContent = 'Hỗ trợ ảnh (PNG, JPG, WEBP, HEIC, DNG) & video Veo/Flow (MP4, MOV, WEBM) – tự gỡ logo Gemini ✦ hoặc tô tay AI trên ảnh';
    $('.pick-files', ws.root).textContent = 'Chọn ảnh / video';
    $('.autorun-pill span', ws.root).textContent = '⚡ Tự động chạy ngay khi thả ảnh / video';
    $('.autorun-pill', ws.root).title = $('.autorun-inline', ws.root).title = 'Tự động xử lý ngay khi thêm ảnh hoặc video mới';
    this.list = Object.assign(document.createElement('div'), { className: 'video-list' });
    ws.root.insertBefore(this.list, ws.list);
    // TODO(Bước 3b): tô tay vùng logo cho video & áp cùng mask cho loạt video cùng độ phân giải
    this.list.addEventListener('click', (e) => {
      const act = e.target.closest('[data-vact]')?.dataset.vact;
      const it = act && this.items.find((x) => x.id === +e.target.closest('.video-card').dataset.vid);
      if (!it) return;
      if (act === 'cancel') this.cancel(it); else if (act === 'start') this.startOne(it);
      else if (act === 'rerun') this.rerun(it); else if (act === 'remove') this.remove(it);
    });
  }

  get count() { return this.items.length; }
  hasPending() { return this.items.some((x) => x.status === 'pending'); }
  touch(it) { it.rev = (it.rev || 0) + 1; }

  enqueue(...items) {
    let added = false;
    for (const it of items) if (this.items.includes(it) && it.status === 'pending' && !this.queue.includes(it)) { this.queue.push(it); this.touch(it); added = true; }
    if (added) this.render(); this.drain();
  }

  add(entries) {
    const ok = hasWebCodecs(), added = entries.map(({ file, dir }) => resetItem({ id: this.nextId++, rev: 1, file, dir, meta: null, url: null, pairs: [] }, ok ? 'pending' : 'error', ok ? '' : 'Cần Chrome/Edge hoặc Safari 17+'));
    if (!ok) toast('Cần Chrome/Edge hoặc Safari 17+');
    this.items.push(...added); this.render();
    if (ok && isAutoRun()) this.enqueue(...added);
  }

  revoke(it) { if (it.url) { URL.revokeObjectURL(it.url); it.url = null; } for (const p of it.pairs || []) { if (p.beforeUrl) URL.revokeObjectURL(p.beforeUrl); if (p.afterUrl) URL.revokeObjectURL(p.afterUrl); } it.pairs = []; }
  remove(it) { if (it.status === 'working') return; this.queue = this.queue.filter((x) => x !== it); this.revoke(it); this.items = this.items.filter((x) => x !== it); this.render(); }
  clear() { if (this.busy) { toast('Đang xử lý video, bấm Huỷ trước khi xoá hết'); return false; } this.queue = []; this.items.forEach((i) => this.revoke(i)); this.items = []; this.render(); return true; }
  startOne(it) { if (it.status === 'pending' && hasWebCodecs()) this.enqueue(it); }
  // Luôn render lại từ file gốc (it.file), tuyệt đối không ghi đè hay xử lý chồng bản -clean
  rerun(it) { if (it.status === 'working') return; if (!hasWebCodecs()) return toast('Cần Chrome/Edge hoặc Safari 17+'); this.revoke(it); resetItem(it); this.enqueue(it); }

  run({ onlyPending = false } = {}) {
    if (!hasWebCodecs()) return this.items.length ? toast('Cần Chrome/Edge hoặc Safari 17+') : undefined;
    if (!onlyPending && !this.hasPending()) for (const it of this.items) if (it.status !== 'working') { this.revoke(it); resetItem(it); this.touch(it); }
    this.enqueue(...this.items.filter((x) => x.status === 'pending'));
  }

  cancel(it) {
    if (it.status === 'pending') { this.queue = this.queue.filter((x) => x !== it); it.status = 'cancelled'; this.touch(it); this.render(); return; }
    if (it.status !== 'working' || this.active !== it || it.cancelling) return;
    it.cancelling = true; this.updateProgressDom(it);
    this.worker?.postMessage({ type: 'cancel', id: it.id });
    clearTimeout(this.cancelTimer);
    this.cancelTimer = setTimeout(() => { if (this.active !== it) return; this.worker?.terminate(); this.worker = null; this.finishActive({ type: 'cancelled' }); }, 3000);
  }

  armWatchdog(it) {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => { if (this.active !== it) return; this.worker?.terminate(); this.worker = null; this.finishActive({ type: 'error', error: 'Quá 30 giây không phản hồi, đã dừng Worker' }); }, WATCHDOG_MS);
  }

  ensureWorker() {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./video.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => this.onMsg(e.data);
    w.onerror = (e) => { this.worker?.terminate(); this.worker = null; this.finishActive({ type: 'error', error: e.message || 'Lỗi Web Worker video' }); };
    return (this.worker = w);
  }

  finishActive(msg) { clearTimeout(this.cancelTimer); clearTimeout(this.watchdog); this.cancelTimer = this.watchdog = null; const resolve = this.activeResolve; this.active = null; this.activeResolve = null; resolve?.(msg); }

  onMsg(d) {
    const it = this.active; if (!it || (d.id && d.id !== it.id)) return;
    this.armWatchdog(it); if (d.type === 'alive') return;
    if (d.type === 'meta') { it.meta = d.meta; it.total = d.meta.frameCount || 0; this.touch(it); this.render(); return; }
    if (d.type === 'progress') { it.done = d.done; it.total = d.total; it.etaSec = d.etaSec; this.updateProgressDom(it); return; }
    this.finishActive(d);
  }

  async drain() {
    if (this.busy) return; this.busy = true;
    try { while (this.queue.length) { const it = this.queue.shift(); if (this.items.includes(it) && it.status === 'pending') await this.processOne(it); } }
    finally { this.busy = false; this.ws.syncToolbar?.(); }
  }

  async processOne(it) {
    const smooth = this.getOptions().smooth ?? true, t0 = performance.now();
    resetItem(it, 'working'); this.touch(it); this.render();
    const res = await new Promise((resolve) => { this.active = it; this.activeResolve = resolve; this.armWatchdog(it); this.ensureWorker().postMessage({ id: it.id, file: it.file, smooth }); });
    if (!this.items.includes(it)) return this.revoke(it);
    if (res.type === 'done') {
      this.revoke(it);
      const url = URL.createObjectURL(res.blob), pairs = (res.pairs || []).map((p) => ({ time: p.time, beforeUrl: URL.createObjectURL(p.before), afterUrl: URL.createObjectURL(p.after) }));
      Object.assign(it, { status: 'done', out: res.blob, url, pairs, info: res.info, meta: res.meta, warnings: res.warnings || [], done: res.meta.frameCount, total: res.meta.frameCount });
      const ms = performance.now() - t0; updateStats([it], ms);
      toast(`Đã xoá logo video ${it.file.name} trong ${(ms / 1000).toFixed(1)}s`);
    } else if (res.type === 'cancelled') { Object.assign(it, { status: 'cancelled', cancelling: false }); toast(`Đã huỷ xử lý ${it.file.name}`); }
    else if (res.type === 'not-found') Object.assign(it, { status: 'skipped', meta: res.meta || it.meta, error: `Không thấy logo Gemini (NCC ${(res.score || 0).toFixed(2)})` });
    else Object.assign(it, { status: 'error', error: res.error || 'Không xử lý được video' });
    this.touch(it); this.render();
  }

  progText(it) { return it.cancelling ? 'Đang huỷ và giải phóng bộ nhớ…' : !it.done ? 'Đang đọc & nhận diện logo (12 khung)…' : `khung ${it.done}/${it.total}${it.etaSec != null ? ` – còn ~${it.etaSec} s` : ''}`; }

  updateProgressDom(it) {
    const card = this.cards.get(it.id); if (!card) return;
    const txt = $('.video-prog-text', card), fill = $('.video-prog-fill', card), btn = $('[data-vact="cancel"]', card);
    if (txt) txt.textContent = this.progText(it);
    if (fill) fill.style.width = `${it.total ? Math.min(100, Math.round((it.done / it.total) * 100)) : 5}%`;
    if (btn) btn.disabled = Boolean(it.cancelling);
  }

  render() {
    const alive = new Set(this.items.map((x) => x.id));
    for (const [id, el] of this.cards) if (!alive.has(id)) { el.remove(); this.cards.delete(id); }
    for (const it of this.items) {
      const old = this.cards.get(it.id);
      if (old && +old.dataset.rev === it.rev) continue;
      const fresh = this.renderCard(it); fresh.dataset.rev = String(it.rev);
      if (old) old.replaceWith(fresh); else this.list.appendChild(fresh);
      this.cards.set(it.id, fresh);
    }
    this.ws.syncToolbar?.();
  }

  renderCard(it) {
    const card = Object.assign(document.createElement('article'), { className: `video-card ${it.status}` }), outName = outNameOf(it.file), m = it.meta, queued = this.queue.includes(it);
    card.dataset.vid = it.id;
    card.innerHTML = '<div class="video-head"><div class="video-meta"><div class="name"></div><div class="sub-line"></div></div><div class="status"></div><div class="row-actions"></div></div>';
    $('.name', card).textContent = (it.dir ? `${it.dir}/` : '') + it.file.name;
    $('.status', card).textContent = queued ? 'Chờ tới lượt…' : (BADGE[it.status] || '');
    $('.sub-line', card).textContent = [m ? `${m.width}×${m.height}` : '', m?.duration ? fmtSec(m.duration) : '', m?.fps ? `${Math.round(m.fps)} fps` : '', it.out ? `${fmtSize(it.file.size)} → ${fmtSize(it.out.size)}` : fmtSize(it.file.size), it.info ? `${it.info.profile} ${it.info.size}px · NCC ${it.info.score.toFixed(2)}` : '', it.error || ''].filter(Boolean).join(' · ');

    const actions = $('.row-actions', card);
    if (it.status === 'working' || queued) {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn small ghost', textContent: 'Huỷ', disabled: Boolean(it.cancelling) });
      b.dataset.vact = 'cancel'; actions.appendChild(b);
    } else {
      if (it.status === 'pending' && hasWebCodecs()) actions.insertAdjacentHTML('beforeend', '<button type="button" class="btn small primary" data-vact="start">Bắt đầu</button>');
      if (it.out && it.url) actions.appendChild(Object.assign(document.createElement('a'), { className: 'btn small primary', href: it.url, download: outName, textContent: `Tải ${outName}` }));
      if (it.status !== 'pending' && hasWebCodecs()) actions.insertAdjacentHTML('beforeend', '<button type="button" class="btn small ghost" data-vact="rerun">Chạy lại</button>');
      actions.insertAdjacentHTML('beforeend', '<button type="button" class="btn small ghost icon" data-vact="remove" title="Xoá">✕</button>');
    }
    if (it.warnings?.length) card.appendChild(Object.assign(document.createElement('div'), { className: 'video-warn', textContent: it.warnings.map((w) => `⚠ ${w}`).join(' · ') }));
    if (it.status === 'working') {
      const pct = it.total ? Math.min(100, Math.round((it.done / it.total) * 100)) : 5;
      card.insertAdjacentHTML('beforeend', `<div class="video-prog"><div class="video-prog-text"></div><div class="progress-bar"><div class="video-prog-fill" style="width:${pct}%"></div></div></div>`);
      $('.video-prog-text', card).textContent = this.progText(it);
    } else if (it.status === 'done' && it.url) {
      const body = Object.assign(document.createElement('div'), { className: 'video-body' });
      body.appendChild(Object.assign(document.createElement('video'), { className: 'video-preview', controls: true, playsInline: true, preload: 'metadata', src: it.url }));
      if (it.pairs.length) {
        const sheet = Object.assign(document.createElement('div'), { className: 'contact-sheet' });
        sheet.innerHTML = `<div class="contact-title">Contact sheet kiểm tra góc logo (zoom 3× · ${it.pairs.length} mốc)</div><div class="contact-grid"></div>`;
        it.pairs.forEach((p, idx) => $('.contact-grid', sheet).insertAdjacentHTML('beforeend', `<div class="contact-cell"><div class="contact-ts">#${idx + 1} · ${p.time.toFixed(1)}s</div><div class="contact-pair"><figure><img src="${p.beforeUrl}" alt="Trước" loading="lazy"><figcaption>Trước</figcaption></figure><figure><img src="${p.afterUrl}" alt="Sau" loading="lazy"><figcaption>Sau</figcaption></figure></div></div>`));
        body.appendChild(sheet);
      }
      card.appendChild(body);
    }
    return card;
  }
}

export function initVideoUnmark(ws, getOptions) { return new VideoUnmarkController(ws, getOptions); }
