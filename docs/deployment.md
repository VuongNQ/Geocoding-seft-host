# Deploy cho DevOps

> Deploy riêng từng service với database được cấp sẵn (AWS RDS): xem [deploy/README.md](../deploy/README.md). Trang này dành cho cách chạy tất cả trên một server bằng `compose.yaml` ở thư mục gốc.

Quy trình deploy trên server Linux bằng Docker Compose. Cài đặt từng hệ điều hành: [installation.md](installation.md). Cập nhật dữ liệu và chuyển server PostgreSQL: [operations.md](operations.md).

## Deploy có tạo lại database không?

**Không, miễn là volume còn nguyên.** Database nằm trong volume Docker, không nằm trong image hay container. Database chỉ được tạo và import khi chưa có.

| Tình huống | Database |
|---|---|
| Chạy lại `bash scripts/start-stack.sh`, build lại image | Giữ nguyên |
| `docker compose down` rồi khởi động lại | Giữ nguyên, API gián đoạn |
| `docker compose down -v`, `docker volume rm`, `docker volume prune -a` | **Mất dữ liệu** |
| Đổi tên Compose project hoặc tên thư mục checkout | Tạo mới, vì tên volume có tiền tố là tên project. Volume cũ vẫn còn |
| Chuyển sang server khác | Tạo mới, vì volume không đi theo |

Dữ liệu OSM, GeoNames, WOF, GIS và catalog hành chính import lại được. **Lựa chọn xác nhận của người vận hành** (schema `confirmations` trong database `geodata`) thì không, nên phải [backup](#backup-và-restore).

## Quy tắc cho pipeline

1. **Dùng một thư mục cố định**, ví dụ `/opt/drs-geocoding`. Không checkout mỗi bản vào một thư mục mới: container đang mount `./data` và `scripts/nominatim-start.sh` từ thư mục này.
2. **Cố định tên project** bằng `COMPOSE_PROJECT_NAME` trong `.env`. Server đã chạy sẵn thì phải giữ đúng tên hiện tại, xem bằng `docker compose ls`.
3. **Không chạy `git clean -fdx`**: `.env` và `data/` không nằm trong Git nên sẽ bị xóa.
4. **Không chạy** `docker compose down -v` hoặc `docker volume prune -a`.
5. Không in output của `docker compose config` ra log pipeline vì có mật khẩu. Chỉ kiểm tra cú pháp bằng `docker compose config --quiet`.

## Deploy lần đầu

Server cần Git, Docker Compose V2 ≥ 2.20, khoảng 4 vCPU, 16 GB RAM, 100 GB SSD và HTTPS ra Internet ([chi tiết](installation.md#chuẩn-bị-môi-trường)).

```sh
git clone https://github.com/VuongNQ/Geocoding-seft-host.git /opt/drs-geocoding
cd /opt/drs-geocoding
cp .env.example .env
chmod 600 .env
```

Sửa các biến sau trong `.env`:

```dotenv
COMPOSE_PROJECT_NAME=drs-geocoding
NOMINATIM_DB_PASSWORD=<mật khẩu riêng>
ADMIN_RESOLVER_MODE=apply
# Bắt buộc khi có máy khác gọi API: ít nhất 24 ký tự, client gửi qua header X-API-Key.
GEOCODE_API_KEY=<chuỗi ngẫu nhiên>
```

Đặt mật khẩu trước lần chạy đầu. PostgreSQL chỉ đọc mật khẩu khi tạo volume; sửa `.env` sau đó không đổi mật khẩu trong database.

```sh
bash scripts/start-stack.sh
docker compose logs -f nominatim
```

Lần đầu phải import OSM nên có thể mất nhiều thời gian. Trong lúc này `/api/health` trả HTTP 503. Khi xong, làm phần [kiểm tra sau deploy](#kiểm-tra-sau-deploy).

## Deploy bản mới

Backup `geodata` trước, rồi lấy mã nguồn:

```sh
cd /opt/drs-geocoding
git rev-parse HEAD   # ghi lại để rollback
git pull --ff-only
docker compose config --quiet
```

So sánh `.env.example` với `.env` để bổ sung biến mới, rồi chọn lệnh theo phần thay đổi:

| Thay đổi | Lệnh |
|---|---|
| Chỉ `src/`, `public/`, `package*.json` hoặc `Dockerfile` | `docker compose up -d --build --no-deps demo` |
| `compose.yaml`, `.env`, `sources/`, script import, `Dockerfile.data`, `Dockerfile.db`, hoặc không chắc | `bash scripts/start-stack.sh` |
| `scripts/nominatim-start.sh` | `bash scripts/start-stack.sh`, rồi `docker compose up -d --no-deps --force-recreate nominatim` |

- `demo` chỉ có một container, nên API gián đoạn ngắn khi thay container.
- `start-stack.sh` chạy lại bốn job `*-init`. Job thấy dữ liệu đã có thì dùng lại rồi thoát với mã 0. Muốn nạp dữ liệu mới, dùng `--force` theo [hướng dẫn cập nhật dữ liệu](operations.md#cập-nhật-dữ-liệu).
- `docker compose restart` không áp dụng `.env` mới.
- Server còn volume của PostgreSQL 16 hoặc volume `nominatim-data`: [kiểm tra volume](installation.md#kiểm-tra-volume-trước-khi-up) trước khi khởi động.

## Kiểm tra sau deploy

```sh
docker compose ps -a
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' \
  -H 'X-API-Key: <GEOCODE_API_KEY>' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định","external_ref":"HD001"}'
```

- Bốn job `*-init` ở trạng thái `Exited (0)`, các service còn lại đang chạy.
- Health trả HTTP 200 và `"ready":true`. Trường này chỉ nói về Nominatim.
- `database.status`, `administrative.status`, `vnPolygon.status`, `geonames.status` và `whosonfirst.status` đều là `ready`.

Pipeline nên kiểm tra cả các trường `status`, không chỉ mã HTTP. Khi có lỗi, xem [troubleshooting.md](troubleshooting.md).

## Rollback

```sh
git switch --detach <commit trước đó>
bash scripts/start-stack.sh
```

Rollback mã nguồn không đụng tới volume. Để deploy tiếp sau đó: `git switch main` rồi `git pull --ff-only`. Nếu bản vừa deploy có nâng major PostgreSQL, đọc [nâng cấp PostgreSQL](operations.md#nâng-cấp-postgresql) trước khi rollback.

## Backup và restore

`DB_SERVICE` là container chứa `geodata`: `geodata-db` nếu `.env` có `GEODATA_DB_HOST=geodata-db`, còn mặc định là `nominatim-db`. Nếu đổi `GEODATA_DB_NAME`, thay `geodata` trong lệnh.

```sh
DB_SERVICE=nominatim-db
mkdir -p /opt/backup
docker compose exec -T "$DB_SERVICE" sh -c 'pg_dump -U "$POSTGRES_USER" -d geodata -Fc' \
  > "/opt/backup/geodata-$(date +%F-%H%M).dump"
```

Kiểm tra lệnh kết thúc với mã 0 và chép file sang máy khác. Bản dump có thể chứa địa chỉ, cần giới hạn quyền truy cập.

Restore **ghi đè** các bảng có trong bản dump. Database `geodata` phải tồn tại:

```sh
docker compose stop demo
docker compose exec -T "$DB_SERVICE" sh -c \
  'pg_restore -U "$POSTGRES_USER" -d geodata --clean --if-exists --no-owner --single-transaction' \
  < /opt/backup/<file>.dump
docker compose up -d --no-deps demo
```

Database `nominatim` có thể import lại từ OSM. Nếu đã nạp tên đường bằng `sync:roads`, giữ file CSV để nạp lại.

## Khởi động lại server

`compose.yaml` không đặt restart policy, nên container **không tự chạy lại** sau khi server hoặc Docker khởi động lại. Chạy lại `bash scripts/start-stack.sh`, hoặc cho systemd gọi script này sau `docker.service`.

## Mạng

API chỉ mở ở `127.0.0.1:${DEMO_PORT}`. Để máy khác gọi được, đặt reverse proxy nội bộ có HTTPS phía trước và đặt `GEOCODE_API_KEY`. Không mở port của `redis`, `nominatim` và PostgreSQL ra ngoài server.

## PostgreSQL ngoài Docker

Nên cân nhắc cho production để vòng đời dữ liệu tách khỏi Docker trên server ứng dụng. Đặt `NOMINATIM_DB_*` và, nếu tách riêng, `GEODATA_DB_*`; `start-stack.sh` sẽ không khởi động container database không dùng đến. Yêu cầu về quyền và extension: [dùng server PostgreSQL khác](operations.md#dùng-server-postgresql-khác). Khi đó backup bằng công cụ của server PostgreSQL thay cho lệnh `docker compose exec` ở trên.
