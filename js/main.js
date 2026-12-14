// Điểm vào: khởi tạo giao diện, lưu tuỳ chọn, nối các module.
import { Workspace, filesFromDrop } from './workspace.js';
import { initWatermark, schedulePreview } from './watermark.js';
import { initCompare } from './compare.js';
import { initUnmark } from './unmark/ui.js';
import { initSnow, syncSnowState } from './snow.js';
import { $, $$, store, fireChange, toast } from './util.js';

const PREF = (k) => `heictool:${k}`;
const DEFAULTS_VERSION = 2;

// ---------- Lưu tuỳ chọn giữa các lần mở ----------
function persist() {
  // Đổi mặc định (v2: chất lượng 98, logo trắng giữa ảnh 15%, độ đậm 35%) → bỏ giá trị cũ đã lưu 1 lần
  if (+store.get(PREF('defaults')) < DEFAULTS_VERSION) {
    ['c-quality', 'c-wm-kind', 'c-wm-place', 'c-wm-scale', 'c-wm-op', 'c-wm-x', 'c-wm-y'].forEach((k) => store.remove(PREF(k)));
    store.set(PREF('defaults'), String(DEFAULTS_VERSION));
  }
  for (const el of $$('[data-persist]')) {
    const v = store.get(PREF(el.id));
    if (v !== null) el.type === 'checkbox' ? (el.checked = v === '1') : (el.value = v);
    el.addEventListener('change', () => store.set(PREF(el.id), el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value));
  }
  for (const name of ['c-format', 'z-level', 'u-format']) {
    const v = store.get(PREF(name));
    const el = v && $(`input[name=${name}][value="${v}"]`);
    if (el) el.checked = true;
    $$(`input[name=${name}]`).forEach((r) => r.addEventListener('change', () => store.set(PREF(name), r.value)));
  }
}

// ---------- Nút chuyển sáng / tối ----------
function initThemeToggle() {
  const root = document.documentElement;
  const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches);
  $('#theme-toggle').onclick = () => {
    const next = isDark() ? 'light' : 'dark';
    root.dataset.theme = next;
    store.set(PREF('theme'), next);
    schedulePreview();
    syncSnowState();
  };
}

// ---------- Nút bật / tắt giao diện Giáng sinh ----------
function initXmasToggle() {
  const root = document.documentElement;
  const btn = $('#xmas-toggle');
  const meta = $('#meta-theme-color');
  const isXmas = () => root.dataset.xmas !== '0';
  const syncBtn = () => {
    const on = isXmas();
    btn.setAttribute('aria-pressed', String(on));
    btn.title = on ? 'Tắt giao diện Giáng sinh (về giao diện gốc)' : 'Bật giao diện Giáng sinh 🎄';
    if (meta) meta.content = on ? '#14532d' : '#4f46e5';
  };
  syncBtn();
  btn.onclick = () => {
    const next = isXmas() ? '0' : '1';
    root.dataset.xmas = next;
    store.set(PREF('xmas'), next);
    syncBtn();
    syncSnowState();
    toast(next === '1' ? '🎄 Đã bật không khí Giáng sinh!' : 'Đã chuyển về giao diện MD Studio gốc');
  };
}

const TAB_COPY = {
  convert: {
    title: 'Chuyển đổi ảnh hàng loạt',
    tagline: 'HEIC, DNG → JPG · PNG · WEBP · PDF, đóng logo Minh Đức & đổi tên chuẩn SEO.',
  },
  compress: {
    title: 'Nén ảnh nhẹ vẫn sắc nét',
    tagline: 'Giảm tối đa dung lượng JPG, PNG, WEBP, HEIC, DNG mà mắt thường khó thấy khác biệt.',
  },
  unmark: {
    title: 'Xoá logo & watermark AI',
    tagline: 'Tự nhận diện & gỡ sạch logo Gemini ✦ trên ảnh, video Veo/Flow hoặc tô xoá chữ, chi tiết thừa ngay trên máy.',
  },
};

function updateHeroCopy(tab) {
  const copy = TAB_COPY[tab] || TAB_COPY.convert;
  const titleEl = $('#hero-title');
  const tagEl = $('#hero-tagline');
  const box = $('#hero-text');
  if (!titleEl || !tagEl || titleEl.textContent === copy.title) return;
  titleEl.textContent = copy.title;
  tagEl.textContent = copy.tagline;
  if (box) {
    box.classList.remove('switching');
    void box.offsetWidth;
    box.classList.add('switching');
  }
}

function initTabs() {
  $$('.tab').forEach((b) => (b.onclick = () => {
    $$('.tab').forEach((x) => {
      const on = x === b;
      x.classList.toggle('active', on);
      x.setAttribute('aria-selected', String(on));
    });
    $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${b.dataset.tab}`));
    updateHeroCopy(b.dataset.tab);
  }));
}

function activeTabName() {
  return $('.tab.active')?.dataset.tab || 'convert';
}

function activeTabLabel() {
  const tab = $('.tab.active');
  return tab ? tab.childNodes[0].textContent.trim() : 'Chuyển đổi';
}

// Đồng bộ giao diện theo giá trị các ô tuỳ chọn (nhãn, ẩn/hiện, vô hiệu hoá)
function syncUi() {
  $('#c-quality-val').textContent = $('#c-quality').value;
  $('#z-quality-val').textContent = $('#z-quality').value;
  $('#c-wm-scale-val').textContent = $('#c-wm-scale').value;
  $('#c-wm-op-val').textContent = $('#c-wm-op').value;
  const kind = $('#c-wm-kind').value;
  $('#c-wm-text-row').classList.toggle('hidden', kind !== 'text');
  $('#c-wm-custom-row').classList.toggle('hidden', kind !== 'custom');
  const r = $('#c-resize').value;
  $('#c-resize-custom').classList.toggle('hidden', r !== 'custom' && r !== 'percent');
  $('#c-resize-value').placeholder = r === 'percent' ? '%' : 'px';
  const auto = ['smart', 'light', 'strong'].includes($('#c-compress').value);
  // PNG là nén không mất dữ liệu → thanh chất lượng không có tác dụng
  $('#c-quality').disabled = auto || $('input[name=c-format]:checked').value === 'image/png';
  $('#c-compress-hint').classList.toggle('hidden', !auto);
  $('#c-wm').classList.toggle('disabled', !$('#c-wm-on').checked);
  $('#c-rn').classList.toggle('disabled', !$('#c-rn-on').checked);
  $('#z-quality-row').classList.toggle('hidden', $('input[name=z-level]:checked').value !== 'custom');
  $('#u-quality-val').textContent = $('#u-quality').value;
  $('#u-quality').disabled = $('input[name=u-format]:checked').value === 'image/png';

  // Tóm tắt nhanh trên các nhóm đóng/mở (<details>)
  const rot = +$('#c-rotate').value;
  const sizeParts = [];
  if (r === 'percent') sizeParts.push(`${$('#c-resize-value').value || 100}%`);
  else if (r === 'custom') sizeParts.push(`${$('#c-resize-value').value || 1920} px`);
  else if (r !== 'none') sizeParts.push(`${r} px`);
  if (rot) sizeParts.push(`Xoay ${rot}°`);
  const sizeSum = $('#c-size-summary');
  if (sizeSum) sizeSum.textContent = sizeParts.length ? sizeParts.join(' · ') : 'Giữ nguyên';
  const pdfSum = $('#c-pdf-summary');
  if (pdfSum) pdfSum.textContent = $('#c-pdf-page').value === 'a4' ? 'Khổ A4' : 'Vừa khít ảnh';
}

// Chèn token ({stt}, {ten}…) vào ô mẫu tên tại vị trí con trỏ + mẫu tên có sẵn
function initRenameHelpers() {
  const pattern = $('#c-rn-pattern');
  $('#c-rn-chips').addEventListener('click', (e) => {
    const tok = e.target.dataset.token;
    if (!tok) return;
    const pos = pattern.selectionStart ?? pattern.value.length;
    pattern.value = pattern.value.slice(0, pos) + tok + pattern.value.slice(pattern.selectionEnd ?? pos);
    fireChange('#c-rn-pattern');
    pattern.focus();
  });

  // Mẫu có sẵn: đặt mẫu tên + bật tên không dấu, chữ thường, nối bằng "-" (chuẩn SEO)
  $('#c-rn-presets').addEventListener('click', (e) => {
    const preset = e.target.closest('[data-preset]')?.dataset.preset;
    if (!preset) return;
    pattern.value = preset;
    const toggles = ['#c-rn-on', '#c-rn-noaccent', '#c-rn-lower', '#c-rn-dash'];
    toggles.forEach((s) => ($(s).checked = true));
    fireChange('#c-rn-pattern', ...toggles);
    $('#c-rn-project').focus();
  });
}

// Đồng bộ công tắc "⚡ Tự chạy" giữa cả 3 tab
function initAutoRun(allSpaces) {
  const syncChecks = (on) => $$('.autorun-chk').forEach((c) => { c.checked = on; });
  syncChecks(store.get(PREF('autorun')) === '1');
  document.addEventListener('change', (e) => {
    if (!e.target.classList?.contains('autorun-chk')) return;
    const on = e.target.checked;
    store.set(PREF('autorun'), on ? '1' : '0');
    syncChecks(on);
    toast(on ? '⚡ Đã bật Tự động chạy khi thêm file' : 'Đã tắt Tự động chạy');
    if (on) {
      const ws = allSpaces[activeTabName()];
      if (ws?.hasPending ? ws.hasPending() : ws?.items.some((i) => i.status === 'pending')) ws.run({ onlyPending: true });
    }
  });
}

// Kéo thả toàn trang & Dán ảnh trực tiếp từ Clipboard (Ctrl+V / ⌘+V)
function initGlobalInput(allSpaces) {
  const overlay = $('#drop-overlay');
  const overlayTitle = $('#drop-overlay-title');
  const overlaySub = $('#drop-overlay-sub');
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let dragDepth = 0;

  const hideOverlay = () => {
    dragDepth = 0;
    overlay?.classList.add('hidden');
  };
  window.addEventListener('dropoverlay:hide', hideOverlay);

  window.addEventListener('dragenter', (e) => {
    if (document.querySelector('dialog[open]') || !hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    const isUnmark = activeTabName() === 'unmark';
    if (overlayTitle) overlayTitle.textContent = `Thả ${isUnmark ? 'ảnh / video' : 'ảnh'} vào mục "${activeTabLabel()}"`;
    if (overlaySub) overlaySub.textContent = isUnmark ? 'Hỗ trợ thả nhiều ảnh, video Veo/Flow hoặc cả thư mục' : 'Hỗ trợ thả nhiều ảnh hoặc cả thư mục';
    overlay?.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (document.querySelector('dialog[open]') || !hasFiles(e)) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', (e) => {
    if (!dragDepth) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 || e.relatedTarget === null) hideOverlay();
  });
  window.addEventListener('drop', async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    hideOverlay();
    if (document.querySelector('dialog[open]')) return;
    const ws = allSpaces[activeTabName()];
    if (ws) ws.add(await filesFromDrop(e.dataTransfer));
  });

  window.addEventListener('paste', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const t = e.target;
    if (t && t.matches?.('input[type="text"], input[type="number"], textarea, [contenteditable="true"]')) return;
    const items = [...(e.clipboardData?.items || [])];
    const files = [];
    const now = new Date();
    const hhmmss = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
    let idx = 1;
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const f = item.getAsFile();
      if (!f) continue;
      if (!f.name || /^image\.(png|jpe?g|webp)$/i.test(f.name)) {
        const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        files.push(new File([f], `clipboard_${hhmmss}${files.length ? `_${idx++}` : ''}.${ext}`, { type: f.type || 'image/png' }));
      } else {
        files.push(f);
      }
    }
    if (!files.length) return;
    e.preventDefault();
    const ws = allSpaces[activeTabName()];
    if (ws) {
      toast(`Đã dán ${files.length} ảnh từ Clipboard`);
      ws.add(files.map((file) => ({ file, dir: '' })));
    }
  });
}

function init() {
  persist();
  initThemeToggle();
  initXmasToggle();
  initTabs();
  initCompare();
  const spaces = Object.fromEntries($$('.workspace[data-mode]').map((el) => [el.dataset.mode, new Workspace(el, el.dataset.mode)]));
  const unmark = initUnmark();
  const allSpaces = { convert: spaces.convert, compress: spaces.compress, unmark };
  initWatermark(() => spaces.convert.items[0]);

  const syncTabCounts = () => {
    for (const [k, ws] of Object.entries(allSpaces)) {
      const badge = $(`.tab-count[data-count="${k}"]`);
      if (!badge) continue;
      const n = ws.items.length + (ws.video?.count || 0);
      badge.textContent = String(n);
      badge.classList.toggle('hidden', n === 0);
    }
  };
  window.addEventListener('workspace:change', syncTabCounts);

  // Đổi tuỳ chọn → cập nhật giao diện (+ đánh dấu đổi tuỳ chọn để nút đổi thành "Áp dụng lại")
  for (const ev of ['input', 'change']) {
    $('#convert-options').addEventListener(ev, () => {
      syncUi();
      if (ev === 'change') spaces.convert.markDirty();
      spaces.convert.render();
    });
    $('#compress-options').addEventListener(ev, () => {
      syncUi();
      if (ev === 'change') spaces.compress.markDirty();
    });
    $('#unmark-options').addEventListener(ev, () => {
      syncUi();
      if (ev === 'change') unmark.markDirty();
      unmark.render();
    });
  }
  initAutoRun(allSpaces);
  initGlobalInput(allSpaces);
  initRenameHelpers();
  initSnow();
  syncUi();
  syncTabCounts();
}

init();
