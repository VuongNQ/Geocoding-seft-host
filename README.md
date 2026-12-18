# DRS Geocoding Demo

Demo tra cứu địa chỉ Việt Nam với Nominatim self-host. Giao diện hiển thị địa chỉ chuẩn hóa, truy vấn theo địa giới cũ/mới, cấp đối tượng, tọa độ và kết quả đối chiếu địa bàn. Có thể chạy một danh sách CSV qua cùng API.

## Chạy thử ngay với dữ liệu mẫu

Cài Node.js 24 trở lên. Chế độ mặc định dùng dữ liệu giả lập và chạy được khi không có Docker hoặc kết nối Internet.

```sh
npm start
```

Mở [http://127.0.0.1:3000](http://127.0.0.1:3000). Các ca mẫu minh họa tìm được thôn, chỉ tìm được vùng hành chính, và có địa danh trùng tên ở sai xã. Giao diện và API luôn đánh dấu chế độ giả lập. Tọa độ trong chế độ này là dữ liệu minh họa.

## Chạy với Nominatim và dữ liệu Việt Nam

Cấu hình VM PoC đề xuất là Ubuntu LTS, 4 vCPU, RAM 16 GB, SSD 100 GB. Cài Docker Engine cùng Compose. Máy cần tải image từ Docker Hub, PBF từ Geofabrik và các dữ liệu khởi tạo do image yêu cầu. Đo lại RAM, dung lượng và thời gian trên lần import thực tế.

1. Sao chép [.env.example](.env.example) thành `.env`. Đặt `NOMINATIM_PASSWORD` riêng. Có thể đổi `DEMO_PORT` nếu cổng 3000 đang được sử dụng.
2. Chạy các lệnh sau trong thư mục repo.

```sh
docker compose config --quiet
docker compose up --build -d
docker compose logs -f nominatim
```

3. Mở giao diện trên VM tại `http://127.0.0.1:3000`. Khi chạy trên máy từ xa, có thể dùng SSH tunnel `ssh -L 3000:127.0.0.1:3000 user@vm`. Giao diện có thể mở trong lúc import và sẽ báo khi Nominatim chưa sẵn sàng. Sau import, kiểm tra:

```sh
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định"}'
```

Docker Compose chỉ công bố giao diện và API ở loopback. Nominatim và PostgreSQL/PostGIS hoạt động trong mạng Docker. Volume `nominatim-data` giữ chỉ mục qua các lần tạo lại container. `docker compose down` giữ volume. Khi cần thử một bản PBF khác, dùng Compose project khác với cổng khác để có volume mới.

Để benchmark có thể lặp lại, đặt `PBF_URL` thành bản theo ngày, đặt `NOMINATIM_IMAGE` bằng digest của image đã xác nhận, ghi lại checksum và giữ `UPDATE_MODE=none`. Sau nghiệm thu, có thể bật `UPDATE_MODE=continuous` trên pilot để lấy diff Việt Nam. Kiểm tra `dataUpdated` qua API health sau khi cập nhật.

## Chạy danh sách CSV

Cài Python 3 rồi chạy lệnh sau khi API đã sẵn sàng.

```sh
python3 scripts/batch.py examples/addresses.csv results.csv
```

CSV đầu vào là UTF-8 với các cột `id,address`. Kết quả ghi trạng thái, cấp đối tượng, nguồn, tọa độ ứng viên được đề xuất và số ứng viên. Dòng cần duyệt hoặc thiếu dữ liệu có ô tọa độ trống. Lỗi kỹ thuật có trạng thái `error` và script trả mã thoát khác 0 nếu có dòng lỗi. Tên file đầu ra phải mới. Dùng `--url` để chọn cổng khác.

## Cách đọc kết quả

| Trạng thái | Ý nghĩa |
|---|---|
| `candidate` | Có một ứng viên cấp thôn khớp tên và chuỗi hành chính của một địa chỉ mẫu đã có bí danh |
| `needs_review` | Có ứng viên để xem, còn thiếu căn cứ để chọn tọa độ |
| `unresolved` | Engine trả phản hồi thành công nhưng không có ứng viên hợp lệ |

Demo chỉ có ba ánh xạ địa giới có căn cứ theo Nghị quyết 1664. Khi gặp địa chỉ khác, API vẫn trả ứng viên từ Nominatim để người dùng xem. Tất cả kết quả mang `routingEligible: false`. Tọa độ OSM đại diện cho đối tượng tìm được, cần xác minh độc lập để dùng làm điểm dừng. Demo xử lý CSV tuần tự tại máy người chạy, chưa có lưu job, cache, quyền người duyệt hoặc bộ đo sai số trên pin thực địa. Chạy trong môi trường nội bộ với dữ liệu thử.

## Kiểm tra và tài liệu

`npm test` kiểm tra quy tắc địa giới, hạ cấp kết quả, trùng tên và request tới API Nominatim qua HTTP mô phỏng.

- [Geofabrik Việt Nam](https://download.geofabrik.de/asia/vietnam/)
- [Cấu hình image Nominatim](https://github.com/mediagis/nominatim-docker/blob/master/howto.md)
- [Nominatim Search API](https://nominatim.org/release-docs/latest/api/Search/)
- [Nghị quyết 1664](https://xaydungchinhsach.chinhphu.vn/toan-van-nghi-quyet-so-1664-nq-ubtvqh15-sap-xep-cac-dvhc-cap-xa-cua-tinh-gia-lai-nam-2025-119250616194200895.htm)
- [© OpenStreetMap contributors và giấy phép ODbL](https://www.openstreetmap.org/copyright)
