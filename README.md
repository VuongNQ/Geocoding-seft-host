# DRS Geocoding Demo — Hybrid Address Parser

Geocoding địa chỉ Việt Nam self-host: Nominatim/OSM + GeoNames + Who’s On First (WOF), kết hợp Libpostal và quy tắc địa chỉ Việt Nam. UI hiển thị địa chỉ đã phân tích, các truy vấn, ứng viên tọa độ, mức khớp và JSON đầy đủ để kiểm thử DRS.

**Nhánh hướng dẫn:** `feature/hybrid-address-parser`. Không thực hiện các lệnh cài đặt dưới đây trên `main` nếu muốn dùng Libpostal. Nhánh Hybrid vẫn mặc định chạy parser `rules` theo `.env.example`; cần bật **cả cấu hình Hybrid và service address-parser** để chạy Libpostal.

## 1. Chọn chế độ triển khai

| Chế độ | Thành phần | Khi sử dụng |
|---|---|---|
| Fixture | Node.js 24, dữ liệu geocoder giả lập | Thử UI/API nhanh, không Docker |
| Rules | Docker: demo + Nominatim; SQLite GeoNames/WOF tùy chọn | Chạy dữ liệu OSM thật, không Libpostal |
| Hybrid (hướng dẫn chính) | Docker: demo + Nominatim + address-parser (Libpostal); SQLite GeoNames/WOF | Kiểm thử đầy đủ địa chỉ Việt Nam |

`routingEligible: false` ở mọi chế độ: các tọa độ là ứng viên cần xác minh, không phải điểm dừng thu hồi nợ đã được phê duyệt.

## 2. Chuẩn bị môi trường

| Thành phần | Yêu cầu |
|---|---|
| OS | Ubuntu 24.04 LTS cho VM PoC; macOS dùng Docker Desktop để phát triển |
| Docker | Docker Engine/Desktop, Docker Compose V2; đủ RAM và dung lượng cho import OSM và build model |
| Phần cứng PoC | 4 vCPU, 16 GB RAM, SSD 100 GB là cấu hình khởi điểm của Nominatim; Hybrid và WOF boundary cần thêm tài nguyên, phải đo dung lượng thực tế trước khi triển khai |
| Công cụ host | Git, Node.js >=24, npm, curl để tải/đồng bộ dữ liệu và kiểm thử |
| Demo | Node.js 24 trong container; HTTP cổng 3000 |
| Address Parser | Python 3.12 + Libpostal/C bridge trong container; HTTP nội bộ cổng 8081 |
| Nominatim | `mediagis/nominatim:5.3`, PostgreSQL 16/PostGIS nội bộ |
| GeoNames / WOF | SQLite qua `node:sqlite`; không cần database server riêng |

Máy host **không cần cài Python, PostgreSQL, PostGIS hoặc Libpostal**. Các runtime này nằm trong image Docker tương ứng. Node.js trên host dùng để chạy script đồng bộ SQLite, batch và benchmark.

Outbound HTTPS cần truy cập Docker Hub/registry, Geofabrik, GeoNames, npm registry, GitHub (repo và release model Libpostal, gồm các host tải asset chuyển hướng) và Debian package mirror. Nominatim dùng dữ liệu từ Geofabrik; các nguồn còn lại được tải khi chạy script hoặc build image. Không cần mở inbound port cho các nguồn dữ liệu.

Kiểm tra công cụ trước khi cài:

```sh
git --version
node --version
npm --version
docker version
docker compose version
df -h .
```

Trên Docker Desktop, kiểm tra giới hạn RAM/CPU/disk của VM Docker, không chỉ thông số MacBook. Với host giới hạn RAM (ví dụ 16 GB), nên chờ import Nominatim hoàn tất rồi build Libpostal thay vì chạy hai tác vụ nặng cùng lúc. Đồng bộ SQLite là tác vụ độc lập, có thể chuẩn bị song song nếu đủ tài nguyên.

## 3. Cài mới Hybrid (khuyến nghị)

Tất cả lệnh chạy từ thư mục repo, trên cùng host; ví dụ dùng shell bash/zsh.

### Bước 1 — Clone đúng nhánh và cài dependency trên host

```sh
git clone --branch feature/hybrid-address-parser --single-branch https://github.com/VuongNQ/Geocoding-seft-host.git
cd Geocoding-seft-host
git branch --show-current
npm ci
mkdir -p data
```

Nếu repo đã có sẵn, thực hiện theo [mục nâng cấp](#4-nâng-cấp-từ-bản-đang-chạy), không clone lại hoặc xóa dữ liệu hiện tại.

### Bước 2 — Cấu hình .env

```sh
test -f .env || cp .env.example .env
```

Mở `.env` bằng editor và đặt cấu hình sau. **Thay giá trị mật khẩu minh họa bằng secret riêng trước khi chạy.** Nếu đã import Nominatim trước đó, giữ mật khẩu và cấu hình DB đang dùng.

```dotenv
NOMINATIM_PASSWORD=CHANGE_ME_TO_A_UNIQUE_SECRET
NOMINATIM_IMAGE=mediagis/nominatim:5.3
PBF_URL=https://download.geofabrik.de/asia/vietnam-latest.osm.pbf
UPDATE_MODE=none
DEMO_PORT=3000
ADDRESS_PARSER_MODE=hybrid
GEONAMES_MODE=observe
WOF_MODE=observe
REVERSE_VALIDATION_MODE=off
```

| Biến / tùy chọn | Ý nghĩa |
|---|---|
| `ADDRESS_PARSER_MODE=hybrid` | Gọi Libpostal qua service nội bộ; fallback rules nếu parser lỗi |
| `--profile hybrid` | Kích hoạt service `address-parser` của Compose |
| `GEONAMES_MODE=observe` | Đối chiếu GeoNames, không lọc cứng ứng viên |
| `WOF_MODE=observe` | Đối chiếu địa danh WOF, không lọc cứng |
| `REVERSE_VALIDATION_MODE=off` | Mặc định tắt /reverse, bật `observe` khi cần đánh giá |
| `UPDATE_MODE=none` | Import snapshot OSM, chưa cập nhật replication tự động |
| `DEMO_PORT=3000` | Cổng loopback trên host; container luôn dùng 3000 |

`LIBPOSTAL_URL`, `NOMINATIM_URL`, các đường dẫn SQLite và `GEOCODER_MODE=nominatim` đã được Compose cấu hình. Không cần thêm chúng vào `.env` khi chạy Docker. Không commit `.env`; script khởi tạo/import Nominatim có thể hiển thị thông tin nhạy cảm trong log, hãy che secret trước khi chia sẻ.

```sh
docker compose --profile hybrid config --quiet
```

### Bước 3 — Khởi động Nominatim và theo dõi import OSM

```sh
docker compose up -d nominatim
docker compose logs -f nominatim
```

Lần đầu image tải Vietnam PBF, khởi tạo PostgreSQL, import, index các đối tượng và khởi động API. Thời gian phụ thuộc máy và snapshot. Các rank index không phải số phần trăm tiến độ hoàn tất. Nhấn Ctrl+C chỉ thoát theo dõi log, không dừng container.

Trong terminal khác:

```sh
docker compose --profile hybrid ps -a
docker compose exec nominatim curl -sS 'http://localhost:8080/status?format=json'
```

Nominatim thực sự sẵn sàng khi API status phản hồi hợp lệ với `status: 0`. Trong lúc import, health có thể là `starting`, HTTP 503 hoặc chưa kết nối được. Không xóa volume để xử lý tình trạng này.

### Bước 4 — Đồng bộ GeoNames và Who’s On First

Hai script độc lập, chạy trên host trong khi Nominatim import nếu đủ tài nguyên. Có thể mở hai terminal riêng để thực hiện song song; không khởi chạy hai import vào cùng một file SQLite.

Terminal GeoNames:

```sh
npm run sync:geonames
```

Terminal WOF (bao gồm hình học ranh giới cho kiểm thử point-in-polygon):

```sh
npm run sync:wof -- --include-boundaries
```

Nếu chỉ cần WOF tên/địa danh hoặc muốn giảm dung lượng, thay lệnh WOF bằng `npm run sync:wof`. Chế độ boundary không bắt buộc.

Khi cả hai kết thúc thành công:

```sh
ls -lh data/geonames.sqlite data/whosonfirst.sqlite
```

Các file SQLite được build trên host và mount vào `/app/data` ở chế độ chỉ đọc; đảm bảo user `node` trong container có quyền đọc file/thư mục. Không phải kết nối DB hệ thống bên ngoài. Không cần chạy lại import OSM nếu thiếu một trong hai chỉ mục.

### Bước 5 — Build và khởi động Libpostal

Nếu máy ít tài nguyên, chờ Nominatim hoàn tất trước bước này. Dockerfile pin source/model, tự tải và giải nén dữ liệu Libpostal; lần đầu có thể mất nhiều thời gian và dung lượng.

```sh
docker compose --progress plain --profile hybrid build address-parser
docker compose --profile hybrid up -d --no-deps address-parser
docker compose --profile hybrid ps
docker compose --profile hybrid logs --tail=100 address-parser
```

Kiểm tra health của sidecar (chờ service khởi động nếu chưa sẵn sàng):

```sh
docker compose --profile hybrid exec address-parser python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8081/health', timeout=3).read().decode())"
```

Kết quả mong đợi: `{"ready": true}`. Kiểm thử trực tiếp model:

```sh
docker compose --profile hybrid exec address-parser python -c "from postal_adapter import parse_address; print(parse_address('53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'))"
```

Nếu build lỗi model/transliteration hoặc ARM64, xem [khắc phục lỗi Libpostal](#khắc-phục-lỗi-build-libpostal-trên-arm64). Không cần công bố port 8081 ra host, không cần pip install postal.

### Bước 6 — Build, khởi động và kiểm tra demo

Sau khi Nominatim và parser đã sẵn sàng, các index SQLite được tạo xong:

```sh
docker compose --profile hybrid up -d --build --no-deps demo
docker compose --profile hybrid ps -a
docker compose logs --tail=100 demo
docker compose exec demo ls -lh /app/data/geonames.sqlite /app/data/whosonfirst.sqlite
```

Mở [http://127.0.0.1:3000](http://127.0.0.1:3000). Nếu đã đổi `DEMO_PORT`, dùng cổng tương ứng trong UI và các lệnh API.

Khi cài trên VM từ xa, dùng SSH tunnel từ máy người dùng, ví dụ:

```sh
ssh -L 3000:127.0.0.1:3000 user@vm
```

Docker Compose chỉ publish demo ở loopback. Nominatim, PostgreSQL/PostGIS và Libpostal không có port công bố ra host. Dùng reverse proxy nội bộ có kiểm soát truy cập nếu tích hợp UAT; không công bố API trực tiếp ra Internet.

### Bước 7 — Kiểm tra end-to-end

```sh
curl -i http://127.0.0.1:3000/api/health

curl -fsS http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' \
  -d '{"address":"53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh"}'

curl -fsS http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định"}'
```

Checklist nghiệm thu cài đặt:

| Kiểm tra | Kết quả mong đợi |
|---|---|
| `docker compose --profile hybrid ps` | nominatim và address-parser chạy/healthy, demo chạy |
| `GET /api/health` | HTTP 200, `ready: true`, `mode: nominatim`, `addressParserMode: hybrid` |
| Parser health nội bộ | `ready: true`; API demo health không tự kiểm tra sidecar |
| `POST /api/geocode` → `addressParser` | `mode: hybrid`, `modelStatus: ok` với địa chỉ mẫu; có `model`, `components` |
| GeoNames | `geonames.status` là found/ambiguous/no_match, không phải unavailable; có snapshot khi đọc được index |
| WOF | `whosonfirst.status: ready` trong health; `boundaries.status: ready` nếu đã import boundary |
| Reverse | `reverseValidationMode: off` theo cấu hình mặc định; `reverseValidation.status: disabled` trong geocode |
| API/UI | Có `attempts`, `candidates`, `candidates[].validation` (khi có ứng viên), JSON copy; `routingEligible: false` |

`ready: true` chỉ xác nhận Nominatim sẵn sàng; không chứng minh mọi nguồn bổ trợ hoặc Libpostal đang hoạt động. Trường `addressParser.modelStatus: unavailable` nghĩa là đã fallback rules; xem lại sidecar nếu cần Hybrid. Kết quả `needs_review` hoặc `unresolved` không nhất thiết là lỗi cài đặt; phụ thuộc dữ liệu OSM và địa chỉ.

## 4. Nâng cấp từ bản đang chạy

Dùng đúng thư mục/Compose project hiện tại để tái sử dụng volume `nominatim-data`. Kiểm tra `git status` và lưu thay đổi local trước khi chuyển nhánh; không vượt qua các cảnh báo ghi đè.

```sh
git status --short
git fetch origin
git switch feature/hybrid-address-parser
git pull --ff-only
npm ci
```

Nếu chưa có local branch, thay lệnh `git switch` bằng `git switch --track origin/feature/hybrid-address-parser` sau khi fetch. Nếu checkout trước đây dùng `--single-branch` cho nhánh khác, chạy `git fetch origin feature/hybrid-address-parser:refs/remotes/origin/feature/hybrid-address-parser` trước khi switch.

**Không ghi đè .env hiện có:** kiểm tra cấu hình theo bước 2, bổ sung biến mới (đặc biệt `ADDRESS_PARSER_MODE=hybrid`, `WOF_MODE=observe`, `REVERSE_VALIDATION_MODE=off`); giữ nguyên password, image, PBF, volume và cổng đang sử dụng.

```sh
docker compose --profile hybrid config --quiet
docker compose --profile hybrid ps -a
```

- Nếu thiếu GeoNames/WOF hoặc cần cập nhật snapshot, chạy bước 4. Nếu WOF đã có index chỉ tên nhưng muốn boundary, chạy lại `npm run sync:wof -- --include-boundaries`.
- Nếu Nominatim đang chạy và dữ liệu hợp lệ, không cần tạo lại hoặc import OSM. Nếu chỉ dừng container, chạy `docker compose start nominatim`; nếu chưa có container, thực hiện bước 3.
- Nếu chưa có sidecar, hoặc Dockerfile/model/parser thay đổi, thực hiện bước 5. Nếu sidecar đã build và không thay đổi, chỉ khởi động nếu đang dừng (`docker compose --profile hybrid start address-parser`).

Cuối cùng, cập nhật riêng demo (đọc code mới và cấu hình mới):

```sh
docker compose --profile hybrid up -d --build --no-deps demo
```

Kiểm tra lại bước 7. Không chạy `docker compose down -v`, `docker volume rm` hoặc dùng project khác nếu muốn giữ dữ liệu đã import. `docker compose down` không có `-v` sẽ giữ named volume, nhưng vẫn gây gián đoạn.

## 5. Các chế độ/tùy chọn khác

### Bật hoặc tắt Hybrid

Để chuyển từ Rules đang chạy sang Hybrid, đặt `ADDRESS_PARSER_MODE=hybrid` trong `.env`, thực hiện bước 5 và tạo lại demo theo bước 6 (Nominatim phải đang chạy).

Để quay về Rules, đặt `ADDRESS_PARSER_MODE=rules` trong `.env`:

```sh
docker compose up -d --no-deps demo
docker compose --profile hybrid stop address-parser
```

Demo vẫn dùng dữ liệu Nominatim thật, GeoNames và WOF (nếu bật). Không phải import lại OSM. Nếu cài mới Rules, làm các bước 1–4, chọn `ADDRESS_PARSER_MODE=rules`, bỏ qua bước 5 rồi chạy `docker compose up -d --build --no-deps demo` và kiểm tra parser mode là rules.

### Bật Reverse Validation

Đặt `REVERSE_VALIDATION_MODE=observe` trong `.env`. Nominatim và sidecar (nếu dùng Hybrid) vẫn đang chạy:

```sh
docker compose --profile hybrid up -d --no-deps demo
```

Không cần build image nếu chỉ đổi biến môi trường. Reverse chỉ cung cấp bằng chứng tham khảo và có thể tăng latency. Tắt lại bằng `off` rồi tạo lại demo tương tự.

### Chạy thử Fixture không cần Docker

```sh
npm ci
npm start
```

Mặc định `npm start` dùng fixture, parser rules và port 3000 khi không đặt các biến môi trường host tương ứng. `.env` của Compose không tự được nạp bởi lệnh này. Nếu Docker demo đang chạy trên 3000, có thể chọn `PORT=3001 npm start`. Tọa độ fixture không được dùng làm dữ liệu địa lý thật.

## 6. Vận hành và cập nhật dữ liệu

| Dữ liệu | Lệnh cập nhật |
|---|---|
| GeoNames | `npm run sync:geonames` |
| WOF (tên + boundary) | `npm run sync:wof -- --include-boundaries` |
| WOF (chỉ tên) | `npm run sync:wof` |
| Liên kết địa giới | Cập nhật code `src/admin-mapping.mjs`, build lại demo |
| OSM/Nominatim | Snapshot hoặc replication; không thay SQLite để cập nhật OSM |

Sau khi các script SQLite hoàn tất, khởi động lại riêng demo để mở file mới:

```sh
docker compose restart demo
```

Lệnh WOF không có `--include-boundaries` sẽ tạo index chỉ tên, vì vậy luôn giữ flag khi cập nhật nếu muốn tiếp tục dùng boundary. Import mới thay thế index đích khi thành công; giữ snapshot/checksum nếu cần tái hiện benchmark. Không cần build lại demo nếu chỉ đổi dữ liệu SQLite.

Với OSM, `UPDATE_MODE=none` giữ snapshot PoC; đổi `PBF_URL` không đồng nghĩa tự import lại DB đã tồn tại. Để thử một PBF mới độc lập, dùng Compose project/port khác và volume mới, không xóa DB đang chạy. Sau khi nghiệm thu, có thể đánh giá replication bằng `UPDATE_MODE=continuous` và áp dụng có kiểm soát với backup, kiểm tra `dataUpdated` qua API health. Để benchmark có thể lặp lại, lưu snapshot PBF, checksum, image digest đã kiểm chứng và giữ `UPDATE_MODE=none`.

### Chẩn đoán nhanh

| Hiện tượng | Kiểm tra |
|---|---|
| HTTP 503 / ready false | `docker compose ps -a`, `docker compose logs --tail=100 nominatim`, API /status trong container |
| Parser model unavailable | Kiểm tra `.env` và profile, `docker compose --profile hybrid ps`, parser health và log |
| GeoNames unavailable | Kiểm tra `data/geonames.sqlite`, quyền đọc, mount và restart demo |
| WOF unavailable | Kiểm tra `data/whosonfirst.sqlite`, quyền đọc, mount và restart demo |
| WOF boundary unavailable | Import lại WOF với `--include-boundaries`, restart demo |
| Search partial | Kiểm tra `searchStopReason`, `attempts[].error`, tải Nominatim và log; không sử dụng suggested khi tra chưa hoàn tất |
| Port 3000 đã dùng | Đổi `DEMO_PORT` rồi chạy `docker compose up -d --no-deps demo` và cập nhật URL truy cập |
| Thiếu RAM / ổ đĩa | Kiểm tra `docker stats --no-stream`, `docker system df`, disk host và tài nguyên Docker Desktop; không xóa volume Nominatim |

**Log và JSON chứa địa chỉ/secret tiềm tàng:** dùng dữ liệu mẫu hoặc đã ẩn danh, che thông tin nhạy cảm trước khi gửi log/JSON.

## JSON tra cứu

Sau mỗi lần tra cứu, khối **JSON tra cứu đầy đủ** hiển thị địa chỉ gốc (request), mã HTTP và toàn bộ response API DRS. Nút **Sao chép JSON** lấy đúng nội dung đang hiển thị. Mỗi phần tử attempts chứa results với nguyên dữ liệu ứng viên mà Nominatim trả về cho truy vấn đó (tối đa 5), bao gồm các trường gốc như address, place_rank, importance, boundingbox và osm_id khi có. Ứng viên bị lọc khỏi kết quả DRS vẫn xuất hiện trong results. GeoNames hiển thị toàn bộ dữ liệu quan sát mà API trả về. Lỗi HTTP và lỗi kết nối cũng có JSON chẩn đoán.

## Chạy danh sách CSV

Chạy lệnh sau khi API đã sẵn sàng (Node.js 24 trở lên).

```sh
npm run batch -- examples/addresses.csv results.csv
```

CSV đầu vào là UTF-8 với các cột `id,address`. Kết quả ghi trạng thái, cấp đối tượng, nguồn, tọa độ ứng viên được đề xuất và số ứng viên. Dòng cần duyệt hoặc thiếu dữ liệu có ô tọa độ trống. Lỗi kỹ thuật có trạng thái `error` và script trả mã thoát khác 0 nếu có dòng lỗi. Tên file đầu ra phải mới. Dùng `--url` để chọn cổng khác.

## Cách đọc kết quả

| Trạng thái | Ý nghĩa |
|---|---|
| `candidate` | Có duy nhất một ứng viên cấp địa chỉ khớp số nhà/đường và chuỗi hành chính, hoặc nếu không có địa chỉ khớp thì có duy nhất một ứng viên cấp thôn khớp tên và chuỗi hành chính; search hoàn tất |
| `needs_review` | Có ứng viên để xem, còn thiếu căn cứ để chọn tọa độ |
| `unresolved` | Không có ứng viên hợp lệ; kiểm tra `searchStatus` để phân biệt hết truy vấn và tra cứu chưa hoàn tất |

Demo có ba ánh xạ địa giới Bình Định cũ → Gia Lai theo Nghị quyết 1664 và một số chuỗi phường cũ Phú Nhuận theo Nghị quyết 1685 (xem mục nâng cấp Hybrid). Chưa có ánh xạ toàn quốc. `searchStatus: partial` không có `suggested` dù có ứng viên để xem. Khi gặp địa chỉ khác, API vẫn trả ứng viên từ Nominatim để người dùng xem. Tất cả kết quả mang `routingEligible: false`. Tọa độ OSM đại diện cho đối tượng tìm được, cần xác minh độc lập để dùng làm điểm dừng. Demo xử lý CSV tuần tự tại máy người chạy, chưa có lưu job, cache, quyền người duyệt hoặc bộ đo sai số trên pin thực địa. Chạy trong môi trường nội bộ với dữ liệu thử.

## Kiểm tra và tài liệu

`npm test` kiểm tra parser, alias địa giới, query planner, xếp hạng, Nominatim Search/Reverse qua HTTP mô phỏng, GeoNames/WOF, boundary và benchmark. Không thay thế kiểm thử import/model/độ chính xác trên dữ liệu thực tế.

- [Geofabrik Việt Nam](https://download.geofabrik.de/asia/vietnam/)
- [Cấu hình image Nominatim](https://github.com/mediagis/nominatim-docker/blob/master/howto.md)
- [Nominatim Search API](https://nominatim.org/release-docs/latest/api/Search/)
- [Nghị quyết 1664](https://xaydungchinhsach.chinhphu.vn/toan-van-nghi-quyet-so-1664-nq-ubtvqh15-sap-xep-cac-dvhc-cap-xa-cua-tinh-gia-lai-nam-2025-119250616194200895.htm)
- [© OpenStreetMap contributors và giấy phép ODbL](https://www.openstreetmap.org/copyright)

## Đối chiếu địa danh với GeoNames

Chỉ mục `data/geonames.sqlite` được tạo bằng Node.js và được API đọc ở chế độ chỉ đọc.

### Môi trường riêng cho đồng bộ GeoNames

| Thành phần | Cấu hình |
|---|---|
| Host | Linux/macOS, Git, Docker Engine/Desktop + Compose V2 |
| Runtime trên host | Node.js >= 24, npm |
| Thư viện import | `adm-zip` từ package-lock.json, `node:sqlite` |
| API/UI trong Docker | Node.js 24 |
| Nominatim | `mediagis/nominatim:5.3` (image độc lập, đóng gói sẵn runtime nội bộ) |
| Batch CSV tùy chọn | `npm run batch` hoặc gọi REST API |
| Outbound HTTPS cho GeoNames | download.geonames.org, registry.npmjs.org khi npm ci |

Chạy tất cả các lệnh từ thư mục gốc của repo. Cấu hình file `.env` từ `.env.example` và đặt mật khẩu Nominatim riêng trước khi chạy Docker Compose lần đầu.

### Import GeoNames

```sh
npm ci
npm run sync:geonames
```

Lệnh tải bản Việt Nam mới nhất từ GeoNames, giải nén VN.txt và tạo SQLite bằng Node.js. Nếu đã có bản tải sẵn:

```sh
npm run sync:geonames -- --zip /path/to/VN.zip
```

Để lưu một snapshot thử nghiệm riêng:

```sh
npm run sync:geonames -- --zip /path/to/VN.zip --output data/geonames-node.sqlite
```

### Tích hợp Docker với chỉ mục đã tạo

Lần đầu cài, thực hiện bước 4 và bước 6 trong [quy trình cài mới](#3-cài-mới-hybrid-khuyến-nghị). Nếu demo đang chạy, chỉ cần restart sau khi import:

```sh
docker compose restart demo
docker compose exec demo ls -lh /app/data/geonames.sqlite
```

Kiểm tra `geonames.status` và `snapshot` trong **POST /api/geocode**, không phải health API. `unavailable` cho biết chưa đọc được chỉ mục; `disabled` cho biết đã tắt quan sát. Không cần dừng hay import lại Nominatim để cập nhật GeoNames.

Script đọc VN.txt, chọn lớp A (hành chính) và P (điểm dân cư), lưu ID, tên, bí danh, chuỗi địa bàn cha khi có, ngày trích xuất và SHA-256 của ZIP. Chỉ mục mới thay file cũ sau khi build thành công. Có thể chạy lại theo lịch của host; repo chưa tự cài đặt lịch đồng bộ. Giữ bản ZIP/checksum để tái hiện benchmark. Nếu chạy fixture tại host sau import, GeoNames dùng dữ liệu thật nhưng tọa độ fixture vẫn giả lập.

### Benchmark Node.js

Đo ngày 18/12/2026 trên VN.zip (SHA-256 `ccad4bc98a67a11b4644139c22b6b4d883485663cdabd8332a0385ec8353d4e8`), Node.js 24.24.0 với SQLite 3.54.1, môi trường Linux thực thi thử nghiệm.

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
time node scripts/import-geonames.mjs --zip /path/to/VN.zip --output data/geonames-node.sqlite
```

Chạy nhiều lượt và lấy trung vị.

**Luồng quan sát.** Sau khi chuẩn hóa, API tra lần lượt các thành phần phân cách bằng dấu phẩy, từ chi tiết tới địa bàn rộng hơn. Ở thành phần đầu tiên có kết quả, ứng dụng tìm cả tên và bí danh, xếp các gợi ý theo số tên đơn vị cha khớp ngữ cảnh rồi ưu tiên khớp có dấu. Giao diện cho xem tối đa 5 ứng viên cùng tổng số trùng tên. Trường matchedParents cho biết chính xác cấp cha nào khớp. Một tên duy nhất hoặc một tỉnh trùng tên chỉ là gợi ý. Các mã địa bàn cũ và mới đôi khi thiếu liên kết trong nguồn, khi đó giao diện hiển thị phần thông tin xác định được.

POST /api/geocode bổ sung trường `geonames` gồm trạng thái, snapshot, từ khóa đã khớp, cờ `parentFallback`, tổng số và danh sách ứng viên. Các trạng thái gồm `found`, `ambiguous`, `no_match`, `unavailable` và `disabled`. Chỉ mục thiếu hoặc lỗi vẫn cho phép tra Nominatim. Để tắt quan sát, đặt biến môi trường `GEONAMES_MODE=off` cho Node hoặc đặt trong .env rồi tạo lại service demo bằng Compose.

**Đánh giá theo lô.** Chạy script batch trên cùng một CSV có nhãn xã/thôn. Các cột `geonames_term`, `geonames_status`, `geonames_total`, `geonames_parent_fallback`, `geonames_ids` và `geonames_snapshot` cho phép đếm tỷ lệ tìm được, tỷ lệ mơ hồ và đối chiếu thủ công top 5. Ghi riêng các dòng chỉ tìm được thành phần địa chỉ rộng hơn. Chế độ này thu thập bằng chứng để chọn quy tắc thử tiếp theo. Việc thay đổi thứ tự truy vấn hoặc đưa gợi ý vào viewbox cần một lượt đánh giá riêng trên tập có nhãn.

Nguồn tên, bí danh và mã địa danh: [GeoNames](https://www.geonames.org/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Chỉ mục được lọc theo quốc gia, loại đối tượng và chuẩn hóa tên từ [bản trích xuất chính thức](https://download.geonames.org/export/dump/).

## Hybrid Address Parser (Libpostal + quy tắc Việt Nam)

Pipeline: địa chỉ gốc → chuẩn hóa/alias → Address Parser → GeoNames và Who’s On First (observe) → Nominatim → kiểm tra cấp khớp → JSON/UI.

- `rules` (mặc định): Node.js 24, không cần cài Python hay tải model. Nhận diện số nhà có dấu /, đường, tiền tố hành chính, thành phố Hồ Chí Minh. Các thành phần thiếu căn cứ giữ null hoặc đưa vào unclassified.
- `hybrid`: Node.js gọi HTTP nội bộ sang Python 3.12 (ctypes) + [libpostal](https://github.com/openvenues/libpostal) (MIT; source pin `25099c506612b34b23b1bfe286ca6321fcf06f35`, model chính thức v1.0.0) qua C bridge tối giản; không cần gói pip postal. Python chỉ phục vụ parser; API/UI và GeoNames vẫn chạy bằng Node. Mỗi request có timeout 1,5 giây; lỗi hoặc thiếu sidecar tự fallback về rules. Không log địa chỉ trong container parser.
- Kết quả model giữ nguyên trong `addressParser.model`. Quy tắc ưu tiên hơn model; model chỉ bổ sung số nhà/đường có mặt trong input. Dự đoán cấp hành chính của model chưa được xác nhận, không tự dùng để đổi phường/xã hay thu hẹp địa bàn. Các alias cũ/mới được quản lý trong src/admin-mapping.mjs, có nguồn nghị quyết; chưa phải bộ ánh xạ toàn quốc.
- GeoNames bỏ qua thành phần số nhà/đường được nhận diện bằng rules; đối chiếu tên cha HCMC với Ho Chi Minh City (HCMC). Vẫn là lớp quan sát, không loại bỏ ứng viên Nominatim.
- Nominatim thử nguyên địa chỉ trước, sau đó các truy vấn có ngữ cảnh thích hợp (xem mục nâng cấp bên dưới). Không nâng kết quả cấp hẻm/đường thành cấp số nhà; routingEligible vẫn false trong PoC.

### Môi trường và triển khai

Thực hiện [quy trình cài mới Hybrid](#3-cài-mới-hybrid-khuyến-nghị) hoặc [nâng cấp từ bản đang chạy](#4-nâng-cấp-từ-bản-đang-chạy). Python chỉ chạy trong container `address-parser`; API/UI và script đồng bộ chạy Node.js. Dockerfile xử lý ARM64 bằng `--disable-sse2`; cần kiểm chứng build thực tế theo kiến trúc host trước khi triển khai UAT.

UI có phần Phân tích địa chỉ; JSON copy chứa components, sources, unclassified, detailIndexes, modelStatus (ok/empty/unavailable/disabled), model, durationMs, GeoNames, Who’s On First và raw Nominatim responses. Phú Nhuận không có tiền tố hành chính được giữ là tên chưa phân loại vì có thể chỉ địa bàn cũ hoặc phường mới. Không tự suy ra phường từ số nhà.

### Benchmark parser

```sh
npm test
npm run benchmark:parser
# Dùng sidecar nội bộ từ demo (không cần expose parser).
# Dockerfile demo có scripts và examples để chạy benchmark.
docker compose --profile hybrid exec -e LIBPOSTAL_URL=http://address-parser:8081 demo node scripts/benchmark-parser.mjs
```

Tập mẫu nhỏ chỉ kiểm thử chức năng. Thay bằng JSON cục bộ gồm các item `{address, expected}`, với expected là các field có nhãn chính xác (null nếu chưa xác định). Có thể chạy trên host: `npm run benchmark:parser -- /path/to/labeled.json`, hoặc mount dữ liệu vào thư mục data đã có và truyền đường dẫn trong container. Nếu có LIBPOSTAL_URL, script so sánh rules/hybrid, ghi số trường khớp, tỷ lệ khớp toàn bộ (exact/rows), trạng thái model, P50/P95 latency. Hybrid unavailable làm lệnh exit 1. Không xuất địa chỉ thô trong báo cáo tổng hợp. Không sử dụng thông tin khách hàng thật trong repo; chuẩn bị 1.000–5.000 địa chỉ đã ẩn danh để đo trước khi dùng production. Số liệu chưa phải benchmark GeoNames/Nominatim hay độ chính xác tọa độ.

### Khắc phục lỗi build Libpostal trên ARM64

Nếu bản cũ lỗi `pip wheel postal==1.1.11` tại `pyneardupe.c` (thiếu `libpostal_near_dupe_hash_options_t`), cập nhật nhánh tính năng. Dockerfile mới biên dịch C bridge chỉ gọi parser của Libpostal; không build Python wheel hay chức năng near-dupe. Build đã có smoke test thực sự với model trước khi hoàn tất image.

```sh
git pull --ff-only
docker compose --profile hybrid up -d --build address-parser
docker compose --profile hybrid ps
docker compose logs --tail=100 address-parser
docker compose --profile hybrid exec address-parser python -c "from postal_adapter import parse_address; print(parse_address('53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'))"
docker compose up -d --no-deps demo
```

Không cần `--no-cache`: Docker có thể tái sử dụng layer không thay đổi. Khi source hoặc model version đổi, Docker sẽ build/tải lại layer tương ứng. Nếu lỗi TLS khi tải từ GitHub xuất hiện lại, kiểm tra CA tin cậy của Docker Desktop và proxy doanh nghiệp (nếu có). Không tắt xác thực SSL/TLS. Không xóa volume Nominatim hoặc import lại OSM để sửa parser.

### Khắc phục lỗi transliteration/module data

Tag source cũ `v1.1` chứa script tải qua CloudFront cũ; script có thể báo dữ liệu up-to-date dù không tải được file. Nếu log báo `Error loading transliteration module, dir=(null)`, model có thể thiếu hoặc sai đường dẫn. Dockerfile mới pin source commit `25099c506612b34b23b1bfe286ca6321fcf06f35`, tắt downloader cũ và tải trực tiếp ba archive model v1.0.0 từ GitHub Releases bằng curl --fail. Stage models kiểm tra các file dữ liệu, C bridge truyền đường dẫn tường minh `/opt/libpostal-data/libpostal` cho cả base model và parser. Smoke test chạy dưới user runtime trước khi image hoàn tất. Không tải dữ liệu vào PostgreSQL/Nominatim.

```sh
git pull --ff-only
docker compose --progress plain --profile hybrid build address-parser
docker compose --profile hybrid up -d --no-deps address-parser
docker compose --profile hybrid exec address-parser python -c "from postal_adapter import parse_address; print(parse_address('53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'))"
```

Lần đầu sẽ tải model qua GitHub và có thể mất nhiều phút; nếu curl trả HTTP 403/404 hoặc lỗi chứng chỉ thì kiểm tra mạng/proxy/CA, không vô hiệu hóa TLS. Không cần xóa cache hay volume Nominatim.

## Who’s On First (WOF) — Việt Nam

Nguồn thứ ba của PoC là [Who’s On First administrative Vietnam](https://github.com/whosonfirst-data/whosonfirst-data-admin-vn), một gazetteer hành chính (không phải tile map hay cơ sở dữ liệu số nhà). Luồng Node.js: chuẩn hóa địa chỉ → Address Parser → GeoNames + WOF (đối chiếu địa danh) → Nominatim/OSM → ứng viên và JSON. WOF chỉ cung cấp bằng chứng, không lọc cứng, không chọn tọa độ thay Nominatim hoặc thay đổi routingEligible.

### Cài và cập nhật dữ liệu

Cần Node.js >=24, Git, outbound HTTPS tới github.com khi đồng bộ. Không cần Python, service hoặc DB server bổ sung. Từ thư mục repo:

```sh
npm run sync:wof -- --include-boundaries
# Nếu demo đang chạy:
docker compose restart demo
```

Lệnh clone shallow dữ liệu Việt Nam từ repo chính thức, đọc bản GeoJSON chính (bỏ file hình học alternate), dựng `data/whosonfirst.sqlite` và thay thế file cũ nguyên tử sau khi thành công. Nếu bỏ flag `--include-boundaries` (chế độ mặc định), không tải hình học vào SQLite; chỉ lưu ID, tên/bí danh, placetype, lifecycle, chuỗi cha, tọa độ đại diện, nguồn geometry, snapshot ngày import, Git revision (nếu biết) và SHA-256 dữ liệu đầu vào. Dữ liệu thô trong thư mục tạm được xóa sau import. Có thể clone trước hoặc dùng bản export đã tải sẵn (thư mục chứa `data/`):

```sh
npm run sync:wof -- --source /path/to/whosonfirst-data-admin-vn
npm run sync:wof -- --output data/whosonfirst-test.sqlite
```

Lặp lại lệnh sync để cập nhật. Sau khi import thành công, chạy `docker compose restart demo` để mở SQLite mới. `WOF_MODE=observe` mặc định; đặt `WOF_MODE=off` trong .env rồi tạo lại demo để tắt. Chỉ mục chưa có hoặc không đọc được trả unavailable, không ngăn Nominatim xử lý. Không xóa volume hay import lại OSM.

### Đánh giá

- API health có trường whosonfirst với status ready/unavailable/disabled và snapshot.
- JSON geocode có `whosonfirst`: term, parentFallback, total, candidates (tối đa 5), snapshot, license. Tìm từ địa danh chi tiết tới rộng hơn theo tên/bí danh, so khớp theo dấu và không dấu; xét từng hierarchy riêng biệt. UI hiển thị mã WOF, placetype, tên cha, độ khớp, lifecycle và tọa độ đại diện. Kết quả gốc vẫn trong JSON copy.
- Không sử dụng bản ghi deprecated/funky; giữ lịch sử/superseded ở dạng historical để đánh giá địa chỉ cũ, unknown nếu trạng thái không rõ. Cờ current chỉ phản ánh dữ liệu nguồn, không chứng minh địa giới hiện hành tại Việt Nam. Placetype WOF không đồng nghĩa cấp xã/huyện/phường trong hệ thống hành chính Việt Nam. Không tự gán tọa độ số nhà từ centroid.
- CSV batch có thêm wof_status, wof_total, wof_ids, wof_term, wof_parent_fallback, wof_snapshot. Đối chiếu top 5 với bộ nhãn địa chỉ DRS ẩn danh; GeoNames và WOF có thể dùng chung nguồn gốc dữ liệu nên không xem hai kết quả khớp là hai chứng cứ độc lập.
- Nguồn và giấy phép: [Who’s On First / LICENSE](https://github.com/whosonfirst-data/whosonfirst-data-admin-vn/blob/master/LICENSE.md), [nguồn thành phần](https://github.com/whosonfirst/whosonfirst-sources/blob/master/sources/README.md). Dữ liệu tổng hợp từ nhiều nguồn, có yêu cầu attribution khác nhau; giữ các attribution khi sử dụng/phân phối, bao gồm GeoNames và Yahoo! GeoPlanet khi áp dụng.

Vẫn cần đo thời gian import, dung lượng thực tế và độ phủ địa giới sau sáp nhập trên máy UAT; WOF không yêu cầu tăng RAM/SSD cố định cho tới khi đo.

## Nâng cấp Hybrid — nhận diện hẻm, truy vấn và đối chiếu

Ví dụ `53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh`: giữ nguyên số nhà `53/5A`; phân tích `hẻm 53` + số nhà còn lại `5A` là **giả thuyết**, không phải dữ liệu xác minh. Tên Phú Nhuận không có tiền tố vẫn mơ hồ giữa quận cũ và phường mới.

- Query planner giữ truy vấn gốc, thử địa giới mới khi đủ chuỗi hành chính, và tạo biến thể số nhà/hẻm/đường cùng ngữ cảnh; Structured Search dùng tham số riêng của Nominatim thay vì kết hợp với `q`. Khi gặp ứng viên có đường tương thích và địa bàn hợp lý, có thể thử thêm biến thể dùng tên phường từ ứng viên. Đây là giả thuyết, không tự đổi địa chỉ khách hàng.
- Ánh xạ cục bộ theo Nghị quyết 1664 và 1685/NQ-UBTVQH15: giữ ba chuỗi cũ Bình Định → Gia Lai, thêm các phường cũ nguyên vẹn của Quận Phú Nhuận → Cầu Kiệu, Đức Nhuận, Phú Nhuận. Không chuyển toàn quận Phú Nhuận thành một phường; không ánh xạ phường cũ bị chia nếu thiếu dữ kiện. Chưa bao phủ cả nước.
- Mỗi lần tra thử tối đa 12 biến thể, tuần tự, giới hạn upstream khoảng 22 giây cho request geocode (bao gồm parser và thời gian trôi qua các bước local), mỗi HTTP Nominatim tối đa 8 giây. Nếu đã có phản hồi nhưng truy vấn sau lỗi/hết thời gian, JSON báo `searchStatus: partial`, không gợi ý tọa độ; lỗi upstream đầu tiên vẫn trả HTTP 503.
- Xếp hạng theo bằng chứng số nhà, tên đường/hẻm, cấp đối tượng và hành chính. Các trường `houseMatches`, `streetMatches`, `alleyMatches`, `administrativeMatch`, `validation`, `objectLevel`, `matchLevel` giúp phân biệt số nhà với tòa nhà, hẻm, đường và địa bàn. Giữ raw response ở `attempts[].results`, tham số structured, lỗi từng lượt và trạng thái hoàn tất. Xem/copy toàn bộ JSON từ UI.
- Chỉ đề xuất ứng viên khi duy nhất có bằng chứng khớp yêu cầu và chuỗi hành chính; `routingEligible: false` vẫn bắt buộc. Ví dụ kết quả OSM "Chung cư Nhiêu Tứ 1, Hẻm 53 Nhiêu Tứ, Phường Cầu Kiệu" có thể hỗ trợ truy vấn hẻm/phường tiếp theo, nhưng không chứng minh tọa độ nhà 53/5A.

### Kiểm tra ranh giới WOF (tùy chọn)

```sh
npm run sync:wof -- --include-boundaries
docker compose restart demo
curl -sS http://127.0.0.1:3000/api/health
```

Import hình học Polygon/MultiPolygon làm tăng dung lượng và thời gian đồng bộ. Kiểm tra `whosonfirst.boundaries` trong health; index cũ không chứa geometry vẫn chạy bình thường. JSON `whosonfirst.pointChecks` ghi kết quả point-in-polygon của tối đa 3 ứng viên Nominatim đối với các địa danh WOF cùng ngữ cảnh. Ranh giới cũ, thiếu hoặc bất nhất chỉ là bằng chứng tham khảo; không xác minh ranh giới chính thức 2025 hoặc số nhà.

### Reverse validation (tùy chọn)

Thực hiện mục [bật Reverse Validation](#bật-reverse-validation) để cấu hình và tạo lại demo.
Mặc định `off`. Nếu còn thời gian trong budget, backend gọi Nominatim /reverse cho ứng viên đứng đầu. JSON `reverseValidation` giữ phản hồi gốc và bằng chứng đối chiếu. Reverse chỉ trả đối tượng OSM phù hợp gần nhất, không khẳng định điểm đầu vào là số nhà; không đổi thứ hạng hoặc tự cấp quyền định tuyến. Không gọi reverse cho tọa độ fixture.

### Benchmark geocoding end-to-end

```sh
npm test
npm run benchmark:geocode -- examples/geocode-benchmark.json --url http://127.0.0.1:3000
# Hoặc chạy từ container với bộ nhãn cục bộ lưu trong thư mục data:
docker compose exec demo node scripts/benchmark-geocode.mjs /app/data/labeled-geocode.json --url http://127.0.0.1:3000
```

Tập mẫu mặc định chỉ dành cho smoke test fixture, không phải ground truth tọa độ hay kỳ vọng chính xác cho Nominatim thực tế. Để benchmark API Nominatim, cung cấp JSON gồm từng `address` và `expected` với `matchLevel` (string, array hoặc null), tọa độ chuẩn `lat`/`lon` nếu được xác minh, tùy chọn `maxDistanceMeters`, `status`, `routingEligible`. Báo cáo tách top candidate và suggested, coverage, cấp khớp, sai số Haversine P50/P95 và latency. Dữ liệu fixture không dùng tính sai số địa lý. Không đưa địa chỉ khách hàng hoặc tọa độ thật vào repo; đo trên tập nhãn nội bộ có quyền truy cập phù hợp, so sánh trước/sau cùng snapshot và cấu hình host. Không diễn giải tỷ lệ khớp cấp hẻm như độ chính xác số nhà.

### Cập nhật từ phiên bản cũ

Xem [quy trình nâng cấp](#4-nâng-cấp-từ-bản-đang-chạy). Giữ volume Nominatim; không cần build lại Libpostal nếu sidecar không thay đổi.
