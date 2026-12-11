// Hộp thoại so sánh trước / sau (kéo thanh trượt).
import { decode, render, needsDecoder } from './pipeline.js';
import { $ } from './util.js';

const canvasToBlob = (canvas, type) => new Promise((r) => canvas.toBlob(r, type));

export async function openCompare(it, o = {}, afterLabel = 'Đã nén') {
  const dlg = $('#compare');
  $('#compare-title').textContent = it.file.name;
  $('.compare-box .tag.right').textContent = afterLabel;
  let beforeUrl;
  if (needsDecoder(it.file)) {
    // Trình duyệt không hiển thị HEIC/DNG trực tiếp → giải mã lại ra PNG
    const bmp = await decode(it.file);
    const canvas = render(bmp, { resize: o.resize });
    bmp.close?.();
    beforeUrl = URL.createObjectURL(await canvasToBlob(canvas, 'image/png'));
  } else {
    beforeUrl = URL.createObjectURL(it.file);
  }
  $('#compare-before').src = beforeUrl;
  $('#compare-after').src = it.url;
  setCompare(50);
  dlg.showModal();
  dlg.addEventListener('close', () => URL.revokeObjectURL(beforeUrl), { once: true });
}

function setCompare(v) {
  $('#compare-range').value = v;
  $('#compare-before').style.clipPath = `inset(0 ${100 - v}% 0 0)`;
  $('.compare-line').style.left = `${v}%`;
}

export function initCompare() {
  $('#compare-range').oninput = (e) => setCompare(+e.target.value);
  $('#compare-close').onclick = () => $('#compare').close();
}
