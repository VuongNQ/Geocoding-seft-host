# DRS Geocoding Service

Service tự vận hành (self-host) đổi địa chỉ Việt Nam thành tọa độ cho hệ thống DRS. Service nhận địa chỉ dạng chữ, kể cả địa giới trước sáp nhập, đổi sang xã/tỉnh hiện hành, tìm trên Nominatim/OpenStreetMap rồi chấm điểm và đối chiếu kết quả. Địa chỉ không được gửi tới dịch vụ geocoding bên ngoài.

> Tọa độ trả về là **ứng viên cần xác minh**, phần lớn ở mức xã/phường hoặc thôn, không phải vị trí số nhà. `routingEligible` luôn là `false`.

## Kiến trúc

```mermaid
flowchart LR
  client["101-hds-drs-map<br/>UI, batch"] -->|HTTP :3000| demo

  subgraph compose["Docker Compose"]
    demo["demo<br/>API + UI, Node.js 24"]
    nominatim["nominatim<br/>Geocoder OSM"]
    db[("nominatim-db<br/>PostgreSQL/PostGIS<br/>nominatim, geodata")]
    redis[("redis<br/>cache")]
    init["4 job init<br/>chạy một lần"]
    demo -->|tìm tọa độ| nominatim
    nominatim --> db
    demo <-->|kết quả đã tra| redis
    demo -->|đổi địa giới, đối chiếu| db
    init -->|tải và import| db
  end
```

| Thành phần | Nhiệm vụ |
|---|---|
| `demo` | API và UI. Phân tích địa chỉ, lập truy vấn, chấm điểm, đối chiếu |
| `nominatim` | Tìm trên dữ liệu OSM Việt Nam; nguồn duy nhất của tọa độ |
| `geodata-db` | Tùy chọn: PostgreSQL riêng cho `geodata`, bật bằng [`GEODATA_DB_HOST=geodata-db`](docs/operations.md#container-riêng-cho-geodata) |
| `nominatim-db` | PostgreSQL/PostGIS chứa database `nominatim` (OSM) và `geodata` (bốn nguồn dưới đây); có thể thay bằng [server riêng](docs/operations.md#database-của-nominatim) |
| `redis` | Cache kết quả; Redis lỗi thì API vẫn chạy |
| `admin-init` | Import schema `admin`: danh mục và quan hệ địa giới cũ–mới |
| `vn-polygon-init` | Import schema `vn_polygon`: ranh giới 34 tỉnh/thành, 3.321 xã/phường/đặc khu |
| `geonames-init`, `wof-init` | Import schema `geonames` và `wof` (Who’s On First) để đối chiếu địa danh |

Một địa chỉ đi qua: **chuẩn hóa và phân tích → đổi địa giới cũ sang mới → lập và chạy các truy vấn Nominatim → chấm điểm ứng viên → đối chiếu ranh giới xã → trả kết quả**. Chi tiết và cấu trúc mã nguồn: [docs/architecture.md](docs/architecture.md).

## Cài đặt nhanh

Yêu cầu: Git, Docker với Compose V2 ≥ 2.20, khoảng 16 GB RAM và 100 GB SSD cho lần import OSM đầu tiên. Máy host không cần Node.js.

**1. Lấy mã nguồn**

```sh
git clone https://github.com/VuongNQ/Geocoding-seft-host.git
cd Geocoding-seft-host
```

**2. Tạo cấu hình**

```sh
test -f .env || cp .env.example .env
```

Mở `.env` và sửa hai biến:

```dotenv
NOMINATIM_DB_PASSWORD=<mật khẩu riêng của bạn>
ADMIN_RESOLVER_MODE=apply
```

`ADMIN_RESOLVER_MODE=apply` bật chuyển đổi địa giới toàn quốc và lọc kết quả lệch xã; file mẫu để `legacy`.

**3. Khởi động** (macOS, Linux, WSL)

```sh
bash scripts/start-stack.sh
```

Windows PowerShell: `docker compose up -d --build --remove-orphans demo nominatim`

**4. Chờ import và kiểm tra**

Lần đầu Nominatim phải import OSM, có thể mất nhiều thời gian. Theo dõi bằng `docker compose logs -f nominatim`. Khi xong, health trả `"ready":true`:

```sh
curl http://127.0.0.1:3000/api/health

curl http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định","external_ref":"HD001"}'
```

Trong health, `administrative.status`, `vnPolygon.status`, `geonames.status` và `whosonfirst.status` cũng phải là `ready`. UI ở <http://127.0.0.1:3000>.

Các bước 2 và 3 có thể thay bằng `bash scripts/init-local.sh`: script tạo `.env` với mật khẩu ngẫu nhiên rồi khởi động. Database `nominatim` và `geodata` được tạo tự động.

**Deploy lên server** với database được cấp sẵn, từng service riêng: [deploy/README.md](deploy/README.md).

Hướng dẫn từng hệ điều hành, máy ít RAM và nâng cấp: [docs/installation.md](docs/installation.md). Khi có lỗi: [docs/troubleshooting.md](docs/troubleshooting.md).

**Chỉ thử API/UI bằng dữ liệu giả lập**, không cần Docker (Node.js ≥ 24): `npm ci && npm start`.

## Script vận hành

| Script | Khi nào chạy |
|---|---|
| `scripts/init-local.sh` | Cài lần đầu trên máy cá nhân |
| `deploy/*/deploy.sh` | Trên server, deploy riêng [từng service](deploy/README.md) |
| `scripts/start-stack.sh` | Cài lần đầu, sau khi sửa `.env` hoặc cập nhật mã nguồn |
| `scripts/upgrade-postgres.sh` | Một lần, khi máy còn volume `nominatim-db` hoặc `geodata-db` của PostgreSQL 16 |
| `scripts/migrate-nominatim-db.sh` | Một lần, khi máy còn dùng volume `nominatim-data` của bản cũ |
| `scripts/nominatim-start.sh` | Không chạy tay: container `nominatim` tự chạy khi khởi động |

Gọi bằng `bash`, không dùng `sh`. Nếu nâng cấp từ bản cũ, [kiểm tra volume](docs/installation.md#kiểm-tra-volume-trước-khi-up) trước khi chạy `start-stack.sh` hoặc `docker compose up`.

## API

| Endpoint | Dùng cho |
|---|---|
| `POST /api/geocode` | 101-hds-drs-map gọi, mỗi request một địa chỉ |
| `POST /api/geocode/compact` | Kết quả rút gọn kèm địa chỉ đã cập nhật |
| `POST /api/geocode/raw` | Toàn bộ truy vấn, ứng viên và bằng chứng |
| `POST /api/address/convert` | Đổi địa chỉ cũ ↔ mới |
| `GET /api/health` | Trạng thái service và các nguồn dữ liệu |

Service chỉ mở ở `127.0.0.1`. Đặt `GEOCODE_API_KEY` trước khi cho máy khác truy cập. Request, response và mã lỗi: [docs/api.md](docs/api.md).

## Phát triển

```sh
npm ci
npm test
npm run typecheck
npm run format:check
```

## Tài liệu

| Tài liệu | Nội dung |
|---|---|
| [Kiến trúc](docs/architecture.md) | Thành phần, luồng xử lý, cấu trúc mã nguồn |
| [Cài đặt và nâng cấp](docs/installation.md) | macOS, Windows, Linux; kiểm tra sau cài; nâng cấp |
| [Deploy từng service](deploy/README.md) | Dành cho ITI: Nominatim và Geocoding API trên database được cấp |
| [Deploy cho DevOps](docs/deployment.md) | Deploy lần đầu và bản mới, kiểm tra, rollback, backup |
| [Cấu hình](docs/configuration.md) | Mọi biến `.env`, cấu hình khuyến nghị, cache |
| [API](docs/api.md) | Request, response, trạng thái, lưu lựa chọn của người vận hành |
| [Cách tra cứu và chấm điểm](docs/geocoding.md) | Phân tích địa chỉ, truy vấn, Confidence Score |
| [Nguồn dữ liệu](docs/data-sources.md) | Catalog hành chính, GIS, GeoNames, WOF, giấy phép |
| [Vận hành](docs/operations.md) | Cập nhật dữ liệu, bổ sung tên đường, sao lưu |
| [Khắc phục lỗi](docs/troubleshooting.md) | Lỗi thường gặp theo triệu chứng và nền tảng |
| [Phát triển, kiểm thử, benchmark](docs/development.md) | Chạy trên host, batch CSV, đo chất lượng |

## Lưu ý

- Không chạy `docker compose down -v`: lệnh này xóa cả database OSM và lựa chọn đã lưu.
- Không commit `.env` hoặc địa chỉ thật. Để dữ liệu thật trong `data/private/`, thư mục đã được Git bỏ qua.
- Dữ liệu bản đồ © OpenStreetMap contributors, giấy phép ODbL. Giấy phép các nguồn khác: [docs/data-sources.md](docs/data-sources.md).
