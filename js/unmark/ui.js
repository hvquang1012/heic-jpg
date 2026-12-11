// Tab Xoá logo: danh sách ảnh, nhận file/thư mục, xem trước tên đầu ra -clean.
import { EXT, ACCEPT, filesFromDrop } from '../workspace.js';
import { baseName, uniquePath } from '../rename.js';
import { $, fmtSize, fileName, toast } from '../util.js';

function unmarkOptions() {
  return {
    profile: $('#u-profile').value,
    smooth: $('#u-smooth').checked,
    force: $('#u-force').checked,
    type: $('input[name=u-format]:checked').value,
    quality: +$('#u-quality').value,
  };
}

class UnmarkWorkspace {
  constructor(root) {
    this.root = root;
    this.items = [];
    this.nextId = 0;
    this.busy = false;
    root.appendChild($('#workspace-tpl').content.cloneNode(true));
    this.list = $('.file-list', root);
    this.toolbar = $('.toolbar', root);
    $('.pdf', root).classList.add('hidden');
    $('.zip', root).textContent = 'Tải tất cả (ZIP)';
    $('.dz-accept', root).textContent = 'Hỗ trợ PNG, JPG, WEBP, HEIC, HEIF, DNG – tự nhận diện logo spark ✦ Gemini';
    this.bind();
  }

  doneItems() {
    return this.items.filter((i) => i.out);
  }

  bind() {
    const r = this.root;
    const dz = $('.dropzone', r);
    const fileInput = $('.file-input', r);
    const dirInput = $('.dir-input', r);
    $('.pick-files', r).onclick = (e) => { e.stopPropagation(); fileInput.click(); };
    $('.pick-dir', r).onclick = (e) => { e.stopPropagation(); dirInput.click(); };
    dz.onclick = () => fileInput.click();
    dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } };
    fileInput.onchange = () => { this.add([...fileInput.files].map((file) => ({ file, dir: '' }))); fileInput.value = ''; };
    dirInput.onchange = () => {
      this.add([...dirInput.files].map((file) => ({ file, dir: file.webkitRelativePath.split('/').slice(0, -1).join('/') })));
      dirInput.value = '';
    };
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
    dz.addEventListener('drop', async (e) => this.add(await filesFromDrop(e.dataTransfer)));

    $('.clear', r).onclick = () => this.clear();
    this.list.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const it = this.items.find((i) => i.id === +btn.closest('.file-row').dataset.id);
      if (it && btn.dataset.act === 'remove') this.remove(it);
    });
  }

  add(entries) {
    const ok = entries.filter(({ file }) => ACCEPT.test(file.name) && !file.name.startsWith('.'));
    const skipped = entries.length - ok.length;
    if (!ok.length) return toast('Không có ảnh hợp lệ (PNG, JPG, WEBP, HEIC, DNG)');
    if (skipped) toast(`Bỏ qua ${skipped} file không phải ảnh`);
    for (const { file, dir } of ok) {
      this.items.push({ id: this.nextId++, file, dir, status: 'pending' });
    }
    this.render();
  }

  revoke(it) {
    if (it.url) URL.revokeObjectURL(it.url);
    if (it.thumbUrl) URL.revokeObjectURL(it.thumbUrl);
  }

  remove(it) {
    if (it.status === 'working') return;
    this.revoke(it);
    this.items = this.items.filter((i) => i !== it);
    this.render();
  }

  clear() {
    if (this.busy) return toast('Đang xử lý, vui lòng đợi');
    this.items.forEach((i) => this.revoke(i));
    this.items = [];
    this.render();
  }

  assignNames() {
    const ext = EXT[unmarkOptions().type];
    const used = new Set();
    for (const it of this.items) {
      const stem = baseName(it.file.name).replace(/-clean$/i, '') + '-clean';
      it.outPath = uniquePath(`${it.dir ? it.dir + '/' : ''}${stem}.${ext}`, used);
    }
  }

  render() {
    this.assignNames();
    const done = this.doneItems();
    this.toolbar.classList.toggle('hidden', !this.items.length);
    $('.zip', this.root).disabled = !done.length || this.busy;
    $('.start', this.root).disabled = this.busy;
    $('.start', this.root).textContent = this.busy ? 'Đang xử lý…' : 'Bắt đầu';
    $('.summary', this.root).innerHTML = `<b>${this.items.length}</b> ảnh`;
    this.list.replaceChildren(...this.items.map((it) => this.renderRow(it)));
  }

  renderRow(it) {
    const row = document.createElement('div');
    row.className = `file-row ${it.status}`;
    row.dataset.id = it.id;
    const thumb = it.url || it.thumbUrl;
    row.innerHTML = `
      <div class="thumb">${thumb ? `<img src="${thumb}" alt="" loading="lazy">` : `<span>${(it.file.name.split('.').pop() || '').toUpperCase()}</span>`}</div>
      <div class="meta">
        <div class="name"></div>
        <div class="sub-line"></div>
      </div>
      <div class="status">${{ pending: 'Chờ', working: 'Đang xử lý…', done: 'Đã xoá', skipped: 'Không thấy logo Gemini', error: 'Lỗi' }[it.status] || ''}</div>
      <div class="row-actions"></div>`;
    $('.name', row).textContent = (it.dir ? it.dir + '/' : '') + it.file.name;
    const outName = fileName(it.outPath);
    $('.sub-line', row).textContent = [`→ ${outName}`, fmtSize(it.file.size), it.error || ''].filter(Boolean).join(' · ');
    const actions = $('.row-actions', row);
    if (it.status !== 'working') actions.insertAdjacentHTML('beforeend', '<button class="btn small ghost icon" data-act="remove" title="Xoá">✕</button>');
    return row;
  }
}

export function initUnmark() {
  return new UnmarkWorkspace($('#unmark-workspace'));
}
