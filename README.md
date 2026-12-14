# MD Studio – chuyển HEIC, DNG, nén ảnh & xoá logo ảnh/video

Web tool chạy **100% trên máy bạn**: ảnh & video không bị tải lên đâu cả, dùng được **không cần Internet**.

## Cách mở

### Cách 1 – Link web (khuyên dùng)

👉 **https://app.noithatminhduc.com**

Ảnh và video vẫn được xử lý ngay trên máy bạn, không tải lên server nào. Trong Safari có thể chọn *File → Add to Dock* để mở như một app.

Bật link (chỉ làm 1 lần): repo trên GitHub → **Settings → Pages** → *Source*: **Deploy from a branch** → chọn nhánh **main**, thư mục **/ (root)** → **Save**. Đợi 1–2 phút là link chạy.
Lưu ý: repo **private** cần gói GitHub Pro mới bật được Pages; nếu không, để repo public (code tool không chứa thông tin cá nhân).

#### Tên miền riêng
File `CNAME` trong repo khai báo tên miền `app.noithatminhduc.com`. Cần thêm ở nơi quản lý DNS của `noithatminhduc.com`:

| Loại | Tên/Host | Giá trị |
|---|---|---|
| CNAME | `app` | `hvquang1012.github.io` |

Sau đó vào **Settings → Pages**: đợi *DNS check successful* rồi tick **Enforce HTTPS**. Nếu dùng Cloudflare, để bản ghi ở chế độ **DNS only** (mây xám). Link cũ `hvquang1012.github.io/heic-jpg` tự chuyển sang tên miền mới.

### Cách 2 – Chạy offline bằng `start.command`

1. Tải repo về (`git clone` hoặc *Code → Download ZIP* rồi giải nén).
2. **Lần đầu**, macOS sẽ chặn file vì không có chữ ký Apple (*"start.command" Not Opened*). Chọn 1 trong các cách:
   - Mở **Terminal**, gõ `bash ` (có dấu cách), kéo file `start.command` vào cửa sổ Terminal rồi nhấn Enter; **hoặc**
   - Gỡ chặn cho cả thư mục: `xattr -dr com.apple.quarantine ~/Downloads/heic-jpg` (sửa đường dẫn cho đúng) rồi double-click lại; **hoặc**
   - Double-click → **Done** → *System Settings → Privacy & Security* → kéo xuống, bấm **Open Anyway**.
3. Từ lần sau chỉ cần double-click **`start.command`** → trình duyệt tự mở `http://localhost:8765`.
4. Dùng xong thì đóng cửa sổ Terminal để tắt.

> Không mở `index.html` trực tiếp (double-click): trình duyệt chặn WebAssembly khi chạy qua `file://`.

Dùng tốt nhất trên **Safari** (đọc HEIC trực tiếp, rất nhanh); Chrome/Firefox dùng libheif (WASM) với màu chính xác.

Lần đầu mở trang sẽ **tự tải lại 1 lần**: `coi-serviceworker.js` bật *cross-origin isolation* (GitHub Pages không tự đặt được header COOP/COEP) – cần cho giải mã RAW của DNG.

## Tính năng

### Tab “Chuyển đổi”
| Tính năng | Chi tiết |
|---|---|
| Đầu vào | HEIC, HEIF, **DNG** (RAW), JPG, PNG, WEBP – chọn file, chọn **cả thư mục**, hoặc kéo thả |
| Đầu ra | **JPG / PNG / WEBP**, tải từng ảnh, **ZIP** (giữ nguyên cấu trúc thư mục), **PDF gộp** (vừa khít ảnh hoặc A4) |
| Chất lượng | 40–100, hoặc **nén thêm** Thông minh / Nhẹ / Mạnh |
| Kích thước | Giữ nguyên, cạnh dài 2048/1600/1080 px, tuỳ chỉnh px hoặc % (thu nhỏ nhiều bước để giữ nét) |
| DNG | Dùng ảnh JPEG nhúng trong file nếu đủ độ phân giải (nhanh, màu giống máy chụp/iPhone); nếu không thì giải mã RAW bằng **LibRaw** (WASM). Nếu không giải mã được (vd. DNG nén JPEG-XL) thì dùng ảnh xem trước lớn nhất và ghi chú kích thước |
| Xoay | 90° phải, 180°, 90° trái |
| Giao diện | Nút ☾/☀ ở góc trên chuyển sáng/tối (mặc định theo macOS), được ghi nhớ |
| Watermark | Logo Minh Đức (xanh / trắng / tự động theo nền), **logo riêng tải lên** (PNG/SVG/JPG/WEBP, được lưu trên máy cho lần sau) hoặc chữ; 5 vị trí có sẵn hoặc **kéo thả trên ảnh xem trước**, kích thước theo % chiều rộng ảnh, độ đậm |
| Đổi tên hàng loạt | **Mẫu có sẵn chuẩn SEO**: Khảo sát thi công nội thất / Thi công nội thất / Thiết kế nội thất + ô *Tên dự án / địa điểm* → vd. `thi-cong-noi-that-can-ho-vinhomes-minh-duc-001.jpg`. Mẫu `{duan}` `{ten}` `{stt}` `{ngay}` `{ngaychup}` `{rong}x{cao}`, số bắt đầu, số chữ số (001), bỏ dấu tiếng Việt, chữ thường, khoảng trắng → `-`; **xem trước tên mới**; tự thêm `-1`, `-2` nếu trùng |
| Bảo mật | EXIF & vị trí GPS luôn được xoá |
| Tốc độ | Xử lý 3 ảnh song song, nén chạy trong Web Worker (giao diện không bị đơ) |

### Tab “Nén ảnh” (kiểu TinyJPG / TinyPNG)
| Định dạng | Cách nén |
|---|---|
| JPG | **MozJPEG** – nhỏ hơn encoder thường ~20–30% ở cùng chất lượng |
| PNG | **Lượng tử hoá màu** (256/128 màu + dithering, như TinyPNG) + **OxiPNG** |
| WEBP | **libwebp** |
| HEIC, DNG | Nén thành JPG |

**Chế độ Thông minh**: thử nhiều mức chất lượng trên vùng giữa ảnh (độ phân giải gốc) và chọn mức thấp nhất vẫn đạt **SSIM ≥ 0.985** so với ảnh gốc → dung lượng nhỏ mà mắt thường không thấy khác. Mức **Nhẹ** (SSIM ≥ 0.993), **Mạnh** (≥ 0.97), **Tuỳ chỉnh** (tự chọn chất lượng).

- Hiện dung lượng trước/sau, % tiết kiệm, mức chất lượng đã chọn.
- Nút **So sánh**: kéo thanh trượt để xem ảnh gốc và ảnh nén cạnh nhau.
- Nếu bản nén không nhỏ hơn thì giữ nguyên file gốc.

### Tab “Xoá logo” (Ảnh & Video Veo/Flow – Gemini ✦ tự động & Tô tay AI)
- **Tự động (Gemini ✦ – mặc định)**: tự nhận diện và xoá logo spark ✦ góc phải dưới trên ảnh Gemini (cả bản **V2 / 3.5+** lẫn bản **V1 cũ**) bằng *reverse alpha blending* (khôi phục điểm ảnh gốc, không cần tô tay). Dùng điểm tương quan **NCC** (ngưỡng 0.35) để tự bỏ qua ảnh không phải Gemini (ảnh iPhone, JPG thường không bị thay đổi); có chọn tay phiên bản V2/V1, nút **Ép xoá** và tuỳ chọn **Làm mịn viền** (mặc định bật).
- **Khớp tinh & vá viền sót (ảnh đã resize/nén lại)**: tự khớp tinh kích thước (`s−3…s+3`) và lệch nửa pixel (`±0.5 px`) theo tương quan cạnh `|∇α|` của logo, tự hạ `gain` nếu ruột sao bị xoá quá tối. Khi đã có model LaMa (local hoặc Cache Storage, không tự tải khi chạy loạt) và bật **Vá viền sót bằng AI**, công cụ tự vá **dải cạnh** (`0.01 < α < 0.35`, nới 3 px, mờ mép 1 px – giữ nguyên phần ruột đã khôi phục bằng reverse alpha, nhãn *Đã xoá + vá AI*); nếu chưa có model mà phát hiện còn viền thì giữ nguyên ảnh reverse alpha (không làm nhoè) và hiện nút **Còn viền? Vá bằng AI** mở editor với mask dải cạnh tô sẵn.
- **So sánh & giữ pixel gốc**: xuất **PNG** (mặc định) giữ nguyên 100% pixel ngoài vùng logo; **JPG 95** (MozJPEG) / **WEBP** (libwebp) sẽ nén lại cả ảnh. Hộp thoại **So sánh** có nút **Phóng góc logo** (zoom 300% vào vị trí logo) để kiểm tra viền. Luôn bấm **So sánh** kiểm tra kết quả trước khi dùng.
- **Tô tay (AI inpainting – LaMa 512×512)**: bấm nút **Tô tay** ở từng dòng ảnh để xoá logo/chữ bất kỳ bằng AI chạy hoàn toàn trên máy (ưu tiên **WebGPU**, tự rơi về **CPU / WASM** nếu trình duyệt chưa hỗ trợ). Hỗ trợ cọ chỉnh cỡ (phím `[` `]`), tẩy, Hoàn tác / Làm lại (`⌘/Ctrl+Z`, `⇧⌘/Ctrl+Z`), phóng to/kéo (`Space` + kéo, cuộn chuột / pinch), nút nhanh **Chọn góc phải dưới**. Chỉ thay đổi điểm ảnh bên trong vùng tô (feather 4 px), phần ngoài mask giữ nguyên 100%.
- **Áp mask cho cả loạt**: sau khi tô & áp dụng cho 1 ảnh, mask được lưu theo % kích thước để bấm **Áp mask cho cả loạt** xử lý tuần tự mọi ảnh cùng kích thước trong danh sách.
- **Model AI & chạy offline hoàn toàn**: lần đầu bấm *Xoá vùng tô*, trình duyệt sẽ hỏi xác nhận tải 1 lần model LaMa (`lama_int4_int8_r4.onnx`, ~37 MB) từ Hugging Face rồi lưu vào Cache Storage để các lần sau dùng offline. Nếu muốn chạy 100% offline ngay từ lần đầu qua `start.command`, tải sẵn file model vào `vendor/models/`:
  ```bash
  mkdir -p vendor/models
  curl -L -o vendor/models/lama_int4_int8_r4.onnx https://huggingface.co/othytenk/lama-int4-int8/resolve/main/lama_int4_int8_r4.onnx
  ```
- **Video Veo / Flow (`.mp4`, `.mov`, `.webm` – reverse alpha trên YUV bằng WebCodecs + mediabunny)**: kéo thả hoặc chọn video (hoặc cả thư mục) ngay trong tab **Xoá logo**; tuân theo công tắc **⚡ Tự chạy** hoặc nút **Bắt đầu** / **Chạy lại** theo hàng đợi tuần tự. Tự nhận diện vị trí & kích thước logo Gemini ✦ cố định cho cả clip bằng trung vị NCC qua 12 khung rải đều (bỏ 0.5 s đầu) theo bảng vị trí Veo/Flow (1080p, 720p, tự scale theo cạnh ngắn) + quét tinh cỡ `0.8–1.25×` theo gradient-NCC và tự hạ `gain` khi logo tối; điểm `< 0.35` tự bỏ qua (*Không thấy logo Gemini*). Vá *reverse alpha* (+ tuỳ chọn **Làm mịn viền**) trực tiếp trên mặt phẳng YUV (`NV12` / `I420`) chỉ trong ô vá (`bbox logo + 32 px`) theo đúng không gian màu nguồn (**BT.709**, **BT.601**, full/limited range, hoặc giữ nguyên không gắn thẻ màu nếu bản gốc untagged) – ngoài ô vá giữ nguyên byte YUV gốc, không lệch màu; định dạng 10-bit/RGBA tự fallback qua `RGBA → I420` BT.709 và báo trên thẻ; nguồn HDR (`PQ` / `HLG`) có cảnh báo rõ. Mã hoá **MP4 H.264 (AVC)** giữ đúng độ phân giải, FPS, thời lượng từng khung, bitrate ≥ bản gốc (tối thiểu 12 Mbps cho 1080p, keyframe mỗi 2 s). Bảo toàn đa luồng âm thanh: copy nguyên gói audio khi tương thích MP4 (AAC, MP3, Opus, FLAC…) hoặc tự chuyển mã sang AAC/Opus với codec không mux trực tiếp được (như Vorbis trong WebM); cảnh báo rõ nếu có luồng không giữ được. Xử lý streaming theo lô (~32 khung) trong Web Worker nên không phình RAM, có thanh tiến độ `khung x/y – còn ~N s`, nút **Huỷ** tức thì, nhịp tim 5 s + **watchdog 30 s** chống treo. Xong hiện thẻ `<video>` xem trước bản sạch, **contact sheet 8 mốc trước/sau zoom 3×** góc logo và nút tải `name-clean.mp4` (luôn render từ file gốc, không ghi đè). Yêu cầu Chrome/Edge hoặc Safari 17+ có WebCodecs.
- Ảnh xuất **PNG** (mặc định), **JPG 95** (MozJPEG) hoặc **WEBP** (libwebp), tải lẻ hoặc **Tải tất cả (ZIP)**; video tải lẻ `.mp4` – tất cả đều thêm hậu tố `-clean`.
- Xử lý chạy trong Web Worker; EXIF & GPS luôn bị xoá. *Chỉ dùng cho ảnh/video bạn tự tạo hoặc có quyền; công cụ chỉ xoá logo hiển thị, không xoá SynthID.*

Tuỳ chọn được ghi nhớ cho lần mở sau.

## Cấu trúc

```
index.html                  giao diện (3 tab)
styles.css                  giao diện sáng/tối theo macOS
js/main.js                  khởi tạo giao diện, lưu tuỳ chọn, nối module
js/workspace.js             danh sách ảnh, hàng đợi song song
js/pipeline.js              giải mã HEIC/DNG → xoay → resize → watermark → mã hoá; pool Web Worker
js/heic.worker.js           giải mã HEIC bằng libheif (WASM)
js/dng.js                   đọc DNG: ảnh JPEG nhúng hoặc giải mã RAW bằng LibRaw (WASM)
js/codec.worker.js          MozJPEG / OxiPNG / libwebp / lượng tử hoá, tìm chất lượng theo SSIM
js/ssim.js                  tính SSIM
js/rename.js                đổi tên hàng loạt
js/compare.js               hộp thoại so sánh trước / sau
js/export.js                xuất ZIP và PDF gộp
js/unmark/ui.js             tab Xoá logo: nhận file, hàng đợi, toolbar & điều phối ảnh/video
js/unmark/image-job.js      chạy pipeline xoá logo Gemini + vá viền AI cho từng ảnh
js/unmark/gemini.js         nhận diện NCC, vị trí V1/V2, reverse alpha blending, làm mịn viền
js/unmark/refine.js         khớp tinh size/sub-pixel theo cạnh |∇α|, hạ gain logo tối, mask dải cạnh AI
js/unmark/gemini.worker.js  chạy xoá logo Gemini trong Web Worker
js/unmark/editor.js         hộp thoại Tô tay: canvas ảnh + mask, cọ/tẩy, zoom/pan, phím tắt
js/unmark/mask.js           cọ/tẩy, Undo/Redo theo patch, dilate, tách cụm, feather, mask %
js/unmark/inpaint.js        cắt cụm 512×512 → Worker AI → trộn feather vùng mask, áp cả loạt
js/unmark/inpaint.worker.js chạy LaMa ONNX 512×512 bằng onnxruntime-web (WebGPU / WASM)
js/unmark/model-cache.js    tải model LaMa 1 lần có tiến độ, lưu Cache Storage, ưu tiên local
js/unmark/video-catalog.js  bảng vị trí logo Gemini ✦ trên video Veo/Flow (1080p, 720p, scale cạnh ngắn)
js/unmark/video-patch.js    vá ô logo trực tiếp trên mặt phẳng YUV (NV12/I420) theo colorSpace nguồn
js/unmark/video.worker.js   Web Worker demux/mux mediabunny + WebCodecs H.264 + copy/transcode audio
js/unmark/video.js          điều phối UI video: thẻ tiến độ, watchdog 30s, Huỷ, xem trước & contact sheet
assets/unmark/              alpha map PNG (bg_48, bg_96, bg_v2_36, bg_v2_96) + LICENSE MIT
vendor/                     thư viện đóng gói sẵn (gồm vendor/onnxruntime-web/, vendor/mediabunny/, chạy offline)
vendor/models/              (tuỳ chọn, không commit) đặt lama_int4_int8_r4.onnx để chạy offline 100%
coi-serviceworker.js        bật cross-origin isolation (cần cho LibRaw)
start.command               mở tool trên macOS
```

Thư viện (trong `vendor/`): font Plus Jakarta Sans (OFL-1.1), libheif-js 1.23.2 (LGPL-3.0, giải mã HEIC – bản gốc, không sửa), JSZip 3.10.1 (MIT), jsPDF 2.5.2 (MIT), exifr 7.1.3 (MIT), image-q 4.0.0 (MIT), @jsquash/jpeg 1.6.0, @jsquash/webp 1.5.0, @jsquash/oxipng 2.3.0, wasm-feature-detect 1.9.0 (Apache-2.0), libraw-wasm 1.6.0 (ISC; chứa LibRaw – LGPL-2.1/CDDL-1.0), onnxruntime-web 1.24.3 (MIT, gồm `ort.webgpu.min.mjs` + `ort-wasm-simd-threaded.asyncify.mjs/.wasm`, chạy AI inpainting WebGPU/WASM), mediabunny 1.66.7 (MPL-2.0, `vendor/mediabunny/mediabunny.min.mjs` + `LICENSE`, demux/mux MP4 & WebCodecs cho video), coi-serviceworker 0.1.7 (MIT, ở gốc repo).
Model AI (tải 1 lần vào Cache Storage hoặc đặt vào `vendor/models/`): **LaMa ONNX 512×512** (Apache-2.0 – Suvorov et al., bản ONNX `Carve/LaMa-ONNX` & lượng tử hoá `huggingface.co/othytenk/lama-int4-int8`).
Alpha map & thuật toán reverse alpha blending: © AllenK (Kwyshell), MIT – `github.com/allenk/GeminiWatermarkTool`; bảng kích thước tham khảo `GargantuaX/gemini-watermark-remover` (MIT, chi tiết trong `assets/unmark/LICENSE`).
`vendor/jsquash/*/encode.js|optimise.js` được sửa 1 dòng import `wasm-feature-detect` sang đường dẫn tương đối để chạy trong Worker không cần bundler; `oxipng/optimise.js` còn tắt bản đa luồng (bị treo khi trang cross-origin isolated).

## Hướng phát triển bản Premium (bán)

Khi muốn thương mại hoá như iLoveIMG/convertify4u: thêm server nhỏ + **PayOS** (QR chuyển khoản VN) với 3 gói 30 ngày 49.000đ / 1 năm 299.000đ / trọn đời 599.000đ, cấp license (JWT), bản Free giới hạn 5 ảnh/lượt, 20 ảnh/ngày, không có WEBP/PDF/nén thông minh/watermark/đổi tên, có quảng cáo.
