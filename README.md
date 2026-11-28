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
