# Plan: Tab "Xoá logo" cho MD Studio

> Viết cho agent code (Antigravity). Đọc hết file này + `README.md` trước khi code. Làm **lần lượt từng bước**, mỗi bước xong phải chạy được, commit riêng.

## Mục tiêu
Thêm tab thứ 3 **"Xoá logo"** vào MD Studio:
1. **Bước 1**: xoá logo spark ✦ của Gemini / Nano Banana trên ảnh bằng *reverse alpha blending* (tự nhận diện, không cần tô).
2. **Bước 2**: xoá logo / chữ bất kỳ bằng AI inpainting (người dùng tô vùng) – LaMa / MI-GAN chạy WebGPU.
3. **Bước 3**: xoá logo trên video Veo / Flow (reverse alpha từng khung hình, giữ nguyên âm thanh).

## Tiến độ (cập nhật 12/2026)
| Việc | Trạng thái |
|---|---|
| Bước 1 – reverse alpha Gemini | ✅ đã merge vào `main` |
| Bước 2 – Tô tay + LaMa | ✅ đã merge vào `main` (đã sửa lỗi review) |
| Bước 1b – Khớp tinh + vá viền sót bằng LaMa | ✅ đã merge vào `main` (đo viền theo cạnh logo, quét cỡ theo gradient cạnh cho logo lệch bảng vị trí; test: `node tools/test-unmark.mjs`) |
| Bước 3a – Video Veo/Flow (reverse alpha YUV + WebCodecs) | ✅ đã merge vào `main` (test: `node tools/test-unmark-video.mjs samples/video`) |
| Bước 3b – Video (tô tay / LaMa / chống nhấp nháy α / batch mask) | ⏳ làm tiếp theo |

## Nguyên tắc chung (học từ pipeline OpenClaw)
- **Chỉ đụng ô vá quanh logo**, dán lại lên ảnh/khung gốc chưa sửa; ngoài ô vá phải giống gốc từng pixel (PSNR = ∞ khi xuất PNG). Không lọc/nén lại cả ảnh chỉ để xoá logo.
- **Mask đúng hình logo** (sao ✦ / chữ "Veo") thay vì khung vuông; nới 6–10 px để bắt viền do nén (chroma bleed), mờ mép 1 px.
- **Không inpaint chồng lên bản đã xử lý**: hỏng thì làm lại từ file gốc. Không ghi đè file gốc (xuất `-clean`).
- **QA bằng mắt có công cụ**: zoom 300% vào góc logo; với video xem contact sheet nhiều mốc thời gian, không chỉ vài khung.
- Không dùng kiểu `delogo` (nội suy khung vuông) làm mặc định: để lại vệt mờ. Reverse alpha khôi phục đúng pixel gốc nên luôn chạy trước; LaMa chỉ vá phần còn sót.
- Pipeline OpenClaw chạy Python/OpenCV/ffmpeg/MPS trên Mac; MD Studio chạy trong trình duyệt → thay bằng Web Worker + onnxruntime-web (WebGPU) + WebCodecs/mediabunny. Chỉ lấy ý tưởng, không port code Python.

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
js/unmark/editor.js        bước 2: hộp thoại Tô tay (cọ, zoom/pan, áp cả loạt)
js/unmark/inpaint.js       bước 2: cắt cụm → worker LaMa → feather, dán lại
js/unmark/refine.js        bước 1b: khớp size/sub-pixel, đo residual viền, mask hình sao
js/unmark/video.js         bước 3: điều phối UI video, tiến độ, huỷ, contact sheet
js/unmark/video.worker.js  bước 3: demux → decode → xử lý ô vá → encode → mux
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

## Bước 1b – Khớp tinh + vá viền sót (lai reverse alpha + LaMa)

### Vấn đề
Ảnh đã bị resize / chụp màn hình / nén lại sau khi tải từ Gemini/Flow → logo lệch 1–3 px hoặc nửa pixel so với alpha map. Reverse alpha xoá sạch ruột ✦ nhưng **còn viền trắng mảnh**. Đã thấy trên ảnh thật của người dùng và mẫu `20260608-7`, `20260729-issue118`.

### Xử lý (sau khi Bước 1 đã chọn được ứng viên ≥ 0.35)
1. **Khớp tinh** (`refine.js`): thử size `s-3…s+3` và lệch ±0.5 px (nội suy song tuyến alpha). Mỗi biến thể chạy reverse alpha trên bản sao ô vá, chấm **residual viền** = trung bình `|luma − nền median 7×7|` trên vòng `0.02 < α < 0.35` (nới 2 px). Chọn biến thể residual nhỏ nhất, chỉ nhận nếu giảm ≥ 20% so với size gốc.
2. **Vá viền sót** nếu residual cuối > ~4/255:
   - Có model LaMa (local / Cache Storage – kiểm bằng `checkModelCached`, **không tự tải model khi chạy loạt**): mask = hình sao từ alpha map tại vị trí đã khớp (`α > 0.01`), nới 8 px, mờ mép 1 px → `inpaintCanvas` chỉ trên ô quanh logo.
   - Chưa có model: vá khuếch tán (lặp ~30 lượt trung bình 4 lân cận, chỉ trên pixel vòng viền) + nút **"Còn viền? Vá bằng AI"** mở editor Bước 2 với mask hình sao tô sẵn.
3. Tuỳ chọn mới (data-persist): **"Vá viền sót bằng AI (khi đã có model)"**, mặc định bật. Badge: *Đã xoá* / *Đã xoá + vá AI*.
4. Worker trả thêm `x, y, size, profile, residual` → lưu vào item để dựng mask và zoom.

### QA & giữ pixel gốc
- Chỉ `putImageData` đúng ô vá. Kiểm (dev): xuất PNG thì pixel ngoài ô vá khác gốc = 0 (đã đo Bước 1: đạt).
- Hint định dạng xuất: *"PNG giữ nguyên 100% pixel ngoài vùng logo; JPG/WEBP sẽ nén lại cả ảnh."*
- `compare.js`: nút **"Phóng góc logo"** (zoom 300% vào ô logo theo `x/y/size` của item).

### Tiêu chí xong
- [ ] Mẫu GargantuaX (đặc biệt `20260608-7`, `20260729-issue118`) + ảnh Gemini resize 90%/110% + nén JPG 80 → zoom 300% không còn viền.
- [ ] Ảnh không có logo vẫn *Không thấy logo*, không đổi pixel nào; ngưỡng NCC 0.35 giữ nguyên.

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

### Sửa sau review (bắt buộc trước khi merge)
1. `mask.js` `applyStep`: Undo phải ghi `imgPatches` theo **thứ tự ngược** (2 khung crop chồng nhau làm Undo không trả lại ảnh gốc ở vùng giao).
2. `mask.js` `commitInpaint`: bỏ `prevAcc/nextAcc` toàn ảnh (24MP ≈ 48 MB/bước); chỉ lưu `acc` trong khung `maskBox`.
3. `inpaint.worker.js`: không đoán thang output theo `max ≤ 1.5` (crop đen tuyền bị nhân 255 → chấm trắng); xác định 1 lần hoặc cố định `scale = 1` cho `lama_int4_int8_r4.onnx`.
4. Nên sửa: chia cụm dài (cạnh dài > 2.5× cạnh ngắn) thành nhiều khung vuông thay vì ép méo về 512; cảnh báo vùng > 2048 px; không HEAD `vendor/models` trên GitHub Pages (lỗi 404 console); Space keyup `preventDefault` + `blur()`; áp loạt bỏ qua ảnh đã *Đã xoá (tô tay)*.

---

## Bước 3 – Video Veo / Flow

### Nguyên lý
Giống bước 1, áp cho **từng khung hình**; vị trí logo cố định cả video → **1 mask / 1 vị trí cho cả clip**, chỉ xử lý ô vá quanh logo, ngoài ô vá giữ nguyên.
Thứ tự ưu tiên: (1) reverse alpha từng khung (khôi phục pixel thật, nhanh) → (2) vá viền sót bằng mask hình sao/chữ + LaMa (chỉ khi cần) → (3) chế độ nhanh nội suy khung vuông kiểu `delogo` (chỉ là tuỳ chọn, có vệt mờ).

### Tài nguyên & tham khảo (MIT)
`GargantuaX/gemini-watermark-remover`:
- `src/video/videoWatermarkCatalog.js` – vị trí: **1080p**: logo 72px, lề 108 (standard) hoặc 144 (inset); **720p**: 48px lề 72 hoặc 96 (dọc/ngang đổi tương ứng).
- `src/video/videoWatermarkDetector.js`, `veoTextWatermarkTemplates.js` (chữ "Veo" bản cũ), `videoExport.js` – port sang JS thuần trong repo này.
- Thư viện **mediabunny** (MPL-2.0) làm demux/mux MP4 + WebCodecs → copy bản ESM vào `vendor/mediabunny/`.

### Luồng xử lý (`video.worker.js`)
1. **Đọc thông tin trước** (tương đương `ffprobe`): mediabunny lấy width, height, fps, thời lượng, codec, các track audio. Giữ đúng các giá trị này ở đầu ra.
2. **Nhận diện**: lấy 12 khung rải đều (bỏ khung đầu fade-in), NCC với các ứng viên vị trí (Gemini ✦ và chữ "Veo"); chọn ứng viên điểm cao nhất. Điểm thấp → hiện khung giữa clip cho người dùng kéo khung / click tâm logo, hoặc tô mask 1 lần (editor Bước 2).
3. **Mask cố định cả clip**: hình sao/chữ từ alpha map tại vị trí đã chọn, nới 6–10 px, mờ mép 1 px. Ô vá = bbox mask + 64 px, cạnh chia hết cho 8.
4. **Xử lý theo đoạn ~32 khung** (RAM nhỏ kể cả 1080×1920 60fps): `VideoDecoder` → chỉ đọc ô vá của mỗi khung → reverse alpha (có thể WebGL shader) → nếu residual viền cao: LaMa theo lô các ô vá (WebGPU) → dán ô vá lên khung gốc → `VideoEncoder` H.264 chất lượng cao (bitrate ≥ bản gốc, tương đương `crf 16`, `yuv420p`).
5. **Chống nhấp nháy**: tinh chỉnh α từng khung (α×{0.9…1.1}), giới hạn thay đổi ±0.05 giữa 2 khung liên tiếp.
6. **Âm thanh**: copy nguyên gói audio (AAC) không mã hoá lại; giữ track phụ đề nếu có.
7. Giữ đúng số khung, FPS, thời lượng, độ phân giải.
8. Hỏng thì render lại từ file gốc, **không** xử lý chồng lên bản `-clean`.

### Giao diện
- Thanh tiến độ (khung x/y, thời gian còn lại) + nút **Huỷ**.
- **Contact sheet**: 8–12 khung rải đều cả clip, mỗi khung zoom vào góc logo, trước/sau cạnh nhau – để QA cả clip.
- Xem trước khung bất kỳ trước/sau (thanh trượt), tải `name-clean.mp4`.
- Áp cùng mask cho mọi video cùng độ phân giải (batch).
- Trình duyệt không có WebCodecs (Safari cũ) → báo "Cần Chrome/Edge/Safari 17+".
- Ghi chú: *không đụng SynthID (watermark ẩn)*.

### Tiêu chí xong
- [ ] 5 video mẫu trong `GargantuaX/.../src/assets/video-samples/` xoá sạch logo, contact sheet không thấy nhấp nháy/vệt mờ ở góc.
- [ ] Đầu ra cùng thời lượng, FPS, độ phân giải, âm thanh (byte audio giống gốc).
- [ ] Video 8 s 1080p xử lý < 30 s trên M1 (chỉ reverse alpha); có LaMa thì báo thời gian ước tính trước khi chạy.
- [ ] Huỷ giữa chừng không treo tab, giải phóng VideoFrame/decoder/encoder.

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
4. `Xoá logo: tô mask + LaMa/MI-GAN WebGPU` ✅
5. `Xoá logo: sửa undo vùng chồng, bộ nhớ mask, thang output LaMa`
6. `Xoá logo: khớp size/sub-pixel + vá viền bằng LaMa` (Bước 1b)
7. `Xoá logo: video Veo/Flow (WebCodecs + mediabunny)`
8. `Xoá logo: contact sheet + batch video`
