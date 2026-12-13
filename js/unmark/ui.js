// Tab Xoá logo: danh sách ảnh, hàng đợi Worker xoá logo Gemini, ép xoá từng ảnh, điều phối video & tải về.
import { EXT, ACCEPT, updateStats, filesFromDrop, isAutoRun, queueThumb } from '../workspace.js';
import { baseName, uniquePath } from '../rename.js';
import { openCompare } from '../compare.js';
import { exportZip } from '../export.js';
import { ASSETS, resizeAlpha } from './gemini.js';
import { buildEdgeMaskBox } from './refine.js';
import { bindManualUnmark } from './editor.js';
import { processUnmarkImage } from './image-job.js';
import { initVideoUnmark, isVideoFile } from './video.js';
import { $, fmtSize, fileName, toast } from '../util.js';

const CONCURRENCY = 3;
const unmarkOptions = () => ({
  profile: $('#u-profile').value, smooth: $('#u-smooth').checked, aiFix: $('#u-ai-fix').checked,
  force: $('#u-force').checked, type: $('input[name=u-format]:checked').value, quality: +$('#u-quality').value,
});

class UnmarkWorkspace {
  constructor(root) {
    this.root = root; this.items = []; this.nextId = 0; this.busy = false; this.aiBroken = false;
    this.dirty = false; this.batchTotal = 0; this.batchDone = 0; this.pendingAutoRun = false;
    root.appendChild($('#workspace-tpl').content.cloneNode(true));
    this.list = $('.file-list', root); this.toolbar = $('.toolbar', root);
    this.dropzone = $('.dropzone', root);
    this.progBar = $('.batch-progress', root); this.progFill = $('.batch-progress-fill', root);
    $('.pdf', root).classList.add('hidden'); $('.zip', root).textContent = 'Tải tất cả (ZIP)';
    this.manual = bindManualUnmark(this, unmarkOptions);
    this.video = initVideoUnmark(this, unmarkOptions);
    this.bind();
  }

  doneItems() { return this.items.filter((i) => i.out); }
  hasPending() { return this.items.some((i) => i.status === 'pending') || this.video.hasPending(); }

  markDirty() {
    if (this.items.some((i) => i.status === 'done' || i.status === 'skipped') && !this.dirty) { this.dirty = true; this.render(); }
  }

  bind() {
    const r = this.root, dz = this.dropzone, fi = $('.file-input', r), di = $('.dir-input', r);
    $('.pick-files', r).onclick = (e) => { e.stopPropagation(); fi.click(); };
    $('.pick-dir', r).onclick = (e) => { e.stopPropagation(); di.click(); };
    dz.onclick = (e) => { if (!e.target.closest('button, label, input')) fi.click(); };
    dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } };
    fi.onchange = () => { this.add([...fi.files].map((file) => ({ file, dir: '' }))); fi.value = ''; };
    di.onchange = () => { this.add([...di.files].map((file) => ({ file, dir: file.webkitRelativePath.split('/').slice(0, -1).join('/') }))); di.value = ''; };
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
    dz.addEventListener('drop', async (e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('dropoverlay:hide')); this.add(await filesFromDrop(e.dataTransfer)); });
    $('.start', r).onclick = () => this.run(); $('.clear', r).onclick = () => this.clear();
    $('.zip', r).onclick = () => { this.assignNames(); exportZip(this.doneItems(), 'anh-xoa-logo'); };
    this.list.addEventListener('click', async (e) => {
      const actEl = e.target.closest('[data-act]'), it = actEl && this.items.find((i) => i.id === +actEl.closest('.file-row').dataset.id);
      if (!it) return;
      if (actEl.dataset.act === 'remove') this.remove(it);
      else if (actEl.dataset.act === 'force') this.forceOne(it);
      else if (actEl.dataset.act === 'manual') this.manual.open(it);
      else if (actEl.dataset.act === 'fix-halo' && it.logo) this.manual.open(it, { starPatch: await buildEdgeMaskBox(it.logo, ASSETS, resizeAlpha) });
      else if (actEl.dataset.act === 'compare' && it.out) openCompare(it, { logo: it.logo }, 'Đã xoá logo');
    });
  }

  add(entries) {
    const vids = entries.filter(({ file }) => isVideoFile(file) && !file.name.startsWith('.'));
    const ok = entries.filter(({ file }) => ACCEPT.test(file.name) && !file.name.startsWith('.'));
    if (vids.length) this.video.add(vids);
    const skipped = entries.length - ok.length - vids.length;
    if (!ok.length) {
      if (!vids.length) toast('Không có ảnh/video hợp lệ (PNG, JPG, WEBP, HEIC, DNG, MP4, MOV, WEBM)');
      else if (skipped > 0) toast(`Bỏ qua ${skipped} file không hỗ trợ`);
      return;
    }
    if (skipped > 0) toast(`Bỏ qua ${skipped} file không hỗ trợ`);
    for (const { file, dir } of ok) {
      const it = { id: this.nextId++, file, dir, status: 'pending', thumbUrl: null };
      this.items.push(it); queueThumb(it, () => this.items.includes(it), () => this.render());
    }
    this.render();
    if (isAutoRun()) this.run({ onlyPending: true });
  }

  revoke(it) { if (it.url) { URL.revokeObjectURL(it.url); it.url = null; } if (it.thumbUrl) { URL.revokeObjectURL(it.thumbUrl); it.thumbUrl = null; } }
  remove(it) { if (it.status === 'working') return; this.revoke(it); this.items = this.items.filter((i) => i !== it); if (!this.items.length) this.dirty = false; this.render(); }
  clear() { if (this.busy || this.video.busy) return toast('Đang xử lý, vui lòng đợi'); this.video.clear(); this.items.forEach((i) => this.revoke(i)); this.items = []; this.dirty = false; this.render(); }

  assignNames() {
    const defType = unmarkOptions().type, used = new Set();
    for (const it of this.items) {
      const stem = baseName(it.file.name).replace(/-clean$/i, '') + '-clean';
      it.outPath = uniquePath(`${it.dir ? it.dir + '/' : ''}${stem}.${EXT[it.outType || defType]}`, used);
    }
  }

  syncToolbar() {
    const done = this.doneItems(), skipped = this.items.filter((i) => i.status === 'skipped').length;
    const imgPending = this.items.filter((i) => i.status === 'pending').length;
    const vidCount = this.video.count, vidPending = this.video.items.filter((i) => i.status === 'pending').length;
    const totalFiles = this.items.length + vidCount, pending = imgPending + vidPending;
    const allFinished = this.items.length > 0 && imgPending === 0 && done.length > 0 && !this.dirty;
    this.dropzone.classList.toggle('compact', totalFiles > 0);
    this.toolbar.classList.toggle('hidden', totalFiles === 0);
    const zipBtn = $('.zip', this.root);
    zipBtn.disabled = !done.length || this.busy; zipBtn.classList.toggle('ready', !this.busy && allFinished);
    const startBtn = $('.start', this.root), busyAny = this.busy || this.video.busy;
    startBtn.disabled = busyAny;
    if (this.busy) startBtn.textContent = `Đang xử lý (${this.batchDone}/${this.batchTotal})…`;
    else if (this.video.busy) startBtn.textContent = 'Đang xử lý video…';
    else if (pending > 0 && (done.length > 0 || skipped > 0 || vidCount > vidPending) && !this.dirty) startBtn.textContent = `Xử lý tiếp (${pending})`;
    else if ((done.length > 0 || skipped > 0) && this.dirty) startBtn.textContent = `Áp dụng lại (${totalFiles})`;
    else if (pending === 0 && totalFiles > 0) startBtn.textContent = 'Chạy lại';
    else startBtn.textContent = `Bắt đầu (${totalFiles})`;

    this.progBar.classList.toggle('hidden', !this.busy);
    this.progFill.style.width = `${this.batchTotal ? Math.round((this.batchDone / this.batchTotal) * 100) : 0}%`;
    const parts = [];
    if (this.items.length) parts.push(`<b>${this.items.length}</b> ảnh${done.length ? ` · đã xoá <b class="good">${done.length}</b>` : ''}${skipped ? ` · bỏ qua ${skipped}` : ''}`);
    if (vidCount) parts.push(`<b>${vidCount}</b> video`);
    $('.summary', this.root).innerHTML = this.busy ? `Đang xử lý <b>${this.batchDone}/${this.batchTotal}</b> ảnh (tổng ${this.items.length})` : parts.join(' · ');
    window.dispatchEvent(new CustomEvent('workspace:change'));
  }

  render() {
    this.assignNames();
    this.syncToolbar();
    this.list.replaceChildren(...this.items.map((it) => this.renderRow(it)));
    this.manual?.sync();
  }

  renderRow(it) {
    const row = Object.assign(document.createElement('div'), { className: `file-row ${it.status}` });
    row.dataset.id = it.id;
    const thumb = it.url || it.thumbUrl, outName = fileName(it.outPath);
    const badge = { pending: 'Chờ', working: 'Đang xử lý…', done: it.badge || 'Đã xoá', skipped: 'Không thấy logo Gemini', error: 'Lỗi' }[it.status] || '';
    const thumbAttr = it.out ? ' data-act="compare" title="Bấm để so sánh trước / sau"' : '';
    row.innerHTML = `<div class="thumb${it.out ? ' clickable' : ''}"${thumbAttr}>${thumb ? `<img src="${thumb}" alt="" loading="lazy">` : `<span>${(it.file.name.split('.').pop() || '').toUpperCase()}</span>`}</div>
      <div class="meta"><div class="name"></div><div class="sub-line"></div></div><div class="status"></div><div class="row-actions"></div>`;
    $('.name', row).textContent = (it.dir ? it.dir + '/' : '') + it.file.name;
    $('.status', row).textContent = badge;
    $('.sub-line', row).textContent = [
      it.status === 'skipped' ? 'Giữ nguyên file gốc' : `→ ${outName}`,
      it.out ? `${fmtSize(it.file.size)} → ${fmtSize(it.out.size)}` : fmtSize(it.file.size),
      it.width ? `${it.width}×${it.height}` : '', it.note || it.error || '',
    ].filter(Boolean).join(' · ');
    const actions = $('.row-actions', row);
    if (it.out) {
      actions.insertAdjacentHTML('beforeend', '<button class="btn small ghost" data-act="compare">So sánh</button>');
      actions.appendChild(Object.assign(document.createElement('a'), { className: 'btn small', href: it.url, download: outName, textContent: 'Tải' }));
      if (it.needAiFix && !this.busy) actions.insertAdjacentHTML('beforeend', '<button class="btn small ghost" data-act="fix-halo">Còn viền? Vá bằng AI</button>');
    } else if (it.status === 'skipped' && !this.busy) actions.insertAdjacentHTML('beforeend', '<button class="btn small ghost" data-act="force">Ép xoá</button>');
    if (it.status !== 'working' && !this.busy) actions.insertAdjacentHTML('beforeend', '<button class="btn small ghost" data-act="manual">Tô tay</button>');
    if (it.status !== 'working') actions.insertAdjacentHTML('beforeend', '<button class="btn small ghost icon" data-act="remove" title="Xoá">✕</button>');
    return row;
  }

  async forceOne(it) {
    if (this.busy || it.status === 'working') return;
    if ((it.score ?? 1) < 0.15 && !confirm('Ảnh này gần như chắc chắn không có logo Gemini, ép xoá có thể làm hỏng ảnh. Tiếp tục?')) return;
    const wasDone = it.status === 'done', t0 = performance.now();
    this.busy = true; this.aiBroken = false;
    try { await processUnmarkImage(it, unmarkOptions(), this, true); }
    finally { this.busy = false; this.render(); }
    if (!wasDone && it.status === 'done' && this.items.includes(it)) updateStats([it], performance.now() - t0);
  }

  async run({ onlyPending = false } = {}) {
    if (this.video.count && (!onlyPending || this.video.hasPending())) this.video.run({ onlyPending });
    if (this.busy) { if (onlyPending) this.pendingAutoRun = true; return; }
    const pendingItems = this.items.filter((i) => i.status === 'pending');
    const queue = (onlyPending || (pendingItems.length > 0 && !this.dirty)) ? pendingItems : this.items.filter((i) => i.status !== 'working');
    if (!queue.length) return onlyPending || this.video.count ? undefined : toast('Chưa có ảnh hoặc video nào');
    const prevDone = new Set(queue.filter((i) => i.status === 'done')), ran = [], o = unmarkOptions();
    this.dirty = false; this.busy = true; this.aiBroken = false;
    this.batchTotal = queue.length; this.batchDone = 0; this.render();
    const t0 = performance.now(); let next = 0;
    try {
      await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
        while (next < queue.length) {
          const it = queue[next++];
          if (!this.items.includes(it)) { this.batchDone++; continue; }
          ran.push(it); await processUnmarkImage(it, o, this); this.batchDone++; this.render();
        }
      }));
    } finally { this.busy = false; this.render(); }
    const ms = performance.now() - t0, active = ran.filter((i) => this.items.includes(i));
    const cleaned = active.filter((i) => i.status === 'done'), newDone = cleaned.filter((i) => !prevDone.has(i));
    const skipped = active.filter((i) => i.status === 'skipped').length, errors = active.filter((i) => i.status === 'error').length;
    if (newDone.length) updateStats(newDone, ms);
    toast(`Đã xoá ${cleaned.length}/${active.length} ảnh trong ${(ms / 1000).toFixed(1)}s${skipped ? ` · bỏ qua ${skipped}` : ''}${errors ? ` · ${errors} lỗi` : ''}`);
    if (this.pendingAutoRun && this.items.some((i) => i.status === 'pending')) { this.pendingAutoRun = false; this.run({ onlyPending: true }); }
  }
}

export function initUnmark() { return new UnmarkWorkspace($('#unmark-workspace')); }
