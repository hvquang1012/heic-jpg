// Hộp thoại so sánh trước / sau (kéo thanh trượt + phóng góc logo 300%).
import { decode, render, needsDecoder } from './pipeline.js';
import { $ } from './util.js';

const canvasToBlob = (canvas, type) => new Promise((r) => canvas.toBlob(r, type));
let activeLogo = null, zoomed = false;

function applyZoom() {
  const before = $('#compare-before'), after = $('#compare-after'), btn = $('#compare-zoom-logo');
  if (!zoomed || !activeLogo) {
    before.style.transform = after.style.transform = '';
    btn.textContent = 'Phóng góc logo'; btn.classList.remove('primary');
    return;
  }
  btn.textContent = 'Xem toàn ảnh'; btn.classList.add('primary');
  const box = $('.compare-box').getBoundingClientRect();
  const nw = after.naturalWidth || before.naturalWidth, nh = after.naturalHeight || before.naturalHeight;
  if (!box.width || !nw || !nh) return;
  const fit = Math.min(box.width / nw, box.height / nh);
  const ox = (box.width - nw * fit) / 2 + (activeLogo.x + activeLogo.size / 2) * fit;
  const oy = (box.height - nh * fit) / 2 + (activeLogo.y + activeLogo.size / 2) * fit;
  const k = Math.max(3, 3 / fit);
  const tf = `translate(${box.width / 2 - ox * k}px, ${box.height / 2 - oy * k}px) scale(${k})`;
  before.style.transform = after.style.transform = tf;
}

export async function openCompare(it, o = {}, afterLabel = 'Đã nén') {
  const dlg = $('#compare'), btn = $('#compare-zoom-logo');
  $('#compare-title').textContent = it.file.name;
  $('.compare-box .tag.right').textContent = afterLabel;
  activeLogo = o.logo || null; zoomed = false;
  btn.classList.toggle('hidden', !activeLogo);
  let beforeUrl;
  const rot = ((o.rotate || 0) % 360 + 360) % 360;
  if (needsDecoder(it.file) || rot !== 0) {
    // Trình duyệt không hiển thị HEIC/DNG trực tiếp, hoặc ảnh có xoay → giải mã & xoay khớp tỷ lệ trước/sau
    const bmp = await decode(it.file);
    const canvas = render(bmp, { rotate: rot, resize: o.resize });
    bmp.close?.();
    beforeUrl = URL.createObjectURL(await canvasToBlob(canvas, 'image/png'));
  } else {
    beforeUrl = URL.createObjectURL(it.file);
  }
  $('#compare-before').src = beforeUrl;
  $('#compare-after').src = it.url;
  applyZoom();
  setCompare(50);
  dlg.showModal();
  dlg.addEventListener('close', () => { zoomed = false; activeLogo = null; applyZoom(); URL.revokeObjectURL(beforeUrl); }, { once: true });
}

function setCompare(v) {
  $('#compare-range').value = v;
  $('#compare-clip').style.clipPath = `inset(0 ${100 - v}% 0 0)`;
  $('.compare-line').style.left = `${v}%`;
}

export function initCompare() {
  $('#compare-range').oninput = (e) => setCompare(+e.target.value);
  $('#compare-close').onclick = () => $('#compare').close();
  $('#compare-zoom-logo').onclick = () => { if (!activeLogo) return; zoomed = !zoomed; applyZoom(); };
  $('#compare-after').onload = $('#compare-before').onload = () => { if (zoomed && $('#compare').open) applyZoom(); };
  window.addEventListener('resize', () => { if (zoomed && $('#compare').open) applyZoom(); });
}
