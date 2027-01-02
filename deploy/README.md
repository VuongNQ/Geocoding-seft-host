# Deploy từng service (dành cho ITI)

Hai service deploy độc lập, mỗi service một thư mục, trên cùng một server hoặc hai server:

| Thư mục | Service | Database được cấp |
|---|---|---|
| [`nominatim/`](nominatim/) | Nominatim API, tìm tọa độ trên dữ liệu OSM | `nominatim`, cần extension PostGIS |
| [`geocoding/`](geocoding/) | Geocoding API và Redis | `geodata`, không cần extension |

Deploy Nominatim trước, vì Geocoding API gọi tới Nominatim. Chạy thử trên máy cá nhân không dùng thư mục này mà dùng `bash scripts/init-local.sh`.

## Cần có trước

- Linux, Git, Docker với Compose V2 ≥ 2.20.
- Từ Infra: hai database **rỗng**, kèm host, port, tên database, user và mật khẩu. User phải tạo được bảng và schema trong database của mình (tốt nhất là owner). Không cần quyền tạo database hoặc tạo role.
- Endpoint trực tiếp của PostgreSQL, không qua RDS Proxy hoặc PgBouncer: import giữ khóa trên một session.
- Kết nối mạng: cả hai server tới PostgreSQL; server Geocoding tới địa chỉ của Nominatim. `check` bên dưới kiểm tra từng kết nối.
- Internet trong lúc `build` và `init`, gồm Docker Hub, npm, kho gói Debian, `download.geofabrik.de`, `download.geonames.org`, `github.com`, `codeload.github.com`, `raw.githubusercontent.com`. Sau đó `start` không cần Internet.

Lấy mã nguồn vào một thư mục cố định trên mỗi server:

```sh
git clone <URL của repo> /opt/drs-geocoding
```

## 1. Nominatim

```sh
cd /opt/drs-geocoding/deploy/nominatim
cp .env.example .env && chmod 600 .env   # rồi điền .env
bash deploy.sh build
bash deploy.sh check
bash deploy.sh init     # import OSM, có thể mất nhiều thời gian
bash deploy.sh start
```

Các biến phải điền: `NOMINATIM_DB_HOST`, `NOMINATIM_DB_USER`, `NOMINATIM_DB_PASSWORD` và `NOMINATIM_BIND` (IP nội bộ của server này). Nominatim không có xác thực: không dùng IP public.

`init` chạy nền, đóng terminal không làm dừng import. Gọi lại `init` để xem tiếp; nếu import bị ngắt giữa chừng, `init` tự xóa phần dở dang rồi làm lại.

### Khi `check` báo thiếu extension `postgis`

Script tự tạo extension nếu user có quyền. Trên AWS RDS, việc này cần `rds_superuser` hoặc quyền được ủy nhiệm, nên user thường sẽ bị từ chối. Chọn một trong hai:

**Cách A: nhờ Infra cấp database đã bật PostGIS**, hoặc cấp user có `rds_superuser`. `hstore` thì script tự tạo được, `postgis_raster` không bắt buộc. Nếu Infra chỉ cần một lệnh để làm theo, trong database `nominatim`:

```sql
CREATE EXTENSION postgis;
```

**Cách B: chạy database của Nominatim trong container trên chính server Nominatim.** Không cần Infra làm gì thêm. Chỉ `geodata` nằm trên database được cấp. Dữ liệu OSM import lại được nên không cần backup, nhưng server cần khoảng 16 GB RAM và 100 GB SSD. Sửa `.env`:

```dotenv
COMPOSE_PROFILES=local-db
NOMINATIM_DB_HOST=nominatim-db
NOMINATIM_DB_PORT=5432
NOMINATIM_DB_USER=nominatim
NOMINATIM_DB_PASSWORD=<tự đặt, trước lần chạy đầu>
NOMINATIM_DB_SSLMODE=prefer
```

Dữ liệu nằm trong volume `drs-nominatim_nominatim-db-19`: không chạy `docker compose down -v`.

## 2. Geocoding API

```sh
cd /opt/drs-geocoding/deploy/geocoding
cp .env.example .env && chmod 600 .env   # rồi điền .env
bash deploy.sh build
bash deploy.sh check
bash deploy.sh init     # danh mục hành chính, ranh giới, GeoNames, Who's On First
bash deploy.sh start
```

Các biến phải điền: `GEODATA_DB_HOST`, `GEODATA_DB_USER`, `GEODATA_DB_PASSWORD`, `NOMINATIM_URL` và `GEOCODE_API_KEY` (tạo bằng `openssl rand -hex 24`).

- `NOMINATIM_URL` là địa chỉ mà server này gọi được: `http://<NOMINATIM_BIND>:8080`, hoặc domain nội bộ nếu mạng không cho gọi trực tiếp. Hai service chung một server vẫn dùng IP nội bộ, không dùng `127.0.0.1`.
- `init` không cần Nominatim, nên chạy được trong lúc Nominatim còn import.
- API mặc định chỉ mở ở `127.0.0.1:3000`, dành cho reverse proxy trên cùng server. Đổi bằng `API_BIND`.

## Kiểm tra

`bash deploy.sh status` ở mỗi thư mục. Ở Geocoding, mọi mục phải là `ready`. Thử một địa chỉ:

```sh
curl -fsS http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' -H 'X-API-Key: <GEOCODE_API_KEY>' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định","external_ref":"HD001"}'
```

`/api/live` chỉ cho biết API còn chạy; `/api/health` trả 503 khi Nominatim chưa sẵn sàng. Dùng `/api/live` nếu cần tự động restart.

## Deploy bản mới và rollback

```sh
git pull --ff-only          # rollback: git switch --detach <commit trước đó>
bash deploy.sh update       # trong thư mục của service cần cập nhật; cần Internet để build
```

- Database giữ nguyên. Chỉ sửa `.env` thì chạy `bash deploy.sh start`.
- So `.env.example` với `.env` để bổ sung biến mới.
- Server không có Internet: build ở nơi khác, đẩy lên registry nội bộ, đặt `NOMINATIM_SERVICE_IMAGE`, `GEOCODING_IMAGE`, `GEOCODING_DATA_IMAGE` trong `.env`, rồi `docker compose pull` và `bash deploy.sh start`.
- Container tự chạy lại sau khi server khởi động lại.

Database `geodata` chứa lựa chọn của người vận hành (schema `confirmations`), không import lại được: cần bật backup tự động cho database này.

## Lỗi thường gặp

| Thông báo | Cách xử lý |
|---|---|
| `PostgreSQL does not answer` | Sai host/port, hoặc mạng chưa cho server này tới PostgreSQL |
| `no pg_hba.conf entry ... no encryption` | Đặt `*_DB_SSLMODE=require` |
| `MISSING: CREATE EXTENSION postgis` | [Cách A hoặc B](#khi-check-báo-thiếu-extension-postgis) |
| `may not create tables` / `may not create schemas` | Nhờ Infra đặt user làm owner của database |
| `database ... is not empty` | Database được cấp đang có dữ liệu khác: xin database rỗng |
| `MISSING NOMINATIM_URL` | Nominatim chưa `start`, sai địa chỉ, hoặc mạng giữa hai server bị chặn |
| `MISSING PBF_URL`, `GEONAMES_URL`, ... | Chưa có Internet. Có thể chép file vào `data/` của service rồi đặt biến thành `./data/<file>` |
