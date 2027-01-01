# RAVOX

[Chơi bản web](https://thienlecs.github.io/ravox/) · [Tải bản có máy chủ LAN](https://github.com/thienlecs/ravox/archive/refs/heads/main.zip)

## Chơi cùng Wi-Fi hoặc mạng dây

Một PC chạy máy chủ cho tối đa 4 người mỗi phòng. PC đó cũng có thể tham gia trận. Điện thoại chỉ cần trình duyệt.

1. Trên PC, cài [Node.js](https://nodejs.org/) 22 trở lên và giải nén toàn bộ bản tải về. Lần đầu cần Internet để cài các thư viện.
2. Trên Windows, mở `RAVOX-Host.cmd` và chọn **1. Cùng Wi-Fi / LAN**. Giữ cửa sổ này mở.
3. Trên mọi thiết bị, mở đúng địa chỉ mà cửa sổ máy chủ in ra, ví dụ `http://192.168.1.25:8787/`. Vào **Bạn bè / Bot** và kiểm tra dòng **LAN**.
4. Một người chọn **Tạo phòng**. Những người còn lại nhập mã 3 ký tự, ví dụ `K7M`, rồi chọn **Vào phòng**. Chữ thường cũng được. Chủ phòng bấm **Bắt đầu**.

Mã chỉ dùng trên máy chủ đã tạo phòng. Trang GitHub Pages dùng kết nối riêng. Để dừng máy chủ, nhấn Ctrl+C.

Nếu dùng dòng lệnh, chạy trong thư mục đã giải nén.

```sh
npm ci --ignore-scripts
node server.js --lan
```

## Khi kết nối gặp vấn đề

- Nếu không mở được trang, kiểm tra địa chỉ IP, mạng khách có cách ly thiết bị và quyền của Node.js trên mạng riêng. Chỉ mở máy chủ trên mạng tin cậy. Mã phòng ngắn không phải mật khẩu.
- Nếu trận bị giật, mở Cài đặt trong trận để xem FPS, ping, jitter và số bản cập nhật bị thiếu. Ưu tiên cắm dây mạng cho PC nếu có thể.
- Game tự dùng WebSocket khi WebRTC mất kết nối. Có thể thêm `?rtc=0` vào cuối địa chỉ LAN trước khi vào phòng để thử riêng WebSocket.
