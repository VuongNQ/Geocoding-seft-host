# DRS Geocoding Demo

Demo tra cứu địa chỉ Việt Nam với Nominatim self-host. Giao diện hiển thị địa chỉ chuẩn hóa, truy vấn theo địa giới cũ/mới, cấp đối tượng, tọa độ và kết quả đối chiếu địa bàn. Có thể chạy một danh sách CSV qua cùng API.

## Chạy thử ngay với dữ liệu mẫu

Cài Node.js 24 trở lên. Chế độ mặc định dùng dữ liệu giả lập và chạy được khi không có Docker hoặc kết nối Internet.

```sh
npm start
```

Mở [http://127.0.0.1:3000](http://127.0.0.1:3000). Các ca mẫu minh họa tìm được thôn, chỉ tìm được vùng hành chính, và có địa danh trùng tên ở sai xã. Giao diện và API luôn đánh dấu chế độ giả lập. Tọa độ trong chế độ này là dữ liệu minh họa.

## Chạy với Nominatim và dữ liệu Việt Nam

Cấu hình VM PoC đề xuất là Ubuntu 24.04 LTS, 4 vCPU, RAM 16 GB, SSD 100 GB. Cài Docker Engine cùng Compose V2 trên server. Máy cần tải image từ Docker Hub, PBF từ Geofabrik và các dữ liệu khởi tạo do image yêu cầu. Đo lại RAM, dung lượng và thời gian trên lần import thực tế.

Để chạy đủ cả GeoNames và Nominatim, tạo chỉ mục SQLite bằng Node.js ở mục [Đối chiếu địa danh với GeoNames](#đối-chiếu-địa-danh-với-geonames). Có thể chuẩn bị SQLite trước hoặc trong thời gian import OSM.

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

Chạy lệnh sau khi API đã sẵn sàng (Node.js 24 trở lên).

```sh
npm run batch -- examples/addresses.csv results.csv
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

Chỉ mục `data/geonames.sqlite` được tạo bằng Node.js và được API đọc ở chế độ chỉ đọc.

### Môi trường cần chuẩn bị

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

Sau khi chạy lệnh import mặc định, kiểm tra file trên host:

```sh
ls -lh data/geonames.sqlite
```

Lần đầu khởi động service:

```sh
docker compose config --quiet
docker compose up --build -d
docker compose logs -f nominatim
```

Với service đang chạy, sau mỗi lần đồng bộ GeoNames, khởi động lại riêng demo để mở chỉ mục mới:

```sh
docker compose restart demo
docker compose exec demo ls -lh /app/data/geonames.sqlite
```

Compose mount thư mục `./data` của host vào `/app/data` ở chế độ chỉ đọc. Container đọc `/app/data/geonames.sqlite`. Cổng mặc định của UI/API là 3000. Nếu đổi `DEMO_PORT`, dùng cổng thực tế cho các lệnh sau:

```sh
curl -sS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định"}'
```

Kiểm tra `ready: true` ở health API cho Nominatim, và đối tượng `geonames` có `snapshot.date`, `snapshot.sha256` cùng trạng thái `found`, `ambiguous` hoặc `no_match` ở geocode API. `unavailable` cho biết chưa mở được chỉ mục hoặc gặp lỗi đọc. `disabled` cho biết chế độ quan sát đã tắt. Khi UI báo thiếu chỉ mục, kiểm tra file ở cả host và container rồi restart demo. Không cần dừng hoặc import lại Nominatim cho lần cập nhật GeoNames.

Nếu chạy fixture tại host, dùng `npm start` với Node.js 24 và chỉ mục mặc định sau khi import bằng lệnh sync:geonames. GeoNames lúc đó dùng dữ liệu thật, tọa độ do fixture geocoder trả về là giả lập.

Script đọc VN.txt, chọn lớp A (hành chính) và P (điểm dân cư), lưu ID, tên, bí danh, chuỗi địa bàn cha khi có, ngày trích xuất và SHA-256 của ZIP. Chỉ mục mới thay file cũ sau khi build thành công. Có thể chạy lại script theo lịch của host; hiện repo chưa tự cài đặt lịch đồng bộ. Giữ lại bản ZIP hoặc lưu checksum nếu cần tái hiện benchmark.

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

Cấu hình PoC hiện có (4 vCPU, 16 GB RAM, SSD 100 GB) là điểm khởi đầu. Dự trù thêm vài GB đĩa cho model/image và vài GB RAM cho Libpostal/build; cần đo trên host, đặc biệt nếu Nominatim đang import. Docker Compose V2, kết nối tới GitHub và Debian package mirror khi build. Dockerfile có xử lý arm64 bằng --disable-sse2; chưa xác nhận build thực tế trên Apple Silicon hoặc amd64 trong lượt này.

Không cần cài Python/libpostal trên host khi chạy Docker. Không mở port 8081 ra ngoài host. Với service Nominatim đang chạy:

```sh
# Chạy mode nhẹ (mặc định)
docker compose up -d --build --no-deps demo
# Bật sidecar hybrid: cập nhật ADDRESS_PARSER_MODE=hybrid trong .env
docker compose --profile hybrid up -d --build address-parser
docker compose up -d --build --no-deps demo
docker compose --profile hybrid ps
docker compose logs -f address-parser
docker compose --profile hybrid exec address-parser python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8081/health').read().decode())"
```

Không chạy down -v hay xóa volume Nominatim. Quay về rules bằng cách đặt ADDRESS_PARSER_MODE=rules trong .env, tạo lại demo và chạy `docker compose --profile hybrid stop address-parser`.

```sh
curl -sS http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' \
  -d '{"address":"53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh"}'
```

UI có phần Phân tích địa chỉ; JSON copy chứa components, sources, unclassified, detailIndexes, modelStatus (ok/empty/unavailable/disabled), model, durationMs, GeoNames, Who’s On First và raw Nominatim responses. Phú Nhuận không có tiền tố hành chính được giữ là tên chưa phân loại vì có thể chỉ địa bàn cũ hoặc phường mới. Không tự suy ra phường từ số nhà.

### Benchmark parser

```sh
npm test
npm run benchmark:parser
# Dùng sidecar nội bộ từ demo (không cần expose parser).
# Dockerfile demo có scripts và examples để chạy benchmark.
docker compose exec -e LIBPOSTAL_URL=http://address-parser:8081 demo node scripts/benchmark-parser.mjs
```

Tập mẫu nhỏ chỉ kiểm thử chức năng. Thay bằng JSON cục bộ gồm các item `{address, expected}`, với expected là các field có nhãn chính xác (null nếu chưa xác định). Có thể chạy trên host: `npm run benchmark:parser -- /path/to/labeled.json`, hoặc mount dữ liệu vào thư mục data đã có và truyền đường dẫn trong container. Nếu có LIBPOSTAL_URL, script so sánh rules/hybrid, ghi số trường khớp, tỷ lệ khớp toàn bộ (exact/rows), trạng thái model, P50/P95 latency. Hybrid unavailable làm lệnh exit 1. Không xuất địa chỉ thô trong báo cáo tổng hợp. Không sử dụng thông tin khách hàng thật trong repo; chuẩn bị 1.000–5.000 địa chỉ đã ẩn danh để đo trước khi dùng production. Số liệu chưa phải benchmark GeoNames/Nominatim hay độ chính xác tọa độ.

### Khắc phục lỗi build Libpostal trên ARM64

Nếu bản cũ lỗi `pip wheel postal==1.1.11` tại `pyneardupe.c` (thiếu `libpostal_near_dupe_hash_options_t`), cập nhật nhánh tính năng. Dockerfile mới biên dịch C bridge chỉ gọi parser của Libpostal; không build Python wheel hay chức năng near-dupe. Build đã có smoke test thực sự với model trước khi hoàn tất image.

```sh
git pull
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
git pull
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
npm run sync:wof
docker compose up -d --no-deps --build demo
```

Lệnh clone shallow dữ liệu Việt Nam từ repo chính thức, đọc bản GeoJSON chính (bỏ file hình học alternate), dựng `data/whosonfirst.sqlite` và thay thế file cũ nguyên tử sau khi thành công. Mặc định không tải hình học vào SQLite; chỉ lưu ID, tên/bí danh, placetype, lifecycle, chuỗi cha, tọa độ đại diện, nguồn geometry, snapshot ngày import, Git revision (nếu biết) và SHA-256 dữ liệu đầu vào. Dữ liệu thô trong thư mục tạm được xóa sau import. Có thể clone trước hoặc dùng bản export đã tải sẵn (thư mục chứa `data/`):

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

Đặt `REVERSE_VALIDATION_MODE=observe` trong .env rồi tạo lại demo:
```sh
docker compose up -d --build --no-deps demo
```
Mặc định `off`. Nếu còn thời gian trong budget, backend gọi Nominatim /reverse cho ứng viên đứng đầu. JSON `reverseValidation` giữ phản hồi gốc và bằng chứng đối chiếu. Reverse chỉ trả đối tượng OSM phù hợp gần nhất, không khẳng định điểm đầu vào là số nhà; không đổi thứ hạng hoặc tự cấp quyền định tuyến. Không gọi reverse cho tọa độ fixture.

### Benchmark geocoding end-to-end

```sh
npm test
npm run benchmark:geocode -- examples/geocode-benchmark.json --url http://127.0.0.1:3000
# Hoặc chạy từ container với bộ nhãn cục bộ lưu trong thư mục data:
docker compose exec demo node scripts/benchmark-geocode.mjs /app/data/labeled-geocode.json --url http://127.0.0.1:3000
```

Tập mẫu kiểm thử chức năng không phải ground truth tọa độ. Cung cấp JSON gồm từng `address` và `expected` với `matchLevel` (string, array hoặc null), tọa độ chuẩn `lat`/`lon` nếu được xác minh, tùy chọn `maxDistanceMeters`, `status`, `routingEligible`. Báo cáo tách top candidate và suggested, coverage, cấp khớp, sai số Haversine P50/P95 và latency. Dữ liệu fixture không dùng tính sai số địa lý. Không đưa địa chỉ khách hàng hoặc tọa độ thật vào repo; đo trên tập nhãn nội bộ có quyền truy cập phù hợp, so sánh trước/sau cùng snapshot và cấu hình host. Không diễn giải tỷ lệ khớp cấp hẻm như độ chính xác số nhà.

### Cập nhật từ phiên bản cũ

```sh
git switch feature/hybrid-address-parser
git pull --ff-only
docker compose up -d --build --no-deps demo
```

Giữ volume Nominatim hiện có, không chạy down -v. Không cần build lại Libpostal nếu không thay đổi sidecar. WOF boundary và reverse là tùy chọn; có thể chạy Node rules hoặc Hybrid.
