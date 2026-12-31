# Phát triển, kiểm thử và benchmark

Chạy trên host không cần Docker, chạy test, tra cứu hàng loạt và đo chất lượng.

## Fixture và phát triển trên host

Cài Node >=24, chạy `npm ci` rồi `npm start` ở thư mục repo. Mở UI tại `http://127.0.0.1:3000`; Ctrl+C để dừng. Chế độ mặc định khi không có biến shell là fixture/rules; không yêu cầu Docker hay import OSM. `.env` dùng cho Compose **không tự được npm start nạp**. Không nạp nguyên `.env` Docker vào Node host vì hostname `nominatim` và đường dẫn `/app/...` thuộc mạng/container.

Nếu cổng 3000 đang dùng, macOS / Linux / WSL:

```sh
PORT=3001 GEOCODER_MODE=fixture npm start
```

Windows PowerShell, dùng terminal riêng để không lưu biến tạm vào các phiên vận hành khác:

```powershell
$env:PORT = '3001'
$env:GEOCODER_MODE = 'fixture'
npm start
# Sau khi Ctrl+C, xóa các override của phiên hiện tại:
Remove-Item Env:PORT, Env:GEOCODER_MODE -ErrorAction SilentlyContinue
```

Chạy Node host với Nominatim thật cần endpoint truy cập được từ host; Compose hiện không publish Nominatim. Để thử dữ liệu thật theo cấu hình sẵn có, chạy demo trong Docker thay vì dùng hostname nội bộ từ host.

## Kiểm tra trước khi commit

Trước khi commit: `npm run format` định dạng code bằng Prettier, `npm run format:check` chỉ kiểm tra. Markdown và thư mục `examples/` không được định dạng tự động.

`src/` là TypeScript; `public/`, `scripts/` và `test/` là JavaScript. Node 24 chạy thẳng file `.ts`, không có bước build. Node chỉ bỏ type chứ không kiểm tra, nên phải chạy `npm run typecheck` trước khi commit. Import ghi rõ đuôi `.ts`; không dùng `enum`, `namespace` hay parameter properties.

`npm test` kiểm tra parser, alias địa giới, query planner, xếp hạng, Nominatim Search/Reverse qua HTTP mô phỏng, GeoNames/WOF, boundary và benchmark. Test dùng PostgreSQL chạy trong tiến trình (PGlite), không cần server. Không thay thế kiểm thử import/độ chính xác trên dữ liệu thực tế.

- [Geofabrik Việt Nam](https://download.geofabrik.de/asia/vietnam/)
- [Cấu hình image Nominatim](https://github.com/mediagis/nominatim-docker/blob/master/howto.md)
- [Nominatim Search API](https://nominatim.org/release-docs/latest/api/Search/)
- [Nghị quyết 1664](https://xaydungchinhsach.chinhphu.vn/toan-van-nghi-quyet-so-1664-nq-ubtvqh15-sap-xep-cac-dvhc-cap-xa-cua-tinh-gia-lai-nam-2025-119250616194200895.htm)
- [© OpenStreetMap contributors và giấy phép ODbL](https://www.openstreetmap.org/copyright)

## Chạy danh sách CSV

Chạy lệnh sau khi API đã sẵn sàng (Node.js 24 trở lên).

```sh
ADDRESS_DEDUP_MODE=exact npm run batch -- examples/addresses.csv results.csv
```

Khi bật dedup, batch tra cứu một lần cho mỗi địa chỉ trùng chính xác trong cùng lần chạy và vẫn xuất đủ dòng/id theo thứ tự đầu vào. Dùng DB tạm trên đĩa, tự dọn khi kết thúc; lỗi kỹ thuật không được lưu tái sử dụng.

CSV đầu vào là UTF-8 với các cột `id,address`. Kết quả ghi trạng thái, cấp đối tượng, nguồn, tọa độ ứng viên được đề xuất và số ứng viên. Dòng cần duyệt hoặc thiếu dữ liệu có ô tọa độ trống. Lỗi kỹ thuật có trạng thái `error` và script trả mã thoát khác 0 nếu có dòng lỗi. Tên file đầu ra phải mới. Dùng `--url` để chọn cổng khác.

## CSV, import và benchmark

Trên cả ba OS, sau `npm ci`, các lệnh sau dùng cùng cú pháp:

```sh
npm run batch -- examples/addresses.csv results.csv --url http://127.0.0.1:3000
npm run benchmark:geocode -- examples/geocode-benchmark.json --url http://127.0.0.1:3000
npm test
```

CSV cần cột `id,address`, UTF-8; script hỗ trợ BOM, dấu phẩy trong ô quoted và xuống dòng. File output phải chưa tồn tại: đổi tên cho lần chạy sau, không xóa kết quả cũ ngoài ý muốn. `--url` trỏ đến API đang chạy. Bộ benchmark mẫu dùng fixture; muốn đo Nominatim thật cần bộ nhãn tọa độ độc lập của đơn vị vận hành. Batch CSV chỉ xuất tọa độ `suggested`; trường hợp cần xem tất cả ứng viên `needs_review`, dùng API đầy đủ hoặc compact theo [tài liệu API](api.md).

Bật dedup cho **process batch** (khác với mode API trong `.env`), macOS / Linux / WSL:

```sh
ADDRESS_DEDUP_MODE=exact npm run batch -- examples/addresses.csv results-dedup.csv --url http://127.0.0.1:3000
```

Windows PowerShell:

```powershell
$previousDedup = $env:ADDRESS_DEDUP_MODE
try {
    $env:ADDRESS_DEDUP_MODE = 'exact'
    npm run batch -- examples/addresses.csv results-dedup.csv --url http://127.0.0.1:3000
    if ($LASTEXITCODE -ne 0) { throw 'Batch lỗi; kiểm tra kết quả và log' }
} finally {
    if ($null -eq $previousDedup) { Remove-Item Env:ADDRESS_DEDUP_MODE -ErrorAction SilentlyContinue }
    else { $env:ADDRESS_DEDUP_MODE = $previousDedup }
}
```

Import thủ công bằng Node trên host cần PostgreSQL truy cập được từ host và các biến `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`; dùng được trên ba OS, thay đường dẫn bằng vị trí thật và bọc đường dẫn có khoảng trắng trong dấu nháy:

```sh
npm run sync:geonames -- --zip "data/VN.zip"
npm run sync:wof -- --source "data/wof-vn"
npm run sync:admin
npm run sync:vn-polygon -- --zip "data/vn_provinces_wards_geojson.zip"
```

ZIP của GeoNames và GIS cần chuẩn bị trước nếu dùng `--zip`; WOF source có thư mục con `data/`; catalog hành chính dùng hai CSV có sẵn trong `sources/admin/`. Bỏ `--zip` hoặc `--source` để dùng cơ chế tải của script tương ứng. WOF chỉ cần Git trên PATH khi `WOF_REPO_URL` là địa chỉ `.git`; Với Docker, dùng [các job refresh](operations.md#cập-nhật-dữ-liệu) để có runtime thống nhất; sau import thành công restart demo để dùng dữ liệu mới.

Benchmark Rules Parser có thể chạy trên host bằng `npm run benchmark:parser` hoặc trong demo bằng `docker compose exec demo node scripts/benchmark-parser.mjs`.

Các ví dụ Bash trong tài liệu dùng `curl`, `jq`, `read`, `time`, gán biến `VAR=value command` hoặc dấu `\` nối dòng; chúng không dùng trực tiếp trong PowerShell. Windows có thể dùng WSL hoặc các ví dụ PowerShell tương ứng. Đo thời gian import trên PowerShell bằng `Measure-Command { npm run sync:geonames -- --zip "data/VN.zip" }`.

## Benchmark geocoding end-to-end

```sh
npm test
npm run benchmark:geocode -- examples/geocode-benchmark.json --url http://127.0.0.1:3000
# Hoặc chạy từ container với bộ nhãn cục bộ lưu trong thư mục data:
docker compose exec demo node scripts/benchmark-geocode.mjs /app/data/labeled-geocode.json --url http://127.0.0.1:3000
```

Tập mẫu mặc định chỉ dành cho smoke test fixture, không phải ground truth tọa độ hay kỳ vọng chính xác cho Nominatim thực tế. Để benchmark API Nominatim, cung cấp JSON gồm từng `address` và `expected` với `matchLevel` (string, array hoặc null), tọa độ chuẩn `lat`/`lon` nếu được xác minh, tùy chọn `maxDistanceMeters`, `status`, `routingEligible`. Báo cáo tách top candidate và suggested, coverage, cấp khớp, sai số Haversine P50/P95 và latency. Dữ liệu fixture không dùng tính sai số địa lý. Không đưa địa chỉ khách hàng hoặc tọa độ thật vào repo; đo trên tập nhãn nội bộ có quyền truy cập phù hợp, so sánh trước/sau cùng snapshot và cấu hình host. Không diễn giải tỷ lệ khớp cấp hẻm như độ chính xác số nhà.

## Giả lập 101-hds-drs-map gọi service

```sh
npm run simulate:drs-map
npm run simulate:drs-map -- --concurrency 20 --output data/private/simulate-1.json
```

Chạy lần lượt các lượt trong `examples/drs-map-batches.json`, mỗi lượt 20 địa chỉ. `POST /api/geocode` nhận một địa chỉ mỗi request nên một lượt là 20 request, mặc định gửi 8 request cùng lúc. Kịch bản có cả địa chỉ không geocode được: không tồn tại, mô tả bằng lời, số điện thoại, nước ngoài, trống, quá 500 ký tự (HTTP 422). Mỗi dòng so trạng thái với `expected`; có sai lệch thì mã thoát là 1. `LOCATED` không chứng minh tọa độ đúng. Dùng file khác bằng cách truyền đường dẫn, đổi máy chủ bằng `--url`; `--output` không ghi đè file cũ.

## Kiểm thử ba nâng cấp P1–P3

Giữ file `.env` hiện tại (đặc biệt mật khẩu và volume Nominatim). Nội dung từng nâng cấp: [geocoding.md](geocoding.md#ba-nâng-cấp-truy-vấn-p1p3). Để đo chất lượng thật, dùng cấu hình sau rồi khởi động lại theo [bảng chọn lệnh theo mode](operations.md#chọn-lệnh-khởi-động-theo-mode) (macOS/Linux/WSL có thể dùng `bash scripts/start-stack.sh`):

```dotenv
GEOCODER_MODE=nominatim
ADMIN_RESOLVER_MODE=apply
ADMIN_BOUNDARY_MODE=off
GEONAMES_MODE=observe
WOF_MODE=observe
VN_NORMALIZATION_MODE=apply
CONTEXT_SEARCH_MODE=apply
RURAL_SEARCH_MODE=apply
ADDRESS_DEDUP_MODE=exact
GEOCODE_CACHE_MODE=off
```

```bash
curl -fsS http://127.0.0.1:3000/api/health
ADDRESS_DEDUP_MODE=exact npm run batch -- data/private/addresses-input.csv data/private/results-p123.csv
npm test
```

Chạy lại cùng bộ input, tắt cache khi so sánh chất lượng cold giữa các cấu hình. So sánh candidate, needs_review, unresolved, precision, attempts/resultCount, chi phí và thời gian. Mapping exact chỉ xác nhận quan hệ hành chính trong catalog tham khảo, không phản ánh độ chính xác số nhà. Không gửi địa chỉ dân sự / kết quả thực lên Git: để trong `data/private/` (đã ignore); dùng fixture giả lập cho unit test.

## Kiểm tra hiệu quả cache/dedup

```sh
curl -fsS http://127.0.0.1:3000/api/health
ADDRESS_DEDUP_MODE=exact npm run batch -- examples/addresses.csv results.csv
```

Health có administrative.snapshot/status, cache.mode/status/hits/misses/writes/errors, dedup.enabled/active/joined và metrics.requests/executions/responseHits/searchCalls/reverseCalls/parserCalls (counter trong vòng đời process). Ghi counter trước và sau cùng tập dữ liệu; chạy cold, warm và cache off làm đối chứng. Ví dụ giả định 100.000 dòng, 80% trùng chính xác, batch dedup giảm còn 20.000 lượt gọi API (80%); số search Nominatim giảm thực tế phụ thuộc số biến thể và cache hit. So sánh tỷ lệ đúng và sai số từ benchmark với ground truth đã kiểm chứng; không coi hit rate hay mapping exact là bằng chứng tọa độ nhà đúng.

## Benchmark GeoNames trên Node.js

Số liệu dưới đây là của bản cũ dùng SQLite, chưa đo lại với PostgreSQL. Đo ngày 18/12/2026 trên VN.zip (SHA-256 `ccad4bc98a67a11b4644139c22b6b4d883485663cdabd8332a0385ec8353d4e8`), Node.js 24.24.0 với SQLite 3.54.1, môi trường Linux thực thi thử nghiệm.

| Import GeoNames (trung vị 7 lượt, đọc ZIP cục bộ) | Node.js |
|---|---:|
| Thời gian hoàn tất | 1,098 s |
| Thời gian CPU | 1,269 s |
| RAM đỉnh (RSS) | 164,79 MiB |
| Dung lượng SQLite | 7,305 MiB |
| Địa danh | 53.417 |
| Tên và bí danh | 133.624 |

| Truy vấn SQLite (trung vị 5 lượt, 10.040 truy vấn/lượt) | Node.js |
|---|---:|
| Tổng thời gian | 298,31 ms |
| P50 | 0,016 ms |
| P95 | 0,072 ms |
| Tổng số dòng kết quả/lượt | 38.690 |

Đây là phép đo trực tiếp SQLite sau khi làm nóng cache, chưa bao gồm chuẩn hóa địa chỉ, xếp hạng ứng viên, HTTP, concurrency và phản hồi Nominatim. Kết quả không đại diện cho công suất production.

Để đo lại thời gian import trên máy triển khai, dùng cùng bản ZIP cục bộ đã lưu:

```sh
time node scripts/init-data.mjs geonames --force --zip /path/to/VN.zip
```

Chạy nhiều lượt và lấy trung vị. Windows PowerShell dùng `Measure-Command`.

Chạy kiểm thử:

```bash
npm test
# Hoặc chỉ chạy một phần:
node --test test/geocoding/confidence-scoring.test.mjs test/confirmations/address-confirmations.test.mjs
```
