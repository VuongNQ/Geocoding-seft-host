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

## JSON tra cứu

Sau mỗi lần tra cứu, khối **JSON tra cứu đầy đủ** hiển thị địa chỉ gốc (request), mã HTTP và toàn bộ response API DRS. Nút **Sao chép JSON** lấy đúng nội dung đang hiển thị. Mỗi phần tử attempts chứa results với nguyên dữ liệu ứng viên mà Nominatim trả về cho truy vấn đó (tối đa 5), bao gồm các trường gốc như address, place_rank, importance, boundingbox và osm_id khi có. Ứng viên bị lọc khỏi kết quả DRS vẫn xuất hiện trong results. GeoNames hiển thị toàn bộ dữ liệu quan sát mà API trả về. Lỗi HTTP và lỗi kết nối cũng có JSON chẩn đoán.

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

## Đối chiếu địa danh với GeoNames

Từ thư mục repo trên máy host, dùng Node.js 24 trở lên để tải bản Việt Nam và dựng chỉ mục SQLite cục bộ. Bước này dùng chung cho cả fixture và Nominatim.

```sh
npm ci
npm run sync:geonames
```

Nếu đã có file tải về, dùng `npm run sync:geonames -- --zip /path/to/VN.zip`. Có thể dùng `--output` để tạo chỉ mục ở đường dẫn khác. Script Python cũ vẫn chạy được nếu cần tương thích với môi trường trước đây. Script đọc VN.txt, chọn lớp A (hành chính) và P (điểm dân cư), lưu mã đối tượng, tên, bí danh, chuỗi địa bàn cha khi có, ngày bản trích xuất và SHA-256 của file ZIP. Import mới thay chỉ mục sau khi build thành công. Chạy lại lệnh đồng bộ để tải snapshot mới nhất; nếu tải hoặc import thất bại thì index hiện có vẫn được giữ. Tệp tạo ra là `data/geonames.sqlite`.

Chạy `npm start` hoặc `docker compose up --build -d`. Nếu đang chạy, khởi động lại tiến trình Node hoặc dùng `docker compose restart demo` sau mỗi lần import. Compose mount thư mục data ở chế độ chỉ đọc. Chỉ restart service demo để đọc snapshot mới; không cần dừng hay import lại Nominatim. Khi dùng fixture, dữ liệu GeoNames lấy từ SQLite thật còn tọa độ do geocoder trả về là giả lập.

**Luồng quan sát.** Sau khi chuẩn hóa, API tra lần lượt các thành phần phân cách bằng dấu phẩy, từ chi tiết tới địa bàn rộng hơn. Ở thành phần đầu tiên có kết quả, ứng dụng tìm cả tên và bí danh, xếp các gợi ý theo số tên đơn vị cha khớp ngữ cảnh rồi ưu tiên khớp có dấu. Giao diện cho xem tối đa 5 ứng viên cùng tổng số trùng tên. Trường matchedParents cho biết chính xác cấp cha nào khớp. Một tên duy nhất hoặc một tỉnh trùng tên chỉ là gợi ý. Các mã địa bàn cũ và mới đôi khi thiếu liên kết trong nguồn, khi đó giao diện hiển thị phần thông tin xác định được.

POST /api/geocode bổ sung trường `geonames` gồm trạng thái, snapshot, từ khóa đã khớp, cờ `parentFallback`, tổng số và danh sách ứng viên. Các trạng thái gồm `found`, `ambiguous`, `no_match`, `unavailable` và `disabled`. Chỉ mục thiếu hoặc lỗi vẫn cho phép tra Nominatim. Để tắt quan sát, đặt biến môi trường `GEONAMES_MODE=off` cho Node hoặc đặt trong .env rồi tạo lại service demo bằng Compose.

**Đánh giá theo lô.** Chạy script batch trên cùng một CSV có nhãn xã/thôn. Các cột `geonames_term`, `geonames_status`, `geonames_total`, `geonames_parent_fallback`, `geonames_ids` và `geonames_snapshot` cho phép đếm tỷ lệ tìm được, tỷ lệ mơ hồ và đối chiếu thủ công top 5. Ghi riêng các dòng chỉ tìm được thành phần địa chỉ rộng hơn. Chế độ này thu thập bằng chứng để chọn quy tắc thử tiếp theo. Việc thay đổi thứ tự truy vấn hoặc đưa gợi ý vào viewbox cần một lượt đánh giá riêng trên tập có nhãn.

Nguồn tên, bí danh và mã địa danh: [GeoNames](https://www.geonames.org/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Chỉ mục được lọc theo quốc gia, loại đối tượng và chuẩn hóa tên từ [bản trích xuất chính thức](https://download.geonames.org/export/dump/).
