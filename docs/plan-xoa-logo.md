# Plan: Tab "Xoá logo" cho MD Studio

> Viết cho agent code (Antigravity). Đọc hết file này + `README.md` trước khi code. Làm **lần lượt từng bước**, mỗi bước xong phải chạy được, commit riêng.

## Mục tiêu
Thêm tab thứ 3 **"Xoá logo"** vào MD Studio:
1. **Bước 1**: xoá logo spark ✦ của Gemini / Nano Banana trên ảnh bằng *reverse alpha blending* (tự nhận diện, không cần tô).
2. **Bước 2**: xoá logo / chữ bất kỳ bằng AI inpainting (người dùng tô vùng) – LaMa / MI-GAN chạy WebGPU.
3. **Bước 3**: xoá logo trên video Veo / Flow (reverse alpha từng khung hình, giữ nguyên âm thanh).

## Ràng buộc bắt buộc (giữ đúng kiến trúc hiện tại)
- **Vanilla JS, ES modules, không bundler, không npm build.** Thư viện ngoài copy vào `vendor/` (như các lib hiện có), import bằng đường dẫn tương đối.
- **Chạy 100% trên máy, không upload.** Không gọi API ngoài. Ngoại lệ duy nhất: model AI ở bước 2 được tải 1 lần rồi cache (xem bước 2).
- Chạy được qua GitHub Pages và `start.command` (`python3 -m http.server`). Trang đã cross-origin isolated nhờ `coi-serviceworker.js` → mọi tài nguyên phải cùng origin hoặc có CORP/CORS.
- Tái dùng: `js/util.js` (`$`, `toast`, `download`, `store`), `js/pipeline.js` (`decode()` đọc HEIC/DNG/JPG/PNG/WEBP), `js/codec.worker.js` (mã hoá JPG/PNG/WEBP), `js/compare.js` (so sánh trước/sau), `js/export.js` (ZIP), giao diện tab trong `js/main.js` → `initTabs()`.
- Code + comment + giao diện **tiếng Việt**, cùng phong cách file hiện có (file nhỏ < ~200 dòng, mỗi file 1 việc).
- Xử lý nặng chạy trong **Web Worker** để giao diện không đơ.
- **Không** đụng tới SynthID (watermark ẩn của Google) – ngoài phạm vi, không làm.

## Cấu trúc file dự kiến
```
index.html                 + nút tab "Xoá logo" + <section id="tab-unmark">
styles.css                 + style canvas tô mask, thanh tiến trình video
js/unmark/ui.js            tab Xoá logo: danh sách file, chế độ Tự động/Tô tay, tải về
js/unmark/gemini.js        bước 1: cấu hình vị trí, alpha map, nhận diện NCC, reverse alpha
js/unmark/gemini.worker.js bước 1: chạy gemini.js trong worker (batch)
js/unmark/mask.js          bước 2: canvas tô/xoá mask, cọ, undo
js/unmark/inpaint.worker.js bước 2: onnxruntime-web + model, crop→512→inpaint→dán lại
js/unmark/model-cache.js   bước 2: tải model 1 lần, lưu Cache Storage, báo tiến độ
js/unmark/video.js         bước 3: demux → decode → xử lý khung → encode → mux
assets/unmark/             alpha map PNG (bg_48, bg_96, bg_v2_36, bg_v2_96, veo_*)
vendor/onnxruntime-web/    bước 2
vendor/mediabunny/         bước 3
```

---

## Bước 1 – Logo Gemini trên ảnh (reverse alpha blending)

### Nguyên lý
Gemini phủ logo trắng lên ảnh: `out = α·255 + (1−α)·orig` ⇒ **`orig = (out − α·255) / (1 − α)`**.
- Bỏ qua pixel có `α < 0.002`; kẹp `α ≤ 0.99`; kẹp kết quả 0–255; áp cho R, G, B.
- Alpha map lấy từ ảnh PNG "chụp logo trên nền đen": `α = max(R,G,B) / 255`.

### Tài nguyên (MIT – giữ ghi công)
Lấy alpha map từ một trong hai repo (cả hai MIT):
- `allenk/GeminiWatermarkTool` → `assets/embedded_assets.hpp` (mảng byte PNG: `bg_48_png`, `bg_96_png` = bản cũ V1; `bg_b_36_png`, `bg_b_96_png` = bản Gemini 3.5+ V2). Viết script nhỏ tách mảng byte ra file `.png`.
- `GargantuaX/gemini-watermark-remover` → `src/assets/bg_48.png`, `bg_96.png`, `bg_96_20260520.png` (PNG sẵn), và `src/core/geminiSizeCatalog.js` (bảng kích thước/vị trí rất đầy đủ – **tham khảo chính**).

Đặt vào `assets/unmark/`. Thêm vào README mục Thư viện: *"Alpha map & thuật toán reverse alpha blending: © AllenK (Kwyshell), MIT – github.com/allenk/GeminiWatermarkTool"* + file `assets/unmark/LICENSE` chứa nguyên văn MIT.

### Vị trí logo (góc phải dưới, tính từ mép)
| Profile | Điều kiện | Logo | Lề phải/dưới |
|---|---|---|---|
| V1 cũ | W>1024 **và** H>1024 | 96 | 64 |
| V1 cũ | còn lại | 48 | 32 |
| V2 (Gemini 3.5+) | W>1024 **và** H>1024 | 96 | 192 |
| V2 nhỏ | còn lại | `round(96·s)` (≤40 thì dùng 36) | `round(192·s)` |

V2 nhỏ: `s = cạnhDài / gốc`, với `gốc`:
- cạnhDài > 1100 (ảnh free, vd. 1376×768): chọn trong {2752, 2816, 2848} giá trị gần `2·cạnhDài` nhất.
- ngược lại theo cạnhNgắn: ≥566 → 2752; ≥550 → 2816; còn lại 2848.

Alpha map resize (INTER_AREA ≈ `drawImage` chất lượng cao) đúng cỡ logo trước khi dùng.

### Nhận diện (tránh phá ảnh không có logo)
1. Thử lần lượt: V2 → V1 (giống CLI allenk).
2. Với mỗi profile: lấy vùng ±8px quanh vị trí dự kiến, **NCC** (normalized cross-correlation) giữa độ sáng ảnh và alpha map; lấy vị trí điểm cao nhất ("snap").
3. Điểm NCC < **0.35** ⇒ coi là *không có logo* → bỏ qua, báo "Không thấy logo Gemini".
4. Có nút **"Ép xoá"** (bỏ qua ngưỡng) và chọn tay profile (Tự động / V2 / V1).

### Hậu xử lý
- Nếu ảnh đã bị nén/resize sau khi tải về, còn viền mờ: chạy 1 lượt *sửa viền* – với pixel mà `α > 0.05` và sau khôi phục lệch nhiều so với lân cận, thay bằng trung vị 3×3. (Tuỳ chọn "Làm mịn viền", mặc định bật.)
- Giữ nguyên kích thước, xuất PNG (mặc định) hoặc JPG 95 / WEBP qua `codec.worker.js`. EXIF bị xoá như các tab khác.

### Giao diện bước 1
- Tab "Xoá logo": kéo thả nhiều ảnh / thư mục (dùng lại Workspace hoặc copy phần nhận file của `js/workspace.js`).
- Mỗi ảnh: thumbnail, trạng thái (*Đã xoá – V2 96px, độ tin cậy 0.82* / *Không thấy logo*), nút **So sánh** (dùng `openCompare`), **Tải**.
- Nút **Tải tất cả (ZIP)**; tên file thêm hậu tố `-clean`.

### Tiêu chí xong
- [ ] Ảnh mẫu trong `GargantuaX/.../src/assets/samples/` (nhiều tỉ lệ 1-1, 16-9, 9-16, 4-3…, cả mẫu 2026) xoá sạch, nhìn 200% không thấy logo.
- [ ] Ảnh không phải Gemini (ảnh iPhone, JPG thường) → *bỏ qua*, file không bị đổi.
- [ ] 20 ảnh 2K chạy < 10 s trên Mac M1, giao diện không đơ.
- [ ] Chạy được offline qua `start.command`.

---

## Bước 2 – Xoá logo / chữ bất kỳ (AI inpainting)

### Model
| Model | Dung lượng | Ưu điểm | Nguồn |
|---|---|---|---|
| **LaMa** (mặc định – đẹp) | ~37 MB (int8) – 208 MB (fp32) | chất lượng cao, vùng lớn | `huggingface.co/othytenk/lama-int4-int8` hoặc `Carve/LaMa-ONNX` (Apache-2.0) |
| **MI-GAN** (nhanh) | ~28 MB | rất nhanh, hợp video | Picsart MI-GAN ONNX (MIT) |

- Runtime: **onnxruntime-web** (bản `ort.webgpu.min.mjs` + file `.wasm`) copy vào `vendor/onnxruntime-web/`. Ưu tiên WebGPU, không có thì WASM (chậm hơn, vẫn chạy).
- **Model không commit vào git** (quá nặng). `model-cache.js`: lần đầu bấm "Tô xoá" → hỏi "Tải model AI ~37 MB (1 lần)?" → tải từ Hugging Face (có CORS) với thanh tiến độ → lưu **Cache Storage**; lần sau dùng offline. Tuỳ chọn: README hướng dẫn đặt file model vào `vendor/models/` để dùng hoàn toàn offline (code thử đường dẫn local trước).
- Kiểm tra fetch HF hoạt động khi trang đang cross-origin isolated (COEP `credentialless`/`require-corp`); nếu bị chặn thì tải qua `fetch(..., {mode:'cors'})` hoặc đổi chế độ COEP trong `coi-serviceworker.js`.

### Xử lý
1. Người dùng tô vùng trên canvas (`mask.js`): cọ chỉnh cỡ, tẩy, **Undo/Redo**, phím `[` `]` đổi cỡ cọ, zoom/pan. Nút nhanh: **"Chọn góc phải dưới"** (khung logo Gemini/Flow).
2. Nới mask 6–10 px (dilate).
3. Cắt vùng bao quanh mask + đệm ~50% (vuông) → resize **512×512** → model → resize về → **dán lại chỉ vùng mask** với viền mờ 4 px (feather). Ảnh gốc ngoài mask giữ nguyên 100%.
4. Nhiều vùng xa nhau → xử lý từng cụm riêng.
5. "Áp mask cho cả loạt": dùng cùng mask (theo % vị trí) cho mọi ảnh cùng kích thước – tiện cho logo cố định ở góc.

### Tiêu chí xong
- [ ] Xoá logo chữ/hình trên ảnh nội thất mẫu, kết quả liền mạch.
- [ ] 1 vùng 512² < 2 s (WebGPU, M1); có fallback WASM.
- [ ] Lần 2 mở lại dùng model từ cache, không tải lại.
- [ ] Nút "Xoá Gemini tự động" (bước 1) vẫn là cách mặc định; inpainting là chế độ "Tô tay".

---

## Bước 3 – Video Veo / Flow

### Nguyên lý
Giống bước 1, áp cho **từng khung hình**; vị trí logo cố định cả video.

### Tài nguyên & tham khảo (MIT)
`GargantuaX/gemini-watermark-remover`:
- `src/video/videoWatermarkCatalog.js` – vị trí: **1080p**: logo 72px, lề 108 (standard) hoặc 144 (inset); **720p**: 48px lề 72 hoặc 96 (dọc/ngang đổi tương ứng).
- `src/video/videoWatermarkDetector.js`, `veoTextWatermarkTemplates.js` (chữ "Veo" bản cũ), `videoExport.js` – port sang JS thuần trong repo này.
- Thư viện **mediabunny** (MPL-2.0) làm demux/mux MP4 + WebCodecs → copy bản ESM vào `vendor/mediabunny/`.

### Luồng xử lý (`video.js`, chạy trong worker)
1. Đọc MP4 bằng mediabunny → `VideoDecoder` (WebCodecs).
2. **Nhận diện**: lấy 12 khung rải đều, NCC với các ứng viên vị trí; chọn ứng viên điểm cao nhất (tránh khung đầu fade-in).
3. Mỗi khung: chỉ xử lý vùng ô logo (~100×100) bằng reverse alpha (có thể dùng WebGL shader cho nhanh) → `VideoEncoder` (H.264, bitrate ≈ bản gốc).
4. **Âm thanh**: copy nguyên gói audio, không mã hoá lại.
5. Giữ đúng số khung, FPS, thời lượng.
6. Tuỳ chọn nâng cao: tinh chỉnh α từng khung (thử α×{0.9…1.1}, chọn mức làm vùng logo khớp nền xung quanh nhất), giới hạn thay đổi ±0.05 giữa 2 khung liên tiếp để không nhấp nháy.
7. Không nhận diện được → cho người dùng tô vùng 1 lần, dùng MI-GAN (bước 2) cho từng khung.

### Giao diện
Thanh tiến độ (khung x/y, thời gian còn lại), nút Huỷ, xem trước khung đầu trước/sau, tải `.mp4`.
Trình duyệt không có WebCodecs (Safari cũ) → báo "Cần Chrome/Edge/Safari 17+".

### Tiêu chí xong
- [ ] 5 video mẫu trong `GargantuaX/.../src/assets/video-samples/` xoá sạch logo, không nhấp nháy, âm thanh giữ nguyên, thời lượng bằng gốc.
- [ ] Video 8 s 1080p xử lý < 30 s trên M1.

---

## Việc chung
- Cập nhật `README.md`: mục **Tab "Xoá logo"**, bảng thư viện mới + giấy phép (MIT allenk & GargantuaX, Apache-2.0 LaMa, MIT MI-GAN, MPL-2.0 mediabunny, MIT onnxruntime-web).
- Dòng chú thích trong tab: *"Chỉ dùng cho ảnh/video bạn tự tạo hoặc có quyền. Công cụ chỉ xoá logo hiển thị, không xoá SynthID."*
- Lưu tuỳ chọn tab qua `data-persist` như các tab khác.
- Test tay trên **Safari + Chrome** (macOS), cả GitHub Pages lẫn `start.command`.

## Thứ tự commit gợi ý
1. `Xoá logo: khung tab + nhận file`
2. `Xoá logo: reverse alpha Gemini (V1/V2) + nhận diện NCC`
3. `Xoá logo: so sánh, ZIP, README`
4. `Xoá logo: tô mask + LaMa/MI-GAN WebGPU`
5. `Xoá logo: video Veo/Flow (WebCodecs + mediabunny)`
