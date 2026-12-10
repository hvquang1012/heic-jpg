// Đọc tuỳ chọn từ form của từng tab.
import { $ } from './util.js';
import { watermarkOptions } from './watermark.js';

export function convertOptions() {
  const r = $('#c-resize').value;
  const custom = +$('#c-resize-value').value;
  return {
    type: $('input[name=c-format]:checked').value,
    quality: +$('#c-quality').value,
    level: $('#c-compress').value,
    resize: r === 'none' ? null : r === 'percent' ? { mode: 'percent', value: custom } : { mode: 'long', value: r === 'custom' ? custom : +r },
    rotate: +$('#c-rotate').value,
    watermark: watermarkOptions(),
    rename: {
      enabled: $('#c-rn-on').checked,
      pattern: $('#c-rn-pattern').value,
      project: $('#c-rn-project').value,
      start: +$('#c-rn-start').value || 0,
      pad: Math.min(6, Math.max(1, +$('#c-rn-pad').value || 1)),
      noAccent: $('#c-rn-noaccent').checked,
      lower: $('#c-rn-lower').checked,
      dash: $('#c-rn-dash').checked,
    },
    pdfPage: $('#c-pdf-page').value,
  };
}

export function compressOptions() {
  const r = $('#z-resize').value;
  return {
    level: $('input[name=z-level]:checked').value,
    quality: +$('#z-quality').value,
    resize: r === 'none' ? null : { mode: 'long', value: +r },
  };
}

// Nén ảnh: giữ định dạng gốc (HEIC, DNG → JPG)
export function compressType(file) {
  if (/\.png$/i.test(file.name) || file.type === 'image/png') return 'image/png';
  if (/\.webp$/i.test(file.name) || file.type === 'image/webp') return 'image/webp';
  return 'image/jpeg';
}
