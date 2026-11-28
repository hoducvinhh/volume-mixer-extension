# TabSound — Per-Tab Volume Controller (MVP v0.1.0)

**TabSound** là browser extension chuẩn **Manifest V3** dành cho **Google Chrome (116+)** và **Microsoft Edge (Chromium)**, cho phép điều chỉnh âm lượng độc lập (`0%–200%`) cho từng tab trình duyệt mà không làm thay đổi âm lượng hệ thống hay các tab khác. Toàn bộ xử lý âm thanh chạy hoàn toàn cục bộ trên thiết bị người dùng, không có backend và không gửi dữ liệu duyệt web ra ngoài.

---

## Mục lục

- [Vấn đề và Giải pháp](#vấn-đề-và-giải-pháp)
- [Tính năng MVP](#tính-năng-mvp)
- [Kiến trúc kỹ thuật](#kiến-trúc-kỹ-thuật)
- [Quyền truy cập & Quyền riêng tư](#quyền-truy-cập--quyền-riêng-tư)
- [Cài đặt & Sử dụng chi tiết](#cài-đặt--sử-dụng-chi-tiết)
- [Các trạng thái giao diện](#các-trạng-thái-giao-diện)
- [Xử lý sự cố (Troubleshooting)](#xử-lý-sự-cố-troubleshooting)
- [Phát triển & Kiểm thử](#phát-triển--kiểm-thử)
- [Cấu trúc thư mục](#cấu-trúc-thư-mục)
- [Giới hạn phiên bản MVP](#giới-hạn-phiên-bản-mvp)

---

## Vấn đề và Giải pháp

Chrome và Edge chỉ hỗ trợ mute/unmute từng tab, không có thanh trượt âm lượng riêng biệt. Khi mở đồng thời nhiều nguồn âm thanh (video hướng dẫn, nhạc nền, cuộc họp Google Meet), người dùng thường phải chỉnh âm lượng chung của hệ điều hành hoặc tìm điều khiển bên trong từng trang web.

TabSound giải quyết bằng cách sử dụng `chrome.tabCapture` để thu luồng audio của tab do người dùng chủ động chọn, đưa qua **Web Audio API** (`MediaStreamAudioSourceNode -> GainNode -> AudioContext.destination`) bên trong một **Offscreen Document**, giúp đặt gain riêng từ `0.0` (`0%`) đến `2.0` (`200%`) cho từng `tabId`.

| Ví dụ Tab | Âm lượng đặt | Gain áp dụng |
|---|---:|---:|
| YouTube | `35%` | `0.35` |
| Spotify Web | `65%` | `0.65` |
| Google Meet | `100%` | `1.00` |
| Tab quảng cáo / khác | `0%` (Mute) | `0.00` |

---

## Tính năng MVP

- **Thanh trượt âm lượng `0%–200%`:** Bước chỉnh `1%`, cập nhật `GainNode` mượt bằng `AudioParam.setTargetAtTime()` để tránh tiếng click/pop, không khởi tạo lại `MediaStream`.
- **Mute / Unmute tức thì:** Khi mute, hệ thống giữ nguyên capture stream với gain `0` và lưu `lastNonZeroVolume` để khôi phục đúng mức trước đó khi unmute (mặc định `100%` nếu chưa có).
- **Presets nhanh & Reset:** Hỗ trợ đặt nhanh `0%`, `25%`, `50%`, `75%`, `100%`, `150%` và nút `Reset 100%` (không tắt capture).
- **Quản lý đồng thời nhiều tab:** Mỗi tab có một audio graph độc lập ánh xạ theo `tabId` trong một `AudioContext` duy nhất.
- **Một cửa sổ Controller duy nhất:** Bấm icon TabSound trên tab mới sẽ chuyển controller sang hiển thị tab đó (`SELECT_TAB`) thay vì mở thêm cửa sổ trùng lặp. Đóng cửa sổ controller không làm dừng âm thanh đang quản lý.
- **Tự động giải phóng tài nguyên:** Khi đóng tab (`chrome.tabs.onRemoved`) hoặc bấm `Stop control`, extension dừng mọi `MediaStreamTrack`, ngắt kết nối `AudioNode`, xóa state khỏi `chrome.storage.session` và tự đóng Offscreen Document / `AudioContext` khi không còn tab nào hoạt động.

---

## Kiến trúc kỹ thuật

```mermaid
flowchart TB
    U["Người dùng bấm icon TabSound"] --> SW["Extension Service Worker"]
    SW --> VAL["Kiểm tra tabId, URL & chế độ ẩn danh"]
    VAL --> CAP["chrome.tabCapture.getMediaStreamId()"]
    SW --> OFF_MGR["Khởi tạo / tái sử dụng Offscreen Document (USER_MEDIA)"]
    CAP --> OFF["Offscreen Document (AudioEngine)"]
    OFF_MGR --> OFF
    OFF --> GUM["navigator.mediaDevices.getUserMedia(chromeMediaSource: tab)"]
    GUM --> GRAPH["MediaStreamAudioSourceNode -> GainNode (theo tabId) -> AudioContext.destination"]
    SW --> STORE["chrome.storage.session"]
    SW --> UI["Controller Window (React UI)"]
    UI -->|"SET_VOLUME / SET_MUTE / RESET / STOP"| SW
```

### Quy ước thiết kế cốt lõi

- **Không dùng `action.default_popup`:** Extension dùng `chrome.action.onClicked` để nhận user gesture hợp lệ của `activeTab` trước khi gọi `chrome.tabCapture.getMediaStreamId()`.
- **Reason `USER_MEDIA`:** Offscreen Document dùng `reasons: ["USER_MEDIA"]` thay vì `AUDIO_PLAYBACK` để tránh bị Chrome tự đóng khi người dùng mute tab trong thời gian dài.
- **Không cập nhật UI giả định:** UI chỉ hiển thị trạng thái mới (`Active`, mức `%`, `Muted`) sau khi nhận xác nhận từ Audio Engine qua Service Worker.

---

## Quyền truy cập & Quyền riêng tư

| Quyền (`manifest.json`) | Mục đích sử dụng |
|---|---|
| `tabCapture` | Thu audio stream của tab được người dùng chủ động bật TabSound. |
| `activeTab` | Giới hạn quyền truy cập chỉ cho tab người dùng vừa bấm icon extension. |
| `offscreen` | Tạo Offscreen Document để chạy `getUserMedia` và Web Audio API trong MV3. |
| `storage` | Lưu trạng thái phiên (`tabAudioStates`, `controllerWindowId`) trong `chrome.storage.session`. |

**Cam kết quyền riêng tư:**
- Không yêu cầu `host_permissions` cho mọi website, không đọc lịch sử duyệt web, không xin quyền microphone.
- Không ghi file audio, không sử dụng telemetry/analytics và không tạo bất kỳ HTTP request nào ra ngoài.
- Không lưu `streamId`, `MediaStream`, hoặc `AudioNode` vào storage.

---

## Cài đặt & Sử dụng chi tiết

### Bước 1: Yêu cầu môi trường & Build

- **Node.js** `>= 22` (khuyến nghị Node 24) và **npm**
- **Google Chrome Desktop** phiên bản `>= 116` (hoặc **Microsoft Edge Chromium** phiên bản tương đương)

```bash
git clone https://github.com/hoducvinhh/volume-mixer-extension.git
cd volume-mixer-extension
npm install
npm run build
```

Sau khi build thành công, toàn bộ tệp extension sẵn sàng nằm trong thư mục `dist/`.

### Bước 2: Nạp Unpacked Extension vào trình duyệt

1. Mở trang quản lý tiện ích:
   - **Chrome:** truy cập `chrome://extensions`
   - **Edge:** truy cập `edge://extensions`
2. Bật công tắc **Developer mode** (Chế độ dành cho nhà phát triển).
3. Nhấn **Load unpacked** (Tải tiện ích đã giải nén) và chọn thư mục **`dist/`** trong dự án.
4. Nhấn biểu tượng mảnh ghép (Extensions) trên thanh công cụ và **Pin (Ghim)** **TabSound** để thao tác nhanh.

### Bước 3: Điều chỉnh âm lượng trên một hoặc nhiều tab

1. **Kích hoạt cho tab đầu tiên (Tab A):**
   - Mở tab đang phát âm thanh (ví dụ YouTube).
   - Bấm icon **TabSound** trên thanh công cụ trình duyệt.
   - Cửa sổ controller (`380x420`) sẽ mở ra ở trạng thái `Starting`, sau đó chuyển sang `Active` với mức mặc định `100%`.
2. **Chỉnh âm lượng:**
   - **Kéo thanh slider** từ `0%` đến `200%` hoặc dùng phím mũi tên (`Left`/`Right`/`Up`/`Down`), `Home`/`End`, `PageUp`/`PageDown` khi focus vào thanh trượt.
   - Hoặc bấm trực tiếp các **Preset**: `0%`, `25%`, `50%`, `75%`, `100%`, `150%`.
   - Lưu ý: khi kéo lên trên `100%` (tối đa `200%`), nhãn cảnh báo màu vàng xuất hiện để nhắc tín hiệu khuếch đại có thể gây méo tiếng (clipping) tùy nguồn phát.
3. **Mute / Unmute và Reset:**
   - Bấm **Mute** để đưa gain về `0%` (trạng thái chuyển sang `Muted`, nhãn nút hiển thị mức cũ ví dụ `Unmute (65%)`).
   - Bấm **Unmute** để khôi phục ngay mức âm lượng trước khi mute.
   - Bấm **Reset 100%** để đưa tab về `100%` mà không ngắt capture.
4. **Điều khiển thêm tab thứ hai (Tab B):**
   - Chuyển sang Tab B (ví dụ Spotify Web hoặc Google Meet) và bấm icon **TabSound**.
   - TabSound giữ nguyên âm lượng của Tab A, tạo pipeline độc lập cho Tab B và tự động chuyển cửa sổ controller sang hiển thị Tab B.
5. **Dừng điều khiển (`Stop control`):**
   - Bấm **Stop control** để dừng capture, đóng stream/AudioNode và trả âm thanh tab về chế độ phát mặc định của trình duyệt.
   - Hoặc chỉ cần **đóng tab**: TabSound tự dọn dẹp pipeline và dữ liệu session của tab đó.

---

## Các trạng thái giao diện

| Trạng thái | Ý nghĩa | Hành động khả dụng |
|---|---|---|
| `Starting` | Đang khởi tạo `getUserMedia` và kết nối Web Audio graph | Chờ hoàn tất khởi tạo |
| `Active` | Pipeline đang chạy và phát âm thanh bình thường | Slider, Presets, Mute, Reset 100%, Stop control |
| `Muted` | Pipeline vẫn giữ kết nối với gain = `0` | Unmute (khôi phục mức cũ), Slider, Presets, Reset, Stop |
| `Stopped` (`NOT_ENABLED`) | Đã dừng điều khiển thủ công | Bấm icon TabSound trên toolbar để bật lại, hoặc `Close` |
| `Unsupported` | Trang nội bộ trình duyệt (`chrome://`, `edge://`, Web Store) hoặc tab ẩn danh | `Close` |
| `Error` | Lỗi capture, lỗi offscreen document hoặc `AudioContext` bị suspended | `Kích hoạt lại audio` / `Retry` (nếu có thể phục hồi) hoặc `Close` |

---

## Xử lý sự cố (Troubleshooting)

| Tình huống | Nguyên nhân & Cách xử lý |
|---|---|
| Hiển thị `Unsupported` | Các trang hệ thống (`chrome://settings`, `edge://extensions`, Chrome Web Store) hoặc tab ẩn danh không được hỗ trợ capture trong MVP. |
| Thông báo không thể capture audio | Bấm **Retry** hoặc tải lại trang rồi bấm lại icon TabSound trên thanh công cụ để cấp lại user gesture `activeTab`. |
| `AudioContext` bị tạm dừng (`AUDIO_CONTEXT_SUSPENDED`) | Tương tác trực tiếp trên trang web (click/play) hoặc bấm nút **Kích hoạt lại audio** trong controller. |
| Tab không có âm thanh (`Chưa phát hiện luồng âm thanh`) | Trang hiện tại chưa phát media track tại thời điểm capture; hãy bật play video/audio trên trang. |
| Nội dung DRM không điều chỉnh được | Một số luồng phát bảo vệ bản quyền ở cấp trình duyệt/OS có thể hạn chế hoặc từ chối capture. |

---

## Phát triển & Kiểm thử

```bash
# Chạy Vite watch build khi phát triển
npm run dev

# Kiểm tra TypeScript strict mode
npm run typecheck

# Chạy toàn bộ Unit & Integration tests (Vitest)
npm test

# Build bản production vào dist/
npm run build
```

Bộ test tự động bao gồm:
- **Unit tests (`src/tests/unit/`):** Chuyển đổi gain (`0–200%`), từ chối/clamp giá trị ngoài biên, logic nhớ `lastNonZeroVolume`, state transitions, URL/message validators, và UI tests bằng React Testing Library.
- **Integration tests (`src/tests/integration/`):** Kiểm chứng `AudioEngine` (cô lập nhiều tab, cleanup khi lỗi/đóng tab, đóng `AudioContext` khi rỗi) và luồng `CaptureManager` / `SessionStore` / `reconcileSessionOnStartup` với mock Chrome & Web Audio APIs.

---

## Cấu trúc thư mục

```text
volume-mixer-extension/
├─ public/
│  ├─ manifest.json               # Chrome Extension Manifest V3
│  └─ icons/                      # Icon extension (16, 32, 48, 128 px)
├─ src/
│  ├─ background/
│  │  ├─ service-worker.ts        # Entrypoint lắng nghe action.onClicked & runtime messages
│  │  ├─ capture-manager.ts       # Điều phối tabCapture, validation và command routing
│  │  ├─ offscreen-manager.ts     # Quản lý vòng đời singleton Offscreen Document
│  │  ├─ controller-window-manager.ts # Mở & tái sử dụng cửa sổ controller
│  │  ├─ session-store.ts         # Wrapper an toàn cho chrome.storage.session
│  │  └─ tab-lifecycle.ts         # Xử lý tabs.onRemoved, onUpdated, đối soát startup
│  ├─ offscreen/
│  │  ├─ offscreen.html
│  │  ├─ offscreen.ts             # Router nhận lệnh audio từ Service Worker
│  │  ├─ audio-engine.ts          # Quản lý AudioContext và registry theo tabId
│  │  └─ audio-pipeline.ts        # MediaStreamAudioSourceNode -> GainNode -> destination
│  ├─ controller/
│  │  ├─ index.html
│  │  ├─ main.tsx
│  │  ├─ App.tsx
│  │  ├─ hooks/useTabController.ts
│  │  ├─ components/              # TabHeader, StatusBadge, VolumeSlider, Presets, Mute, Error
│  │  └─ styles/app.css
│  ├─ shared/                     # Types, constants, errors, messages, validators, volume
│  └─ tests/                      # Unit tests, integration tests và Web Audio mocks
├─ package.json
├─ tsconfig.json
├─ vite.config.ts
└─ vitest.config.ts
```

---

## Giới hạn phiên bản MVP

- Chưa hỗ trợ tab ẩn danh (`incognito`).
- Không điều khiển âm lượng ở cấp hệ điều hành Windows/macOS hoặc từng ứng dụng ngoài trình duyệt.
- Không tách riêng âm lượng cho từng thẻ `<video>`/`<audio>` bên trong cùng một tab.
- Trạng thái âm lượng chỉ lưu theo phiên trình duyệt (`chrome.storage.session`), không tự động khôi phục capture sau khi tắt hoàn toàn trình duyệt.
- Microsoft Edge hoạt động trên cùng kiến trúc Chromium MV3 nhưng cần kiểm thử thực tế trước khi công bố hỗ trợ chính thức.
