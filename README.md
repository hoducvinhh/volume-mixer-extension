# TabSound — Per-Tab Volume Controller (v0.2.0)

**TabSound** là browser extension chuẩn **Manifest V3** dành cho **Google Chrome (116+)** và **Microsoft Edge (Chromium)**, hiển thị toàn bộ các tab có thể phát âm thanh trên trình duyệt ngay trong **1 popup duy nhất gắn dưới icon extension**, giúp bạn điều chỉnh âm lượng độc lập (`0%–200%`) cho từng tab mà không ảnh hưởng âm lượng hệ thống.

---

## Mục lục

- [Vấn đề và Giải pháp](#vấn-đề-và-giải-pháp)
- [Tính năng chính](#tính-năng-chính)
- [Kiến trúc kỹ thuật](#kiến-trúc-kỹ-thuật)
- [Quyền truy cập & Quyền riêng tư](#quyền-truy-cập--quyền-riêng-tư)
- [Cài đặt & Sử dụng chi tiết](#cài-đặt--sử-dụng-chi-tiết)
- [Các trạng thái giao diện](#các-trạng-thái-giao-diện)
- [Xử lý sự cố (Troubleshooting)](#xử-lý-sự-cố-troubleshooting)
- [Phát triển & Kiểm thử](#phát-triển--kiểm-thử)
- [Cấu trúc thư mục](#cấu-trúc-thư-mục)
- [Giới hạn phiên bản hiện tại](#giới-hạn-phiên-bản-hiện-tại)

---

## Vấn đề và Giải pháp

Chrome và Edge chỉ hỗ trợ mute/unmute từng tab, không có thanh trượt âm lượng riêng biệt. Khi mở đồng thời nhiều tab (YouTube, Spotify Web, Google Meet, lớp học online), người dùng phải chỉnh âm lượng chung của hệ điều hành hoặc tìm nút âm lượng trên từng trang web.

TabSound thu luồng audio qua `chrome.tabCapture` và đưa qua **Web Audio API** (`MediaStreamAudioSourceNode -> GainNode -> AudioContext.destination`) bên trong một **Offscreen Document**, giúp đặt gain riêng từ `0.0` (`0%`) đến `2.0` (`200%`) cho từng `tabId`.

| Ví dụ Tab | Âm lượng đặt | Gain áp dụng |
|---|---:|---:|
| YouTube | `35%` | `0.35` |
| Spotify Web | `65%` | `0.65` |
| Google Meet | `100%` | `1.00` |
| Tab quảng cáo / khác | `0%` (Mute) | `0.00` |

---

## Tính năng chính

- **Hiển thị toàn bộ tab có thể phát âm thanh trong 1 popup:** Liệt kê tất cả tab web hợp lệ đang mở trên trình duyệt (`http://`, `https://`, `file://`), tự động đưa các tab **đang chỉnh** và **đang phát âm thanh** lên đầu danh sách, kèm bộ lọc nhanh `Tất cả tab` / `Đang phát & chỉnh`.
- **Thanh trượt âm lượng `0%–200%` cho từng tab:** Bước chỉnh `1%`, cập nhật `GainNode` mượt bằng `AudioParam.setTargetAtTime()` để tránh tiếng click/pop, không khởi tạo lại `MediaStream`.
- **Mute / Unmute, Presets & Reset độc lập:** Đặt nhanh `0%`, `25%`, `50%`, `75%`, `100%`, `150%`, giữ nguyên `lastNonZeroVolume` khi mute, `Reset` về `100%` hoặc `Stop` cho từng tab riêng lẻ.
- **Tự động bật cho tab hiện tại đang phát âm thanh:** Khi bạn mở popup trên một tab đang phát tiếng và chưa được quản lý, TabSound tự khởi tạo điều khiển ngay mà không cần thêm thao tác.
- **Đóng popup không làm mất âm lượng:** Offscreen Document (`USER_MEDIA`) giữ mọi pipeline hoạt động liên tục trong suốt phiên làm việc; mở lại popup từ bất kỳ tab nào vẫn chỉnh được tất cả tab đang quản lý.
- **Tự động giải phóng tài nguyên:** Khi đóng tab (`chrome.tabs.onRemoved`) hoặc bấm `Stop`, extension dừng `MediaStreamTrack`, ngắt `AudioNode`, xóa `chrome.storage.session` và tự đóng Offscreen Document / `AudioContext` khi không còn tab nào hoạt động.

---

## Kiến trúc kỹ thuật

```mermaid
flowchart TB
    U["Người dùng bấm icon TabSound"] --> POP["Toolbar Popup (controller/index.html)"]
    POP --> Q["chrome.tabs.query({}) lọc các tab web hợp lệ"]
    POP --> CAP["chrome.tabCapture.getMediaStreamId()"]
    CAP --> SW["Extension Service Worker"]
    SW --> OFF_MGR["Offscreen Document singleton (USER_MEDIA)"]
    OFF_MGR --> OFF["Offscreen Document (AudioEngine)"]
    OFF --> GUM["navigator.mediaDevices.getUserMedia(chromeMediaSource: tab)"]
    GUM --> GRAPH["MediaStreamAudioSourceNode -> GainNode (theo tabId) -> AudioContext.destination"]
    SW --> STORE["chrome.storage.session"]
    POP -->|"GET_ALL_TAB_STATES / SET_VOLUME / SET_MUTE / RESET / STOP"| SW
```

---

## Quyền truy cập & Quyền riêng tư

| Quyền (`manifest.json`) | Mục đích sử dụng |
|---|---|
| `tabCapture` | Thu audio stream của tab được người dùng bật điều khiển. |
| `activeTab` | Cấp quyền capture an toàn cho tab người dùng đang mở khi bấm icon extension. |
| `tabs` | Lấy danh sách toàn bộ tab đang mở, tiêu đề, favicon và trạng thái phát âm thanh (`audible`) để hiển thị trong popup mixer. |
| `offscreen` | Tạo Offscreen Document để chạy `getUserMedia` và Web Audio API trong MV3. |
| `storage` | Lưu trạng thái phiên (`tabAudioStates`) trong `chrome.storage.session`. |

**Cam kết quyền riêng tư:**
- Không yêu cầu `host_permissions` (`<all_urls>`), không đọc nội dung trang web, không xin quyền microphone.
- Không ghi file audio, không dùng telemetry/analytics và không tạo bất kỳ HTTP request nào ra ngoài.
- Không lưu `streamId`, `MediaStream`, hoặc `AudioNode` vào storage.

---

## Cài đặt & Sử dụng chi tiết

### Bước 1: Build từ mã nguồn

- **Node.js** `>= 22` (khuyến nghị Node 24) và **npm**
- **Google Chrome Desktop** phiên bản `>= 116` (hoặc **Microsoft Edge Chromium**)

```bash
git clone https://github.com/hoducvinhh/volume-mixer-extension.git
cd volume-mixer-extension
npm install
npm run build
```

### Bước 2: Nạp Unpacked Extension vào trình duyệt

1. Mở `chrome://extensions` (Chrome) hoặc `edge://extensions` (Edge).
2. Bật **Developer mode** (Chế độ dành cho nhà phát triển).
3. Nhấn **Load unpacked** và chọn thư mục **`dist/`** trong dự án.
4. Ghim (**Pin**) icon **TabSound** lên thanh công cụ trình duyệt.

### Bước 3: Sử dụng bảng điều khiển đa tab

1. **Mở popup TabSound:** Bấm icon **TabSound** trên thanh công cụ — popup hiện ngay toàn bộ các tab web có thể phát âm thanh đang mở trên trình duyệt.
2. **Nếu tab hiện tại đang phát âm thanh:** TabSound tự bật điều khiển luôn cho tab đó và hiển thị thanh trượt ở `100%`.
3. **Bật thêm tab khác:**
   - Nếu tab đó đã được cấp quyền capture trong phiên, bấm **Bật điều khiển** ngay trên dòng của tab đó.
   - Nếu đó là tab nền chưa từng bấm TabSound lần nào và Chrome yêu cầu user gesture trực tiếp theo quy tắc `activeTab`, popup sẽ hiện nút **Chuyển tới tab để bật** — bấm nút đó để nhảy sang tab tương ứng rồi bấm icon TabSound một lần để kích hoạt.
4. **Chỉnh âm lượng từng tab:**
   - Kéo slider `0%–200%` (hoặc bấm các preset `0%`, `25%`, `50%`, `75%`, `100%`, `150%`).
   - Bấm icon loa bên trái thanh trượt để **Mute/Unmute** (giữ nguyên mức cũ để khôi phục).
   - Bấm **Reset** để đưa về `100%`, hoặc **Stop** để ngắt capture và trả tab về âm lượng mặc định của trình duyệt.
5. **Lọc danh sách nhanh:** Chuyển giữa tab **Tất cả tab** và **Đang phát & chỉnh** ở đầu popup.

---

## Các trạng thái giao diện

| Trạng thái | Ý nghĩa | Hành động khả dụng |
|---|---|---|
| `Chưa bật` (`NOT_ENABLED`) | Tab web hợp lệ sẵn sàng để bật điều khiển | `Bật điều khiển` |
| `Starting` | Đang khởi tạo `getUserMedia` và kết nối Web Audio graph | Chờ hoàn tất |
| `Active` | Pipeline đang chạy bình thường | Slider `0–200%`, Presets, Mute, Reset, Stop |
| `Muted` | Pipeline vẫn hoạt động ở gain = `0` | Unmute (khôi phục mức cũ), Slider, Presets, Reset, Stop |
| `Error` | Lỗi capture, `AudioContext` suspended, hoặc tab nền cần bấm icon trực tiếp | `Chuyển tới tab để bật` / `Kích hoạt lại audio` / `Thử lại` / `Đóng lỗi` |

---

## Xử lý sự cố (Troubleshooting)

| Tình huống | Nguyên nhân & Cách xử lý |
|---|---|
| Không thấy trang `chrome://settings` hay tab ẩn danh | Các trang hệ thống trình duyệt (`chrome://`, `edge://`, Web Store) và tab ẩn danh bị trình duyệt chặn capture nên không đưa vào danh sách điều khiển. |
| Tab nền báo cần chuyển tab để bật | Do cơ chế bảo mật `activeTab` của Chrome MV3, một tab chưa từng được bấm icon TabSound cần bạn mở tab đó và bấm icon TabSound một lần; bấm nút **Chuyển tới tab để bật** để nhảy nhanh tới tab đó. |
| `AudioContext` bị tạm dừng (`AUDIO_CONTEXT_SUSPENDED`) | Tương tác trực tiếp trên trang web (click/play) hoặc bấm **Kích hoạt lại audio** ngay trên dòng tab bị lỗi. |
| Tab báo `Chưa phát hiện luồng âm thanh` | Tab tại thời điểm capture chưa phát track âm thanh; hãy bấm play video/nhạc trên trang đó. |
| Nội dung DRM không điều chỉnh được | Một số luồng phát bảo vệ bản quyền cấp trình duyệt/OS có thể hạn chế capture. |

---

## Phát triển & Kiểm thử

```bash
npm run dev        # Vite watch build khi phát triển
npm run typecheck  # Kiểm tra TypeScript strict mode
npm test           # Chạy toàn bộ Unit & Integration tests (Vitest)
npm run build      # Build bản production vào dist/
```

---

## Cấu trúc thư mục

```text
volume-mixer-extension/
├─ public/
│  ├─ manifest.json               # Chrome Extension Manifest V3 (action.default_popup + tabs)
│  └─ icons/                      # Icon extension (16, 32, 48, 128 px)
├─ src/
│  ├─ background/
│  │  ├─ service-worker.ts        # Entrypoint lắng nghe runtime messages & lifecycle
│  │  ├─ capture-manager.ts       # Điều phối pipeline capture, storage và command routing
│  │  ├─ offscreen-manager.ts     # Quản lý vòng đời singleton Offscreen Document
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
│  │  ├─ App.tsx                  # Header lọc tab & danh sách mixer đa tab
│  │  ├─ hooks/useTabController.ts
│  │  ├─ components/              # TabMixerItem, StatusBadge
│  │  └─ styles/app.css
│  ├─ shared/                     # Types, constants, errors, messages, validators, volume
│  └─ tests/                      # Unit tests, integration tests và Web Audio mocks
├─ package.json
├─ tsconfig.json
├─ vite.config.ts
└─ vitest.config.ts
```

---

## Giới hạn phiên bản hiện tại

- Chưa hỗ trợ tab ẩn danh (`incognito`).
- Không điều khiển âm lượng ở cấp hệ điều hành Windows/macOS hoặc ứng dụng ngoài trình duyệt.
- Không tách riêng âm lượng cho từng thẻ `<video>`/`<audio>` bên trong cùng một tab.
- Theo chính sách `activeTab` của Chrome MV3, mỗi tab mới chưa từng kích hoạt TabSound cần có tương tác bấm icon TabSound khi đang ở tab đó một lần đầu tiên; sau đó bạn có thể chỉnh âm lượng tab đó từ bất kỳ tab nào khác trong popup.
- Trạng thái âm lượng chỉ lưu theo phiên trình duyệt (`chrome.storage.session`).
