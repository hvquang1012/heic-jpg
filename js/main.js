// Điểm vào: khởi tạo giao diện, lưu tuỳ chọn, nối các module.
import { Workspace } from './workspace.js';
import { initWatermark, schedulePreview } from './watermark.js';
import { initCompare } from './compare.js';
import { initUnmark } from './unmark/ui.js';
import { $, $$, store, fireChange } from './util.js';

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
  };
}

function initTabs() {
  $$('.tab').forEach((b) => (b.onclick = () => {
    $$('.tab').forEach((x) => x.classList.toggle('active', x === b));
    $$('.panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${b.dataset.tab}`));
  }));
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

function init() {
  persist();
  initThemeToggle();
  initTabs();
  initCompare();
  const spaces = Object.fromEntries($$('.workspace[data-mode]').map((el) => [el.dataset.mode, new Workspace(el, el.dataset.mode)]));
  const unmark = initUnmark();
  initWatermark(() => spaces.convert.items[0]);

  // Đổi tuỳ chọn → cập nhật giao diện (+ xem trước tên file ở tab Chuyển đổi / Xoá logo)
  for (const ev of ['input', 'change']) {
    $('#convert-options').addEventListener(ev, () => { syncUi(); spaces.convert.render(); });
    $('#compress-options').addEventListener(ev, syncUi);
    $('#unmark-options').addEventListener(ev, () => { syncUi(); unmark.render(); });
  }
  initRenameHelpers();
  syncUi();
}

init();
