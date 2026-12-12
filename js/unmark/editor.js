// Hộp thoại "Tô tay": hiển thị ảnh + lớp mask đỏ, cọ/tẩy, Undo/Redo, zoom/pan, nối AI inpainting & áp cả loạt.
import { decode, encode } from '../pipeline.js';
import { updateStats } from '../workspace.js';
import { createMaskPad } from './mask.js';
import { $, fireChange, toast } from '../util.js';

let aiMod = null;
const loadAi = () => (aiMod ||= import('./inpaint.js'));

export function bindManualUnmark(ws, getOpts) {
  const dlg = $('#unmark-editor'), stage = $('#ue-stage'), layer = $('#ue-layer'), cursor = $('#ue-cursor');
  const imgCv = $('#ue-img'), maskCv = $('#ue-mask'), sizeInput = $('#ue-size'), sizeVal = $('#ue-size-val');
  const statusBox = $('#ue-status'), statusText = $('#ue-status-text'), progFill = $('#ue-progress-fill');
  const batchBtn = $('#u-batch-mask'), batchBar = $('#u-batch-progress'), batchHint = $('#u-batch-hint');
  let item = null, pad = null, busy = false, mode = 'brush', spacePan = false, warnedLarge = false, edgePreset = false;
  let zoom = 1, tx = 0, ty = 0, panStart = null, pinch = null, savedMask = null, batchCtrl = null;
  const ptrs = new Map();

  const setAiText = (txt) => { $('#u-ai-status').textContent = txt; $('#ue-provider').textContent = txt; };
  import('./model-cache.js').then(({ checkModelCached }) => checkModelCached().then((src) => {
    if (src) $('#u-ai-status').textContent = src === 'local' ? 'LaMa AI · sẵn sàng (local)' : 'LaMa AI · sẵn sàng (cache)';
  })).catch(() => {});

  const clampZ = (z) => Math.max(0.15, Math.min(8, z));
  const applyTf = () => { layer.style.transform = `translate(${tx}px, ${ty}px) scale(${zoom})`; $('#ue-zfit').textContent = `${Math.round(zoom * 100)}%`; };
  const fitView = () => {
    const r = stage.getBoundingClientRect(); if (!r.width || !imgCv.width) return;
    zoom = Math.min(1, (r.width - 24) / imgCv.width, (r.height - 24) / imgCv.height);
    tx = (r.width - imgCv.width * zoom) / 2; ty = (r.height - imgCv.height * zoom) / 2; applyTf();
  };
  const zoomAt = (nz, cx, cy) => { const k = clampZ(nz) / zoom; zoom = clampZ(nz); tx = cx - (cx - tx) * k; ty = cy - (cy - ty) * k; applyTf(); };
  const toImg = (e) => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left - tx) / zoom, (e.clientY - r.top - ty) / zoom]; };
  const setProgress = (msg, pct = null) => { statusBox.classList.toggle('hidden', !msg); statusText.textContent = msg || ''; if (pct !== null) progFill.style.width = `${Math.max(0, Math.min(100, pct))}%`; };

  const syncButtons = () => {
    sizeVal.textContent = sizeInput.value;
    $('#ue-brush').classList.toggle('primary', mode === 'brush'); $('#ue-eraser').classList.toggle('primary', mode === 'eraser');
    cursor.classList.toggle('eraser', mode === 'eraser');
    const hasMask = !!pad?.hasActiveMask(), canApply = hasMask || !!pad?.hasInpainted();
    $('#ue-undo').disabled = busy || !pad?.canUndo(); $('#ue-redo').disabled = busy || !pad?.canRedo();
    $('#ue-clear').disabled = busy || !hasMask; $('#ue-erase').disabled = busy || !hasMask;
    $('#ue-apply').disabled = busy || !canApply; $('#ue-corner').disabled = busy; $('#ue-cancel').disabled = busy;
  };
  const syncBatch = () => {
    if (batchCtrl) { batchBtn.disabled = false; batchBtn.textContent = 'Dừng áp loạt'; return; }
    const targets = savedMask ? ws.items.filter((i) => i.badge !== 'Đã xoá (tô tay)' && (!i.width || (i.width === savedMask.refW && i.height === savedMask.refH))) : [];
    batchBtn.disabled = !savedMask || ws.busy || !targets.length;
    batchBtn.textContent = targets.length ? `Áp mask cho cả loạt (${targets.length} ảnh)` : 'Áp mask cho cả loạt';
    batchHint.textContent = savedMask
      ? `Mask đã lưu: ${savedMask.refW}×${savedMask.refH} (theo %) – áp tuần tự cho các ảnh cùng kích thước.`
      : 'Tô & áp dụng cho 1 ảnh trước để lưu mask áp cho các ảnh cùng kích thước.';
  };
  const moveCursor = (e) => {
    if (spacePan || panStart || e.pointerType === 'touch') return cursor.classList.add('hidden');
    const r = stage.getBoundingClientRect(), d = Math.max(4, +sizeInput.value * zoom);
    cursor.style.cssText = `left:${e.clientX - r.left}px;top:${e.clientY - r.top}px;width:${d}px;height:${d}px`;
    cursor.classList.remove('hidden');
  };

  async function runErase() {
    if (busy || !pad?.hasActiveMask()) return false;
    busy = true; syncButtons();
    try {
      const { inpaintCanvas, onAiStatus } = await loadAi(); onAiStatus(setAiText);
      const maskAlpha = pad.getActiveMask();
      const res = await inpaintCanvas(imgCv, maskAlpha, {
        ...(edgePreset ? { dilatePx: 3, featherPx: 1 } : {}),
        onProgress: ({ pct, loaded, total }) => setProgress(`Đang tải model AI… ${pct}% (${(loaded / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB)`, pct),
        onStep: (i, n) => setProgress(`Đang xoá vùng tô bằng AI (${i}/${n})…`, Math.round((i / n) * 100)),
      });
      if (res.large) warnedLarge = true;
      if (res.patches.length) { pad.commitInpaint(maskAlpha, res.patches); edgePreset = false; }
      setProgress(''); return true;
    } catch (err) {
      setProgress(''); if (!err?.cancelled) { console.error(err); toast(`Lỗi AI: ${err?.message || err}`); }
      return false;
    } finally { busy = false; syncButtons(); }
  }

  async function applyAndClose() {
    if (busy || !item || !pad) return;
    if (pad.hasActiveMask() && !(await runErase())) return;
    busy = true; ws.busy = true; syncButtons(); setProgress('Đang mã hoá ảnh…', 90);
    const t0 = performance.now(), wasDone = item.status === 'done', o = getOpts();
    try {
      const enc = await encode(imgCv, o.type, { level: o.type === 'image/png' ? 'none' : 'custom', quality: o.quality });
      if (item.url) URL.revokeObjectURL(item.url);
      const tpl = pad.getCombinedMaskPct(); if (tpl) savedMask = tpl;
      Object.assign(item, {
        out: enc.blob, outType: o.type, url: URL.createObjectURL(enc.blob), width: imgCv.width, height: imgCv.height,
        status: 'done', badge: 'Đã xoá (tô tay)', note: `AI inpainting (${$('#ue-provider').textContent})`, error: '', needAiFix: false,
        logo: item.logo || (tpl ? { x: tpl.x, y: tpl.y, size: Math.max(tpl.bw, tpl.bh) } : null),
      });
      if (!ws.items.includes(item)) { ws.revoke(item); dlg.close(); return; }
      if (!wasDone) updateStats([item], performance.now() - t0);
      const large = warnedLarge; dlg.close();
      toast(large ? 'Đã áp dụng (lưu ý: vùng > 2048 px có thể hơi mờ)' : 'Đã áp dụng kết quả tô tay');
    } catch (err) { console.error(err); toast(`Lỗi xuất ảnh: ${err?.message || err}`); }
    finally { busy = false; ws.busy = false; setProgress(''); ws.render(); }
  }

  // Sự kiện pointer (chuột / trackpad / cảm ứng + pinch 2 ngón + wheel zoom)
  stage.addEventListener('pointerdown', (e) => {
    if (busy || !pad) return;
    stage.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2) {
      pad.endStroke(); panStart = null; const [a, b] = [...ptrs.values()];
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, midX: (a.x + b.x) / 2, midY: (a.y + b.y) / 2, zoom, tx, ty }; return;
    }
    if (spacePan || e.button === 1) { panStart = { x: e.clientX, y: e.clientY, tx, ty }; stage.classList.add('dragging'); return; }
    if (e.button !== 0) return;
    const [ix, iy] = toImg(e); edgePreset = false; pad.beginStroke(ix, iy, +sizeInput.value, mode === 'eraser'); syncButtons();
  });
  stage.addEventListener('pointermove', (e) => {
    moveCursor(e); if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], r = stage.getBoundingClientRect(), d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top, nz = clampZ(pinch.zoom * (d / pinch.dist));
      zoom = nz; tx = mx - (pinch.midX - r.left - pinch.tx) * (nz / pinch.zoom); ty = my - (pinch.midY - r.top - pinch.ty) * (nz / pinch.zoom);
      return applyTf();
    }
    if (panStart) { tx = panStart.tx + e.clientX - panStart.x; ty = panStart.ty + e.clientY - panStart.y; return applyTf(); }
    if (pad) { const [ix, iy] = toImg(e); pad.moveStroke(ix, iy); }
  });
  const endPtr = (e) => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; if (panStart) { panStart = null; stage.classList.remove('dragging'); return; } if (pad?.endStroke()) syncButtons(); };
  stage.addEventListener('pointerup', endPtr); stage.addEventListener('pointercancel', endPtr);
  stage.addEventListener('pointerleave', () => cursor.classList.add('hidden'));
  stage.addEventListener('wheel', (e) => { e.preventDefault(); const r = stage.getBoundingClientRect(); zoomAt(zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), e.clientX - r.left, e.clientY - r.top); }, { passive: false });

  // Phím tắt: [ ] đổi cỡ cọ (tương thích cả gõ Telex), Cmd/Ctrl+Z hoàn tác, Space để pan
  window.addEventListener('keydown', (e) => {
    if (!dlg.open || busy) return;
    if (e.code === 'Space') { e.preventDefault(); document.activeElement?.blur?.(); if (!spacePan) { spacePan = true; stage.classList.add('panning'); cursor.classList.add('hidden'); } }
    else if (e.code === 'BracketLeft' || e.key === '[') { sizeInput.value = Math.max(6, +sizeInput.value - 6); fireChange('#ue-size'); syncButtons(); }
    else if (e.code === 'BracketRight' || e.key === ']') { sizeInput.value = Math.min(160, +sizeInput.value + 6); fireChange('#ue-size'); syncButtons(); }
    else if ((e.metaKey || e.ctrlKey) && (e.code === 'KeyZ' || e.code === 'KeyY')) { e.preventDefault(); if ((e.shiftKey || e.code === 'KeyY') ? pad?.redo() : pad?.undo()) syncButtons(); }
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') { if (dlg.open) e.preventDefault(); spacePan = false; stage.classList.remove('panning', 'dragging'); } });

  $('#ue-brush').onclick = () => { mode = 'brush'; syncButtons(); };
  $('#ue-eraser').onclick = () => { mode = 'eraser'; syncButtons(); };
  sizeInput.oninput = syncButtons;
  $('#ue-undo').onclick = () => { if (pad?.undo()) syncButtons(); };
  $('#ue-redo').onclick = () => { if (pad?.redo()) syncButtons(); };
  $('#ue-clear').onclick = () => { edgePreset = false; if (pad?.clearMask()) syncButtons(); };
  $('#ue-corner').onclick = () => { if (!pad) return; edgePreset = false; const tag = pad.paintCorner($('#u-profile')?.value || 'auto'); syncButtons(); toast(`Đã chọn góc phải dưới (${tag})`); };
  $('#ue-zout').onclick = () => zoomAt(zoom / 1.25, stage.clientWidth / 2, stage.clientHeight / 2);
  $('#ue-zin').onclick = () => zoomAt(zoom * 1.25, stage.clientWidth / 2, stage.clientHeight / 2);
  $('#ue-zfit').onclick = fitView;
  $('#ue-erase').onclick = runErase; $('#ue-apply').onclick = applyAndClose;
  $('#ue-cancel').onclick = () => { if (!busy) dlg.close(); };
  dlg.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });
  dlg.addEventListener('close', () => {
    ptrs.clear(); panStart = pinch = null; spacePan = false; stage.classList.remove('panning', 'dragging');
    pad?.destroy(); pad = null; imgCv.width = imgCv.height = 0; item = null; setProgress(''); syncBatch();
  });

  batchBtn.onclick = async () => {
    if (batchCtrl) return batchCtrl.abort();
    if (!savedMask || ws.busy) return;
    batchCtrl = new AbortController(); batchBar.classList.remove('hidden'); syncBatch();
    try {
      const { applyBatchMask, onAiStatus } = await loadAi(); onAiStatus(setAiText);
      await applyBatchMask(ws, savedMask, getOpts, {
        signal: batchCtrl.signal,
        onProgress: (pct, msg) => { $('div', batchBar).style.width = `${pct}%`; batchHint.textContent = msg; },
      });
    } finally { batchCtrl = null; batchBar.classList.add('hidden'); $('div', batchBar).style.width = '0%'; syncBatch(); }
  };

  return {
    sync: syncBatch, setAiText,
    async open(it, { starPatch } = {}) {
      if (ws.busy || busy) return;
      try {
        const bmp = it.out ? await createImageBitmap(it.out) : await decode(it.file);
        imgCv.width = maskCv.width = bmp.width; imgCv.height = maskCv.height = bmp.height;
        imgCv.getContext('2d').drawImage(bmp, 0, 0); bmp.close?.();
        item = it; mode = 'brush'; warnedLarge = false; edgePreset = !!starPatch; pad = createMaskPad(maskCv, imgCv, 20);
        if (starPatch) pad.paintMask(starPatch.x, starPatch.y, starPatch.w, starPatch.h, starPatch.patch);
        $('#ue-title').textContent = it.file.name; $('#ue-dims').textContent = `${imgCv.width}×${imgCv.height}`;
        setProgress(''); syncButtons(); dlg.showModal();
        requestAnimationFrame(() => {
          fitView();
          if (starPatch) {
            const r = stage.getBoundingClientRect(); zoom = clampZ(Math.max(3, zoom * 3));
            tx = r.width / 2 - (starPatch.x + starPatch.w / 2) * zoom; ty = r.height / 2 - (starPatch.y + starPatch.h / 2) * zoom; applyTf();
          }
        });
      } catch (err) { console.error(err); toast(`Không mở được ảnh: ${err?.message || err}`); }
    },
  };
}
