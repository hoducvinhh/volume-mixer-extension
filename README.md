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
