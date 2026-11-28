# TabSound — Per-Tab Volume Controller (v0.5.0)

**TabSound** là browser extension chuẩn **Manifest V3** dành cho **Google Chrome (116+)** và **Microsoft Edge (Chromium)**, hiển thị các tab đang có video/audio chạy hoặc tạm dừng ngay trong **1 popup duy nhất gắn dưới icon extension** — cho phép bạn **chỉnh âm lượng hai chiều đồng bộ 1:1 với thanh trượt của từng nền tảng (YouTube, Facebook, TikTok, HTML5 video/audio)** và **Pause/Play** trực tiếp cho các tab khác mà không cần chuyển sang tab đó.

---

## Mục lục

- [Vấn đề và Giải pháp](#vấn-đề-và-giải-pháp)
- [Tính năng chính](#tính-năng-chính)
- [Kiến trúc Dual-Engine](#kiến-trúc-dual-engine)
- [Quyền truy cập & Quyền riêng tư](#quyền-truy-cập--quyền-riêng-tư)
- [Cài đặt & Sử dụng chi tiết](#cài-đặt--sử-dụng-chi-tiết)
- [Các trạng thái giao diện](#các-trạng-thái-giao-diện)
- [Xử lý sự cố (Troubleshooting)](#xử-lý-sự-cố-troubleshooting)
- [Phát triển & Kiểm thử](#phát-triển--kiểm-thử)
- [Cấu trúc thư mục](#cấu-trúc-thư-mục)
- [Giới hạn phiên bản hiện tại](#giới-hạn-phiên-bản-hiện-tại)

---

## Vấn đề và Giải pháp

Chrome và Edge chỉ hỗ trợ mute/unmute từng tab, không có thanh trượt âm lượng riêng biệt. Khi mở đồng thời nhiều nguồn âm thanh (Google Meet, YouTube, Spotify Web, lớp học online), việc phải chuyển sang từng tab để chỉnh âm lượng rất bất tiện.

TabSound kết hợp **2 chế độ xử lý âm thanh tự động**:
1. **Tab đang mở hiện tại (`tabCapture` + Offscreen Document):** Thu toàn bộ luồng audio của tab qua `chrome.tabCapture.getMediaStreamId()` và điều chỉnh mượt bằng `GainNode` (`0%–200%`).
2. **Các tab nền khác (`DomAudioManager` via `chrome.scripting`):** Can thiệp trực tiếp vào các phần tử `<video>` / `<audio>` (kể cả trong Shadow DOM và tự theo dõi phần tử mới bằng `MutationObserver`), giúp bạn **kéo slider và mute/unmute bất kỳ tab nền nào ngay lập tức mà không cần chuyển sang tab đó**.

| Ví dụ Tab | Âm lượng đặt | Gain áp dụng |
|---|---:|---:|
| YouTube (tab nền) | `35%` | `0.35` |
| Spotify Web (tab nền) | `65%` | `0.65` |
| Google Meet (đang nói) | `100%` | `1.00` |
| Tab quảng cáo / khác | `0%` (Mute) | `0.00` |

---

## Tính năng chính

- **Đồng bộ hai chiều với thanh chỉnh âm của từng nền tảng:**
  - Kéo thanh trượt hoặc bấm Mute trong **TabSound** -> thanh chỉnh âm và icon loa trên **YouTube (`#movie_player`)**, **Facebook**, **TikTok** và các trình phát HTML5 đổi theo tức thì (`0%–100%`).
  - Kéo thanh trượt hoặc bấm Mute/phím tắt trực tiếp trên **YouTube / Facebook / TikTok** -> thanh trượt của **TabSound** tự cập nhật theo theo thời gian thực.
  - Mức `101%–200%` đặt nền tảng ở `100%` và khuếch đại thêm bằng Web Audio `GainNode`.
- **Điều khiển tab nền trực tiếp không cần chuyển tab:** Mở popup từ bất kỳ tab nào, kéo thanh trượt, bấm Mute hoặc **Pause/Play** ngay trên dòng của tab đang phát ở nền.
- **Điều khiển Pause / Play (Run) từng tab:** Tạm dừng hoặc phát tiếp `<video>` / `<audio>` trên từng tab ngay từ popup mà không làm mất mức âm lượng đã đặt.
- **Hiển thị toàn bộ tab có thể phát âm thanh trong 1 popup:** Liệt kê tất cả tab web hợp lệ đang mở (`http://`, `https://`, `file://`), tự động đưa tab **đang chỉnh** và **đang phát âm thanh** lên đầu, kèm bộ lọc `Tất cả tab` / `Đang phát & chỉnh`.
- **Thanh trượt âm lượng `0%–200%` cho từng tab:** Bước chỉnh `1%`, ramp mượt bằng `AudioParam.setTargetAtTime()`, giữ nguyên `lastNonZeroVolume` khi mute, có preset `[0%, 25%, 50%, 75%, 100%, 150%]`, `Reset` về `100%` và `Stop`.
- **An toàn CORS & Autoplay trên tab nền:** Mức `0%–100%` điều chỉnh qua native `HTMLMediaElement.volume` / `.muted` nên không bao giờ làm im tiếng nhầm do `AudioContext` bị suspend hay nguồn phát cross-origin; chỉ nâng cấp lên `GainNode` khi kéo `>100%` và nguồn phát hợp lệ.
- **Đóng popup không làm mất âm lượng:** Mức âm lượng đã đặt tiếp tục được giữ nguyên kể cả khi bạn đóng popup hoặc reload trang trên tab đang quản lý (`dom` mode).

---

## Kiến trúc Dual-Engine

```mermaid
flowchart TB
    U["Người dùng mở popup TabSound"] --> POP["Toolbar Popup (controller/index.html)"]
    POP --> Q["chrome.tabs.query({}) lọc các tab web hợp lệ"]
    POP -->|"Tab hiện tại đang phát"| CAP["chrome.tabCapture -> Offscreen AudioEngine (0-200%)"]
    POP -->|"Tab nền (không cần chuyển tab)"| DOM["Service Worker -> DomAudioManager (chrome.scripting)"]
    DOM --> EL["HTMLMediaElement volume/muted (0-100%) + Web Audio GainNode (>100% nếu CORS-safe)"]
    SW["Extension Service Worker"] --> STORE["chrome.storage.session"]
```

---

## Quyền truy cập & Quyền riêng tư

| Quyền (`manifest.json`) | Mục đích sử dụng |
|---|---|
| `tabCapture` | Thu audio stream cho tab hiện tại ở mức toàn trang (`0–200%`). |
| `activeTab` | Cấp quyền capture cho tab đang mở khi bấm icon extension. |
| `tabs` | Lấy danh sách toàn bộ tab đang mở, tiêu đề, favicon, trạng thái `audible` và hỗ trợ mute tab nền. |
| `scripting` + `host_permissions` (`http://*/*`, `https://*/*`) | Điều khiển âm lượng trực tiếp các phần tử media trên các tab nền mà không bắt bạn chuyển tab. |
| `offscreen` | Tạo Offscreen Document xử lý Web Audio API trong MV3. |
| `storage` | Lưu trạng thái phiên (`tabAudioStates`) trong `chrome.storage.session`. |

**Cam kết quyền riêng tư:**
- Xử lý **100% cục bộ** trên trình duyệt, không thu thập dữ liệu duyệt web, không ghi audio, không telemetry và không gọi mạng ra ngoài.

---

## Cài đặt & Sử dụng chi tiết

### Bước 1: Build từ mã nguồn

```bash
git clone https://github.com/hoducvinhh/volume-mixer-extension.git
cd volume-mixer-extension
npm install
npm run build
```

### Bước 2: Nạp Unpacked Extension vào Chrome / Edge

1. Mở `chrome://extensions` (Chrome) hoặc `edge://extensions` (Edge).
2. Bật **Developer mode**.
3. Nhấn **Load unpacked** và chọn thư mục **`dist/`** (nếu đã cài bản cũ, chỉ cần bấm nút **Reload** hình mũi tên xoay tròn).
4. Ghim (**Pin**) icon **TabSound** lên thanh công cụ.

### Bước 3: Sử dụng bảng điều khiển đa tab

1. Bấm icon **TabSound** ở bất kỳ tab nào — popup xổ xuống hiển thị danh sách tất cả các tab web đang mở.
2. Kéo thẳng **thanh trượt `0%–200%`** hoặc bấm **Mute** trên **bất kỳ tab nào** trong danh sách (kể cả các tab nền đang phát YouTube, Google Meet, Spotify...) mà không cần chuyển sang tab đó.
3. Dùng các nút preset `0%`, `25%`, `50%`, `75%`, `100%`, `150%`, `Reset` (về `100%`) hoặc `Stop` (trả âm lượng về mặc định của trang).

---

## Các trạng thái giao diện

| Trạng thái | Ý nghĩa | Hành động khả dụng |
|---|---|---|
| `Sẵn sàng` (`NOT_ENABLED`) | Tab web hợp lệ có thanh trượt sẵn | Kéo slider hoặc bấm Mute để chỉnh ngay |
| `Starting` | Đang khởi tạo `tabCapture` | Chờ hoàn tất |
| `Active` | Đang điều chỉnh âm lượng (`tabCapture` hoặc `dom`) | Slider `0–200%`, Presets, Mute, Reset, Stop |
| `Muted` | Đang tắt tiếng (`0%`), giữ mức cũ | Unmute, Slider, Presets, Reset, Stop |
| `Error` | Lỗi hiếm gặp (tab chỉ dùng raw Web Audio không qua thẻ `<video>`/`<audio>`, hoặc `AudioContext` suspended) | `Mute tab` / `Mở tab để TabCapture` / `Kích hoạt lại audio` |

---

## Xử lý sự cố (Troubleshooting)

| Tình huống | Nguyên nhân & Cách xử lý |
|---|---|
| Tab nền bị giới hạn tối đa `100%` | Một số nguồn phát cross-origin chặn Web Audio `GainNode` hoặc `AudioContext` của tab nền chưa có tương tác; mức `0–100%` và `Mute` vẫn hoạt động bình thường. Nếu cần boost `>100%`, bấm icon TabSound khi đang ở tab đó để dùng `tabCapture`. |
| Tab báo `Chưa phát hiện thẻ video/audio chuẩn` | Tab nền dùng raw Web Audio (ví dụ game web không dùng thẻ `<video>`/`<audio>`). Bạn vẫn có thể bấm **Mute tab** ngay hoặc bấm **Mở tab để TabCapture** để chỉnh phần trăm chi tiết. |
| Không thấy `chrome://settings` hay tab ẩn danh | Các trang hệ thống trình duyệt và tab ẩn danh bị trình duyệt hạn chế nên không xuất hiện trong danh sách điều khiển. |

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
│  ├─ manifest.json               # MV3: tabCapture + activeTab + tabs + scripting + offscreen + storage
│  └─ icons/                      # Icon extension (16, 32, 48, 128 px)
├─ src/
│  ├─ background/
│  │  ├─ service-worker.ts        # Entrypoint runtime messages & lifecycle
│  │  ├─ capture-manager.ts       # Điều phối Dual-Engine (tabCapture & DomAudioManager)
│  │  ├─ dom-audio-manager.ts     # Script điều khiển <audio>/<video> trực tiếp trên tab nền
│  │  ├─ offscreen-manager.ts     # Quản lý vòng đời singleton Offscreen Document
│  │  ├─ session-store.ts         # Wrapper cho chrome.storage.session
│  │  └─ tab-lifecycle.ts         # Xử lý tabs.onRemoved, onUpdated, đối soát startup
│  ├─ offscreen/                  # Web Audio engine cho tabCapture (AudioContext + GainNode)
│  ├─ controller/                 # Popup mixer đa tab bằng React + TypeScript
│  ├─ shared/                     # Types, constants, errors, messages, validators, volume
│  └─ tests/                      # Unit tests, integration tests và mocks
├─ package.json
├─ tsconfig.json
├─ vite.config.ts
└─ vitest.config.ts
```

---

## Giới hạn phiên bản hiện tại

- Chưa hỗ trợ tab ẩn danh (`incognito`) và các trang hệ thống (`chrome://`, `edge://`).
- Không điều khiển âm lượng ở cấp hệ điều hành Windows/macOS hoặc ứng dụng ngoài trình duyệt.
- Với tab nền dùng raw Web Audio (không có thẻ `<video>`/`<audio>`), có thể Mute/Unmute từ xa; để chỉnh phần trăm chi tiết cần chuyển sang tab đó một lần để dùng `tabCapture`.
