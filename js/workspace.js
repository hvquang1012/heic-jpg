// Không gian làm việc của mỗi tab: danh sách ảnh, hàng đợi xử lý, tải kết quả.
import { decode, render, encode, needsDecoder } from './pipeline.js';
import { buildName, uniquePath, baseName } from './rename.js';
import { convertOptions, compressOptions, compressType } from './options.js';
import { hasCustomLogo, watermarkReady, schedulePreview } from './watermark.js';
import { openCompare } from './compare.js';
import { exportZip, exportPdf } from './export.js';
import { $, fmtSize, fmtDelta, fmtDuration, fileName, toast, store } from './util.js';

export const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export const ACCEPT = /\.(heic|heif|dng|jpe?g|png|webp)$/i;
const CONCURRENCY = 3;

export const isAutoRun = () => store.get('heictool:autorun') === '1';

// Tạo ảnh thumbnail nền nhẹ tuần tự cho HEIC/DNG (ảnh JPG/PNG/WEBP dùng ObjectURL tức thì)
let thumbChain = Promise.resolve();
export function queueThumb(it, isStillAlive, onReady) {
  if (!needsDecoder(it.file)) {
    it.thumbUrl = URL.createObjectURL(it.file);
    return;
  }
  thumbChain = thumbChain.then(async () => {
    if (!isStillAlive() || it.url || it.thumbUrl) return;
    try {
      const bmp = await decode(it.file, { thumb: true });
      const scale = Math.min(1, 160 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * scale));
      c.height = Math.max(1, Math.round(bmp.height * scale));
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close?.();
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.8));
      c.width = c.height = 0;
      if (blob && isStillAlive() && !it.url && !it.thumbUrl) {
        it.thumbUrl = URL.createObjectURL(blob);
        onReady();
      }
    } catch { /* bỏ qua nếu không tạo được ảnh thu nhỏ */ }
  });
}

// ---------- Thống kê phiên làm việc (hiển thị ở đầu trang) ----------
const stats = { count: 0, saved: 0, ms: 0 };
export function updateStats(doneItems, ms) {
  stats.count += doneItems.length;
  stats.saved += doneItems.reduce((s, i) => s + Math.max(0, i.file.size - i.out.size), 0);
  stats.ms += ms;
  $('#stat-count').textContent = stats.count;
  $('#stat-saved').textContent = stats.saved ? fmtSize(stats.saved) : '0 KB';
  $('#stat-time').textContent = fmtDuration(stats.ms);
}

// Đọc cả thư mục khi kéo thả (giữ đường dẫn tương đối)
export async function filesFromDrop(dt) {
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files].map((file) => ({ file, dir: '' }));
  const out = [];
  async function walk(entry, dir) {
    if (entry.isFile) {
      out.push({ file: await new Promise((res, rej) => entry.file(res, rej)), dir });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const sub = dir ? `${dir}/${entry.name}` : entry.name;
      let batch;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const e of batch) await walk(e, sub);
      } while (batch.length);
    }
  }
  for (const e of entries) await walk(e, '');
  return out;
}

export class Workspace {
  constructor(root, mode) {
    this.root = root;
    this.mode = mode;
    this.items = [];
    this.nextId = 0;
    this.busy = false;
    this.dirty = false;
    this.batchTotal = 0;
    this.batchDone = 0;
    this.pendingAutoRun = false;
    root.appendChild($('#workspace-tpl').content.cloneNode(true));
    this.list = $('.file-list', root);
    this.toolbar = $('.toolbar', root);
    this.dropzone = $('.dropzone', root);
    this.progBar = $('.batch-progress', root);
    this.progFill = $('.batch-progress-fill', root);
    $('.dz-accept', root).textContent =
      mode === 'convert' ? 'Hỗ trợ HEIC, HEIF, DNG, JPG, PNG, WEBP' : 'Hỗ trợ JPG, PNG, WEBP (HEIC, DNG sẽ nén thành JPG)';
    if (mode !== 'convert') $('.pdf', root).classList.add('hidden');
    this.bind();
  }

  options() {
    return this.mode === 'convert' ? convertOptions() : compressOptions();
  }

  doneItems() {
    return this.items.filter((i) => i.out);
  }

  markDirty() {
    if (this.doneItems().length > 0 && !this.dirty) {
      this.dirty = true;
      this.render();
    }
  }

  bind() {
    const r = this.root;
    const dz = this.dropzone;
    const fileInput = $('.file-input', r);
    const dirInput = $('.dir-input', r);
    $('.pick-files', r).onclick = (e) => { e.stopPropagation(); fileInput.click(); };
    $('.pick-dir', r).onclick = (e) => { e.stopPropagation(); dirInput.click(); };
    dz.onclick = (e) => { if (!e.target.closest('button, label, input')) fileInput.click(); };
    dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } };
    fileInput.onchange = () => { this.add([...fileInput.files].map((file) => ({ file, dir: '' }))); fileInput.value = ''; };
    dirInput.onchange = () => {
      this.add([...dirInput.files].map((file) => ({ file, dir: file.webkitRelativePath.split('/').slice(0, -1).join('/') })));
      dirInput.value = '';
    };
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
    dz.addEventListener('drop', async (e) => {
      e.stopPropagation();
      window.dispatchEvent(new CustomEvent('dropoverlay:hide'));
      this.add(await filesFromDrop(e.dataTransfer));
    });

    $('.start', r).onclick = () => this.run();
    $('.zip', r).onclick = () => this.downloadZip();
    $('.pdf', r).onclick = () => exportPdf(this.doneItems(), convertOptions().pdfPage);
    $('.clear', r).onclick = () => this.clear();
    this.list.addEventListener('click', (e) => {
      const actEl = e.target.closest('[data-act]');
      if (!actEl) return;
      const it = this.items.find((i) => i.id === +actEl.closest('.file-row').dataset.id);
      if (!it) return;
      if (actEl.dataset.act === 'remove') this.remove(it);
      if (actEl.dataset.act === 'compare' && it.out) {
        openCompare(it, this.options(), this.mode === 'convert' ? 'Đã chuyển' : 'Đã nén');
      }
    });
  }

  add(entries) {
    const ok = entries.filter(({ file }) => ACCEPT.test(file.name) && !file.name.startsWith('.'));
    const skipped = entries.length - ok.length;
    if (!ok.length) return toast('Không có ảnh hợp lệ (HEIC, DNG, JPG, PNG, WEBP)');
    if (skipped) toast(`Bỏ qua ${skipped} file không phải ảnh`);
    for (const { file, dir } of ok) {
      const it = { id: this.nextId++, file, dir, status: 'pending', taken: null, thumbUrl: null };
      this.items.push(it);
      queueThumb(it, () => this.items.includes(it), () => this.render());
      // Đọc ngày chụp từ EXIF cho {ngaychup}
      exifr.parse(file, ['DateTimeOriginal', 'CreateDate'])
        .then((d) => { it.taken = d?.DateTimeOriginal || d?.CreateDate || null; this.render(); })
        .catch(() => {});
    }
    this.render();
    if (isAutoRun()) this.run({ onlyPending: true });
  }

  revoke(it) {
    if (it.url) { URL.revokeObjectURL(it.url); it.url = null; }
    if (it.thumbUrl) { URL.revokeObjectURL(it.thumbUrl); it.thumbUrl = null; }
  }

  remove(it) {
    if (it.status === 'working') return;
    this.revoke(it);
    this.items = this.items.filter((i) => i !== it);
    if (!this.items.length) this.dirty = false;
    this.render();
  }

  clear() {
    if (this.busy) return toast('Đang xử lý, vui lòng đợi');
    this.items.forEach((i) => this.revoke(i));
    this.items = [];
    this.dirty = false;
    this.render();
  }

  // Tính tên/đường dẫn đầu ra cho tất cả ảnh (giữ thứ tự {stt}, tránh trùng tên)
  assignNames() {
    const o = this.options();
    const used = new Set();
    this.items.forEach((it, index) => {
      let name, ext;
      if (this.mode === 'convert') {
        ext = EXT[o.type];
        name = buildName(o.rename, {
          name: it.file.name, index, taken: it.taken || new Date(it.file.lastModified), width: it.width, height: it.height,
        });
      } else {
        const type = it.outType || compressType(it.file);
        const origExt = it.file.name.match(/\.([^.]+)$/)?.[1] || '';
        ext = compressType(it.file) === type && !needsDecoder(it.file) ? origExt : EXT[type];
        name = baseName(it.file.name);
      }
      it.outPath = uniquePath(`${it.dir ? it.dir + '/' : ''}${name}.${ext}`, used);
    });
  }

  render() {
    if (this.mode === 'convert') schedulePreview();
    this.assignNames();
    const done = this.doneItems();
    const pending = this.items.filter((i) => i.status === 'pending').length;
    const allDone = this.items.length > 0 && pending === 0 && done.length > 0 && !this.dirty;
    this.dropzone.classList.toggle('compact', this.items.length > 0);
    this.toolbar.classList.toggle('hidden', !this.items.length);
    const zipBtn = $('.zip', this.root);
    zipBtn.disabled = !done.length || this.busy;
    zipBtn.classList.toggle('ready', !this.busy && allDone);
    $('.pdf', this.root).disabled = !done.length || this.busy;
    const startBtn = $('.start', this.root);
    startBtn.disabled = this.busy;
    if (this.busy) startBtn.textContent = `Đang xử lý (${this.batchDone}/${this.batchTotal})…`;
    else if (pending > 0 && done.length > 0 && !this.dirty) startBtn.textContent = `Xử lý tiếp (${pending})`;
    else if (done.length > 0 && this.dirty) startBtn.textContent = `Áp dụng lại (${this.items.length})`;
    else if (done.length === this.items.length && done.length > 0) startBtn.textContent = 'Chạy lại';
    else startBtn.textContent = `Bắt đầu (${this.items.length})`;

    this.progBar.classList.toggle('hidden', !this.busy);
    this.progFill.style.width = `${this.batchTotal ? Math.round((this.batchDone / this.batchTotal) * 100) : 0}%`;

    this.renderSummary(done);
    this.list.replaceChildren(...this.items.map((it) => this.renderRow(it)));
    window.dispatchEvent(new CustomEvent('workspace:change'));
  }

  renderSummary(done) {
    if (this.busy) {
      $('.summary', this.root).innerHTML = `Đang xử lý <b>${this.batchDone}/${this.batchTotal}</b> ảnh (tổng ${this.items.length})`;
      return;
    }
    const before = done.reduce((s, i) => s + i.file.size, 0);
    const after = done.reduce((s, i) => s + i.out.size, 0);
    $('.summary', this.root).innerHTML =
      `<b>${this.items.length}</b> ảnh` +
      (done.length ? ` · xong ${done.length} · ${fmtSize(before)} → <b>${fmtSize(after)}</b> <span class="${after < before ? 'good' : ''}">(${fmtDelta(before, after)})</span>` : '');
  }

  renderRow(it) {
    const row = document.createElement('div');
    row.className = `file-row ${it.status}`;
    row.dataset.id = it.id;
    const status = {
      pending: 'Chờ',
      working: 'Đang xử lý…',
      done: it.out ? `<span class="${it.out.size < it.file.size ? 'good' : ''}">${fmtDelta(it.file.size, it.out.size)}</span>` : '',
      error: 'Lỗi',
    }[it.status];
    const thumbSrc = it.url || it.thumbUrl;
    const thumbAttr = it.out ? ' data-act="compare" title="Bấm để so sánh trước / sau"' : '';
    row.innerHTML = `
      <div class="thumb${it.out ? ' clickable' : ''}"${thumbAttr}>${thumbSrc ? `<img src="${thumbSrc}" alt="" loading="lazy">` : `<span>${(it.file.name.split('.').pop() || '').toUpperCase()}</span>`}</div>
      <div class="meta">
        <div class="name"></div>
        <div class="sub-line"></div>
      </div>
      <div class="status">${status}</div>
      <div class="row-actions"></div>`;
    $('.name', row).textContent = (it.dir ? it.dir + '/' : '') + it.file.name;
    const outName = fileName(it.outPath);
    $('.sub-line', row).textContent = [
      `→ ${outName}`,
      it.out ? `${fmtSize(it.file.size)} → ${fmtSize(it.out.size)}` : fmtSize(it.file.size),
      it.width ? `${it.width}×${it.height}` : '',
      it.note || '',
      it.error || '',
    ].filter(Boolean).join(' · ');
    const actions = $('.row-actions', row);
    if (it.out) {
      actions.insertAdjacentHTML('beforeend', '<button class="btn small ghost" data-act="compare">So sánh</button>');
      const a = document.createElement('a');
      a.className = 'btn small';
      a.href = it.url;
      a.download = outName;
      a.textContent = 'Tải';
      actions.appendChild(a);
    }
    if (it.status !== 'working') actions.insertAdjacentHTML('beforeend', '<button class="btn small ghost icon" data-act="remove" title="Xoá">✕</button>');
    return row;
  }

  async process(it, o) {
    it.status = 'working';
    it.error = it.note = '';
    this.render();
    try {
      const bmp = await decode(it.file);
      const canvas = render(bmp, o);
      const notes = bmp.note ? [bmp.note] : [];
      bmp.close?.();
      const type = this.mode === 'convert' ? o.type : compressType(it.file);
      const res = await encode(canvas, type, { level: o.level, quality: o.quality });
      let blob = res.blob;
      if (res.quality && o.level !== 'none' && o.level !== 'custom') notes.push(`chất lượng ${res.quality}`);
      if (res.colors) notes.push(`${res.colors} màu`);
      if (res.note === 'lossless') notes.push('nén không mất dữ liệu');
      // Nén không có lợi → giữ file gốc (chỉ khi không đổi kích thước/định dạng)
      if (this.mode === 'compress' && !o.resize && !needsDecoder(it.file) && blob.size >= it.file.size) {
        blob = it.file;
        notes.splice(0, notes.length, 'đã tối ưu sẵn – giữ nguyên');
      }
      if (it.url) URL.revokeObjectURL(it.url);
      Object.assign(it, { out: blob, outType: type, url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height, note: notes.join(', '), status: 'done' });
    } catch (err) {
      console.error(err);
      it.status = 'error';
      it.error = String(err?.message || err);
    }
    this.render();
  }

  async run({ onlyPending = false } = {}) {
    if (this.busy) {
      if (onlyPending) this.pendingAutoRun = true;
      return;
    }
    const pendingItems = this.items.filter((i) => i.status === 'pending');
    const queue = (onlyPending || (pendingItems.length > 0 && !this.dirty))
      ? pendingItems
      : this.items.filter((i) => i.status !== 'working');
    if (!queue.length) return onlyPending ? undefined : toast('Chưa có ảnh nào');
    await watermarkReady();
    if (this.mode === 'convert' && $('#c-wm-on').checked && $('#c-wm-kind').value === 'custom' && !hasCustomLogo()) {
      return toast('Chưa tải logo lên – bấm “Tải logo lên” trong mục Watermark');
    }
    const o = this.options();
    if (o.resize && !(o.resize.value > 0)) return toast('Giá trị kích thước không hợp lệ');
    const prevDone = new Set(queue.filter((i) => i.status === 'done'));
    this.dirty = false;
    this.busy = true;
    this.batchTotal = queue.length;
    this.batchDone = 0;
    this.render();
    const t0 = performance.now();
    let next = 0;
    const worker = async () => {
      while (next < queue.length) {
        const it = queue[next++];
        if (!this.items.includes(it)) { this.batchDone++; continue; }
        await this.process(it, o);
        this.batchDone++;
        this.render();
      }
    };
    try {
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    } finally {
      this.busy = false;
      this.render();
    }
    const ms = performance.now() - t0;
    const active = queue.filter((i) => this.items.includes(i));
    const done = active.filter((i) => i.status === 'done');
    const newDone = done.filter((i) => !prevDone.has(i));
    if (newDone.length) updateStats(newDone, ms);
    const errors = active.length - done.length;
    toast(`Xong ${done.length}/${active.length} ảnh trong ${(ms / 1000).toFixed(1)}s${errors ? ` – ${errors} lỗi` : ''}`);
    if (this.pendingAutoRun && this.items.some((i) => i.status === 'pending')) {
      this.pendingAutoRun = false;
      this.run({ onlyPending: true });
    }
  }

  downloadZip() {
    this.assignNames();
    return exportZip(this.doneItems(), this.mode === 'convert' ? 'anh-chuyen-doi' : 'anh-nen');
  }
}
