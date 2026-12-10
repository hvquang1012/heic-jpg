// Xuất kết quả: ZIP (giữ cấu trúc thư mục) và PDF gộp.
import { download, stamp, fileName, toast } from './util.js';

export async function exportZip(items, zipName) {
  if (items.length === 1) return download(items[0].out, fileName(items[0].outPath));
  const zip = new JSZip();
  items.forEach((i) => zip.file(i.outPath, i.out));
  toast('Đang tạo ZIP…');
  download(await zip.generateAsync({ type: 'blob' }), `${zipName}_${stamp()}.zip`);
}

// PDF luôn nhúng JPEG; PNG/WEBP được mã hoá lại (nền trắng cho ảnh trong suốt)
async function asJpeg(blob) {
  if (blob.type === 'image/jpeg') return blob;
  const bmp = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0);
  return new Promise((res) => c.toBlob(res, 'image/jpeg', 0.92));
}

// page: 'fit' = trang vừa khít ảnh, khác = A4 có lề
export async function exportPdf(items, page) {
  const { jsPDF } = window.jspdf;
  const A4_MARGIN = 24;
  let pdf = null;
  toast('Đang tạo PDF…');
  for (const it of items) {
    const data = new Uint8Array(await (await asJpeg(it.out)).arrayBuffer());
    const w = it.width * 0.75, h = it.height * 0.75; // px → pt (96 dpi)
    const orient = w > h ? 'l' : 'p';
    const format = page === 'fit' ? [w, h] : 'a4';
    if (pdf) pdf.addPage(format, orient);
    else pdf = new jsPDF({ unit: 'pt', format, orientation: orient, compress: true });
    if (page === 'fit') {
      pdf.addImage(data, 'JPEG', 0, 0, w, h, undefined, 'NONE');
    } else {
      const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight();
      const s = Math.min((pw - 2 * A4_MARGIN) / w, (ph - 2 * A4_MARGIN) / h);
      pdf.addImage(data, 'JPEG', (pw - w * s) / 2, (ph - h * s) / 2, w * s, h * s, undefined, 'NONE');
    }
  }
  download(pdf.output('blob'), `anh-gop_${stamp()}.pdf`);
}
