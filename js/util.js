// Tiện ích dùng chung: DOM, định dạng, toast, tải file, localStorage an toàn.
import { fmtDate } from './rename.js';

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export const fmtSize = (b) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(2)} MB`);
export const fileName = (path) => path.split('/').pop();

// "-12%" / "+5%" so với dung lượng ban đầu
export const fmtDelta = (from, to) => `${to < from ? '-' : '+'}${Math.abs(Math.round((1 - to / from) * 100))}%`;

export function fmtDuration(ms) {
  return ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}

export function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 3500);
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// 2026-01-31_0905 – hậu tố cho tên file ZIP/PDF
export function stamp() {
  const d = new Date();
  return `${fmtDate(d)}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
}

// localStorage có thể bị chặn (chế độ riêng tư…) → mọi thao tác đều nuốt lỗi
export const store = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); return true; } catch { return false; }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* bỏ qua */ }
  },
};

// Phát 'change' để các ô nhập được lưu / cập nhật giao diện như khi người dùng tự đổi
export const fireChange = (...selectors) => selectors.forEach((s) => $(s).dispatchEvent(new Event('change', { bubbles: true })));
