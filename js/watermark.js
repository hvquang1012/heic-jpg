// Watermark phía giao diện: logo (có sẵn + logo riêng tải lên), tuỳ chọn, xem trước và kéo thả vị trí.
import { decode, render, drawWatermark } from './pipeline.js';
import { $, toast, store, fireChange } from './util.js';

// ---------- Logo ----------
const LOGOS = {};
const CUSTOM_LOGO_KEY = 'heictool:c-wm-custom';
const MAX_LOGO_WIDTH = 1200;
let customLogoReady = Promise.resolve();

// Logo Minh Đức (xanh / trắng) – tải sẵn 1 lần
const logosReady = Promise.all(
  ['navy', 'white'].map(async (k) => {
    const res = await fetch(`assets/wm-${k}.png`);
    LOGOS[k] = await createImageBitmap(await res.blob());
  })
).catch((err) => { console.error(err); toast('Không tải được logo watermark'); });

export const watermarkReady = () => Promise.all([logosReady, customLogoReady]);
export const hasCustomLogo = () => !!LOGOS.custom;

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không đọc được file logo'));
    img.src = src;
  });
}

// Logo riêng lưu dạng data URL để dùng lại lần sau
async function setCustomLogo(dataUrl, save) {
  LOGOS.custom = await loadImage(dataUrl);
  $('#c-wm-custom-preview').src = dataUrl;
  $('#c-wm-custom-preview').hidden = false;
  $('#c-wm-custom-clear').classList.remove('hidden');
  schedulePreview();
  if (save && !store.set(CUSTOM_LOGO_KEY, dataUrl)) toast('Logo quá lớn để lưu – chỉ dùng trong lần mở này');
}

// Thu nhỏ logo quá lớn (và chuyển SVG thành PNG) trước khi lưu
async function uploadCustomLogo(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const w = img.naturalWidth || MAX_LOGO_WIDTH, h = img.naturalHeight || Math.round(MAX_LOGO_WIDTH / 3);
    const s = Math.min(1, MAX_LOGO_WIDTH / w);
    const c = document.createElement('canvas');
    c.width = Math.round(w * s);
    c.height = Math.round(h * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    await setCustomLogo(c.toDataURL('image/png'), true);
    toast('Đã tải logo lên');
  } catch (err) {
    toast(err.message);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function clearCustomLogo() {
  delete LOGOS.custom;
  $('#c-wm-custom-preview').hidden = true;
  $('#c-wm-custom-preview').removeAttribute('src');
  $('#c-wm-custom-clear').classList.add('hidden');
  schedulePreview();
  store.remove(CUSTOM_LOGO_KEY);
}

function initCustomLogo() {
  $('#c-wm-custom-pick').onclick = () => $('#c-wm-custom-file').click();
  $('#c-wm-custom-file').onchange = (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (f) uploadCustomLogo(f);
  };
  $('#c-wm-custom-clear').onclick = clearCustomLogo;
  const saved = store.get(CUSTOM_LOGO_KEY);
  if (saved) customLogoReady = setCustomLogo(saved, false).catch(clearCustomLogo);
}

// ---------- Tuỳ chọn ----------
// null nếu tắt watermark hoặc thiếu nội dung (chưa nhập chữ / chưa có logo)
export function watermarkOptions() {
  if (!$('#c-wm-on').checked) return null;
  const kind = $('#c-wm-kind').value;
  const text = $('#c-wm-text').value.trim();
  if (kind === 'text' ? !text : !LOGOS[kind === 'auto' ? 'navy' : kind]) return null;
  return {
    kind, text, logos: LOGOS, pos: $('#c-wm-place').value, fx: +$('#c-wm-x').value || 0, fy: +$('#c-wm-y').value || 0,
    size: +$('#c-wm-scale').value, opacity: +$('#c-wm-op').value,
  };
}

// ---------- Xem trước + kéo thả vị trí ----------
const preview = { key: '', base: null, box: null, drag: null, queued: false, firstItem: () => null };

function placeholderBase() {
  const c = document.createElement('canvas');
  c.width = 1200;
  c.height = 900;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, 1200, 900);
  g.addColorStop(0, '#9fb3c8');
  g.addColorStop(1, '#e9e4da');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 1200, 900);
  return c;
}

// Ảnh nền xem trước: ảnh đầu tiên trong danh sách (thu nhỏ, đã xoay), lưu tạm theo ảnh + góc xoay
async function previewBase() {
  const it = preview.firstItem();
  const rotate = +$('#c-rotate').value;
  const key = `${it ? it.id : 'none'}:${rotate}`;
  if (preview.key === key) return preview.base;
  preview.key = key;
  let base = null;
  if (it) {
    try {
      const bmp = await decode(it.file, { thumb: true });
      base = render(bmp, { rotate, resize: { mode: 'long', value: 900 } });
      bmp.close?.();
    } catch { /* ảnh lỗi → dùng nền mẫu */ }
  }
  base ||= placeholderBase();
  if (preview.key !== key) return null; // đã có yêu cầu mới hơn
  preview.base = base;
  return base;
}

async function drawPreview() {
  preview.queued = false;
  const cv = $('#c-wm-preview');
  const base = await previewBase();
  if (!base || !cv.clientWidth) return;
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(cv.clientWidth * dpr);
  cv.height = Math.round((cv.width * base.height) / base.width);
  const ctx = cv.getContext('2d');
  ctx.drawImage(base, 0, 0, cv.width, cv.height);
  const wm = watermarkOptions();
  preview.box = wm ? drawWatermark(ctx, cv.width, cv.height, wm) : null;
}

export function schedulePreview() {
  if (preview.queued) return;
  preview.queued = true;
  requestAnimationFrame(drawPreview);
}

function initPreviewDrag() {
  const cv = $('#c-wm-preview');
  const point = (e) => {
    const r = cv.getBoundingClientRect();
    return [((e.clientX - r.left) * cv.width) / r.width, ((e.clientY - r.top) * cv.height) / r.height];
  };
  const move = (e) => {
    const b = preview.box;
    if (!preview.drag || !b) return;
    const [px, py] = point(e);
    const clamp = (v) => Math.min(1, Math.max(0, v));
    const freeW = cv.width - 2 * b.pad - b.w;
    const freeH = cv.height - 2 * b.pad - b.h;
    $('#c-wm-x').value = freeW > 0 ? clamp((px - preview.drag.dx - b.pad) / freeW).toFixed(4) : 0;
    $('#c-wm-y').value = freeH > 0 ? clamp((py - preview.drag.dy - b.pad) / freeH).toFixed(4) : 0;
    $('#c-wm-place').value = 'custom';
    schedulePreview();
  };
  const end = () => {
    if (!preview.drag) return;
    preview.drag = null;
    cv.classList.remove('dragging');
    fireChange('#c-wm-x', '#c-wm-y', '#c-wm-place'); // lưu vị trí như các tuỳ chọn khác
  };
  cv.addEventListener('pointerdown', (e) => {
    const b = preview.box;
    if (!b) return;
    const [px, py] = point(e);
    const inside = px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h;
    // Bấm trong logo: giữ điểm nắm; bấm ngoài: đưa tâm logo tới con trỏ
    preview.drag = inside ? { dx: px - b.x, dy: py - b.y } : { dx: b.w / 2, dy: b.h / 2 };
    cv.setPointerCapture(e.pointerId);
    cv.classList.add('dragging');
    move(e);
  });
  cv.addEventListener('pointermove', move);
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  new ResizeObserver(schedulePreview).observe(cv);
}

// firstItem: hàm trả về ảnh đầu tiên của tab Chuyển đổi (làm nền xem trước)
export function initWatermark(firstItem) {
  preview.firstItem = firstItem;
  initCustomLogo();
  initPreviewDrag();
  watermarkReady().then(schedulePreview);
}
