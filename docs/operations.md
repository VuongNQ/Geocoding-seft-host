# Vận hành

Khởi động theo mode, cập nhật dữ liệu, bổ sung tên đường, sao lưu. Khi có lỗi, xem [troubleshooting.md](troubleshooting.md).

## Chọn lệnh khởi động theo mode

Sửa `.env` bằng editor trước, sau đó chọn đúng dòng. Các lệnh Compose một dòng sau chạy được trên macOS, Linux và PowerShell. Chỉ dùng `--no-deps` khi index/dependency đã sẵn sàng.

| `GEOCODER_MODE` | Khởi động / cập nhật | Dừng Nominatim khi không dùng |
|---|---|---|
| `nominatim` | `docker compose up -d --build --remove-orphans demo nominatim` | |
| `off` hoặc `fixture` | `docker compose up -d --build demo nominatim-db` | `docker compose stop nominatim` |

`nominatim-db` vẫn chạy ở mọi mode vì chứa database `geodata`. Khi `geodata` nằm ở [server riêng](#dùng-server-riêng-cho-geodata) hoặc cả hai database dùng [server khác](#dùng-server-postgresql-khác), bỏ `nominatim-db` khỏi lệnh.

`off` chỉ tắt geocoder. Có thể đặt các mode nguồn dữ liệu thành off độc lập khi chỉ cần chuyển đổi hành chính.

Biến đã export trong shell có thể ghi đè `.env` của Compose. Nếu sửa `.env` nhưng mode không đổi, kiểm tra các biến shell và `docker compose config --environment` trên máy riêng; output có thể chứa secret, không đưa nguyên output vào ticket/log công khai. `docker compose restart demo` chỉ khởi động lại process với environment cũ; dùng `up -d` để áp dụng `.env` mới.

## Cập nhật dữ liệu

| Dữ liệu | Lệnh cập nhật bằng Docker |
|---|---|
| GeoNames | `docker compose run --rm --no-deps geonames-init --force` |
| WOF (tên + boundary) | `docker compose run --rm --no-deps -e WOF_INCLUDE_BOUNDARIES=true wof-init --force` |
| WOF (chỉ tên) | `docker compose run --rm --no-deps -e WOF_INCLUDE_BOUNDARIES=false wof-init --force` |
| GIS Việt Nam | `docker compose run --rm --build --no-deps vn-polygon-init --force` rồi `docker compose restart demo` |
| Liên kết địa giới | `docker compose run --rm --build --no-deps admin-init --force`; restart demo. Snapshot được cố định theo revision, nâng revision bằng PR. |
| OSM/Nominatim | Snapshot hoặc replication; không liên quan database `geodata` |
| Tên đường, hẻm tự bổ sung | `npm run sync:roads -- <file.csv> --apply`, xem [hướng dẫn](#bổ-sung-tên-đường-hẻm-vào-nominatim) |

Refresh thủ công bằng `--force` yêu cầu tải/import lại ngay cả khi đã có index hợp lệ hoặc mode off. Nếu cần build image init mới trước refresh, thêm `--build` vào `docker compose run`. Chỉ bật WOF name-only khi thực sự muốn bỏ boundary; giữ .env nhất quán với cấu hình đó, nếu không lần up tiếp theo sẽ lại tự nâng cấp boundary.

Có thể chạy hai refresh khác nguồn song song; chỉ restart demo sau khi **cả hai lệnh đã thành công**:

```sh
docker compose run --rm --no-deps geonames-init --force
docker compose run --rm --no-deps wof-init --force
docker compose restart demo
```

Một job thất bại không làm đổi dữ liệu cũ. Init chỉ kiểm tra reuse, không tự lên lịch làm mới snapshot; cập nhật là thao tác vận hành riêng. Không cần build lại demo nếu chỉ đổi dữ liệu. Giữ snapshot/checksum nếu cần tái hiện benchmark.

Dùng dữ liệu đã tải sẵn (file/checkout phải nằm trong ./data để container truy cập được):

```sh
docker compose run --rm --no-deps geonames-init --force --zip /app/data/VN.zip
docker compose run --rm --no-deps wof-init --force --source /app/data/wof-vn
docker compose restart demo
```

Thư mục `./data/wof-vn` phải chứa thư mục con `data/` của bộ export WOF. Các lệnh `npm run sync:geonames` và `npm run sync:wof` vẫn được hỗ trợ cho dev/benchmark chạy trên host, không bắt buộc khi triển khai Docker.

Với OSM, `UPDATE_MODE=none` giữ snapshot PoC; đổi `PBF_URL` không đồng nghĩa tự import lại DB đã tồn tại. Để thử một PBF mới độc lập, dùng Compose project/port khác và volume mới, không xóa DB đang chạy. Sau khi nghiệm thu, có thể đánh giá replication bằng `UPDATE_MODE=continuous` và áp dụng có kiểm soát với backup, kiểm tra `dataUpdated` qua API health. Để benchmark có thể lặp lại, lưu snapshot PBF, checksum, image digest đã kiểm chứng và giữ `UPDATE_MODE=none`.

### Bổ sung tên đường, hẻm vào Nominatim

Dùng khi OSM thiếu tên đường hoặc thiếu hẻm. Dữ liệu chỉ nằm trong Nominatim của bạn, không đưa lên openstreetmap.org. Cần Node 24 và Docker trên host, Nominatim đang chạy.

1. Chép `examples/duong-hem-mau.csv` thành `data/private/duong-hem.csv` (thư mục này không vào Git) rồi điền, mỗi dòng một đường/hẻm. Giữ một file duy nhất cho mọi thành phố.
2. Kiểm tra, chưa thay đổi database: `npm run sync:roads -- data/private/duong-hem.csv`
3. Sửa các lỗi và cảnh báo, rồi nạp: `npm run sync:roads -- data/private/duong-hem.csv --apply`
4. [Đổi nhãn dữ liệu OSM](#đổi-nhãn-dữ-liệu-osm) để không dùng kết quả cache cũ.

| Cột | Cách điền |
|---|---|
| `ma` | Số nguyên riêng cho từng dòng, từ 1 đến 9999999. Không đổi và không dùng lại sau khi đã nạp. |
| `ten` | Tên đầy đủ, ví dụ `Hẻm 53 Nhiêu Tứ`, `Đường Nhiêu Tứ` |
| `ten_khac` | Tên gọi khác, cách nhau bằng `;` (có thể trống) |
| `osm_way_id` | **Đường đã có trên bản đồ nhưng thiếu tên:** ID của way, nhiều đoạn thì cách nhau bằng dấu cách |
| `toa_do` | **Đường chưa có trên bản đồ:** các điểm dọc đường `vĩ độ,kinh độ`, cách nhau bằng `;`, ít nhất 2 điểm |
| `nguon` | Nguồn của tên/tọa độ, ví dụ `khảo sát 12/2026`. Không lấy từ Google Maps. |
| `xoa` | `x` để gỡ phần đã nạp của dòng này; giữ nguyên `osm_way_id`/`toa_do` |
| `ghi_chu` | Tùy ý, script bỏ qua |

Mỗi dòng chỉ điền một trong hai cột `osm_way_id` và `toa_do`. Để lấy ID: mở [openstreetmap.org](https://www.openstreetmap.org), phóng to tới con đường, bấm nút **?** (Query features) rồi bấm vào đường; số trong địa chỉ `/way/123456` là ID. Ví dụ nội dung (ID và tọa độ chỉ để minh họa):

```csv
ma,ten,ten_khac,osm_way_id,toa_do,nguon,xoa,ghi_chu
1,Hẻm 12 Đường Mẫu,Hẻm Chùa Mẫu,123456 123457,,khảo sát 12/2026,,
2,Hẻm 14 Đường Mẫu,,,"10.78010,106.67010; 10.78060,106.67060",khảo sát 12/2026,,
```

- Excel: lưu dạng **CSV UTF-8**. File phân cách bằng dấu `;` cũng đọc được.
- Có một dòng lỗi thì không dòng nào được nạp. Tên đã có trong OSM không bị ghi đè; muốn thêm cách gọi khác thì điền đúng tên OSM vào `ten` và tên kia vào `ten_khac`.
- Cảnh báo "vẽ trùng way" nghĩa là đường vẽ nằm trên một đường đã có. Nếu đúng là đường đó, thay `toa_do` bằng ID được in ra; lần nạp sau sẽ tự gỡ đường vẽ thừa.
- Chạy lại cùng CSV là an toàn, chỉ phần thay đổi được nạp. Xóa dòng khỏi CSV không gỡ dữ liệu đã nạp, phải dùng `xoa`.
- **Dựng lại database OSM thì phải nạp lại CSV này.** Nếu bật replication, chạy lại định kỳ vì bản cập nhật của OSM có thể ghi đè way đã bổ sung tên. Không chạy cùng lúc với replication.
- File `output/duong-hem.osc` là đúng nội dung được nạp bằng `nominatim add-data --file`. File này sinh theo trạng thái database lúc chạy, nên lưu CSV chứ không lưu file `.osc`.
- Đường tự vẽ không nối vào mạng đường OSM, chỉ dùng để tìm địa chỉ, không dùng để định tuyến. Không hỗ trợ Nominatim dùng flatnode file.

### Đổi nhãn dữ liệu OSM

Cache tự làm mới khi `dataUpdated` của Nominatim đổi (import lại hoặc replication). Chỉ cần đổi nhãn khi dữ liệu đổi mà ngày này giữ nguyên, ví dụ sau `sync:roads`, hoặc khi muốn bỏ toàn bộ cache cũ. Chạy trên database `geodata`:

```sql
UPDATE settings.app SET value = 'vietnam-v2' WHERE key = 'osm_version';
```

API nhận nhãn mới trong khoảng 60 giây, không cần khởi động lại. Kiểm tra `cache.osmVersion` trong `/api/health`. Không sửa dòng `osm_data_updated`: API tự ghi. Bảng được tạo khi API khởi động lần đầu với `GEOCODE_CACHE_MODE` khác `off`.

## Database của Nominatim

Mặc định một server PostgreSQL có hai database: `nominatim` do Nominatim quản lý, và `geodata` (đổi tên bằng `GEODATA_DB_NAME`) chứa GeoNames, WOF, GIS, catalog hành chính (mỗi nguồn một schema) lựa chọn xác nhận của người vận hành (schema `confirmations`) và nhãn dữ liệu OSM (schema `settings`). Tách riêng để import lại OSM không ảnh hưởng `geodata`; job init và `demo` tự tạo `geodata` nếu chưa có.

Nominatim không còn chạy PostgreSQL bên trong container của nó. Mặc định nó kết nối tới service `nominatim-db` (PostgreSQL 19 + PostGIS, volume `nominatim-db-19`), không publish port ra host. `scripts/nominatim-start.sh` thay entrypoint của image: chờ database, import nếu chưa có database `nominatim`, rồi chạy API.

### Chuyển dữ liệu từ bản cũ

Bản cũ lưu database trong volume `nominatim-data`. Trước lần `up` đầu tiên của bản mới, chạy trên macOS/Linux/WSL:

```sh
bash scripts/migrate-nominatim-db.sh
bash scripts/start-stack.sh
```

Script dừng Nominatim, sao chép sang database mới (gồm cả đường đã nạp bằng `sync:roads`) và giữ nguyên volume cũ. Chạy lại được nếu bị ngắt giữa chừng. Bỏ qua bước này thì Nominatim import OSM lại từ đầu, và phải nạp lại CSV đường. Nếu lỡ `up` trước, script sẽ báo server mới đã có database và không sao chép gì. Chỉ xóa volume `nominatim-data` khi đã kiểm tra xong bản mới.

### Nâng cấp PostgreSQL

PostgreSQL 19 không đọc được file dữ liệu của bản 16, nên dữ liệu nằm ở volume mới `nominatim-db-19` và `geodata-db-19`. Nếu máy đang có volume `nominatim-db` hoặc `geodata-db` của bản 16, chạy một lần trên macOS/Linux/WSL, trước lần `up` đầu tiên của bản mới:

```sh
bash scripts/upgrade-postgres.sh
bash scripts/start-stack.sh
```

- Script dừng `demo`, `nominatim` và hai database, rồi sao chép từng database sang bản mới, gồm cả schema `confirmations`. API ngừng phục vụ trong lúc này.
- Cần dung lượng trống khoảng hai lần kích thước database. Chạy lại được nếu bị ngắt giữa chừng.
- `start-stack.sh` từ chối khởi động khi còn volume cũ mà chưa có volume mới. `docker compose up` trực tiếp thì không kiểm tra: server mới sẽ trống và import lại từ đầu, không có các lựa chọn xác nhận.
- Volume cũ được giữ nguyên. Để quay lại, dùng revision Git trước đó rồi `up`; dữ liệu ghi sau khi nâng cấp không có trong volume cũ. Chỉ xóa volume cũ khi đã kiểm tra xong bản mới.
- Server riêng (`NOMINATIM_DB_HOST`, `GEODATA_DB_HOST` trỏ ra ngoài) không bị ảnh hưởng.

### Dùng server PostgreSQL khác

```dotenv
NOMINATIM_DB_HOST=db.example.internal
NOMINATIM_DB_PORT=5432
NOMINATIM_DB_USER=nominatim
NOMINATIM_DB_SSLMODE=require
NOMINATIM_DB_PASSWORD=
```

- Server cần PostGIS và `hstore`. Import tự tạo database `nominatim` và các extension còn thiếu nếu user có quyền. User không có quyền thì cần database `nominatim` rỗng do user làm owner, đã bật sẵn `postgis`; `hstore` do owner tự tạo được, `postgis_raster` không bắt buộc. Không cần role `www-data`. Deploy trên database được cấp sẵn: [deploy/README.md](../deploy/README.md).
- `geodata` mặc định dùng cùng server và user, không cần extension; muốn tách thì xem [phần dưới](#dùng-server-riêng-cho-geodata). User không có quyền tạo database thì tạo sẵn: `CREATE DATABASE geodata OWNER <user>`.
- `demo` và job init không thử TLS khi sslmode là `prefer`, khác với libpq. Server ngoài nên đặt `require` trở lên.
- Chạy bằng `bash scripts/start-stack.sh`: script không khởi động `nominatim-db`. Trên PowerShell chạy `docker compose up -d --no-deps nominatim` rồi `docker compose up -d --build demo`; `up nominatim` không có `--no-deps` sẽ khởi động thêm `nominatim-db` không dùng đến.
- Đặt server gần container Nominatim: mỗi lượt tìm chạy nhiều truy vấn, nên độ trễ mạng cộng dồn.
- `POSTGRES_*` chỉ áp dụng cho `nominatim-db`; server riêng tự cấu hình bộ nhớ.
- Khi import bị ngắt, lần chạy sau xóa phần dở dang rồi import lại. Nếu database có dữ liệu không do script import, script dừng với thông báo và không xóa gì.

### Dùng server riêng cho geodata

Các biến `GEODATA_DB_*` cho Geocoding API và job init kết nối tới server hoặc user khác với Nominatim:

```dotenv
GEODATA_DB_HOST=geodata.example.internal
GEODATA_DB_PORT=5432
GEODATA_DB_USER=geodata
GEODATA_DB_PASSWORD=
GEODATA_DB_SSLMODE=require
GEODATA_DB_NAME=geodata
```

- Biến nào để trống thì lấy giá trị `NOMINATIM_*` tương ứng, kể cả mật khẩu. Khi tách server, điền đủ cả nhóm.
- User không có quyền tạo database thì tạo sẵn: `CREATE DATABASE geodata OWNER <user>`.
- `start-stack.sh` chỉ khởi động `nominatim-db` khi có ít nhất một database còn dùng nó. Trên PowerShell tự chọn service tương tự.
- Đổi server không chuyển dữ liệu cũ. Bốn nguồn tự import lại, nhưng lựa chọn xác nhận (schema `confirmations`) thì không: chuyển bằng `pg_dump --schema=confirmations` trước khi dùng server mới.

#### Container riêng cho geodata

Compose có sẵn service `geodata-db` (PostgreSQL 19, volume `geodata-db-19`). Trên máy host, kết nối bằng DBeaver/pgAdmin qua `127.0.0.1:5433`, đổi cổng bằng `GEODATA_DB_PUBLISHED_PORT`. Đặt trong `.env`:

```dotenv
GEODATA_DB_HOST=geodata-db
GEODATA_DB_PORT=5432
GEODATA_DB_USER=geodata
GEODATA_DB_PASSWORD=
GEODATA_DB_SSLMODE=prefer
GEODATA_DB_NAME=geodata
```

Điền mật khẩu rồi chạy `bash scripts/start-stack.sh`. Trên PowerShell thêm `geodata-db` vào lệnh `up`, ví dụ `docker compose up -d --build --remove-orphans demo nominatim geodata-db`. User, mật khẩu và tên database chỉ được đọc lúc tạo volume; đổi mật khẩu sau đó phải `ALTER ROLE` trong database.

## Dừng, sao lưu và nâng cấp

Các lệnh dùng được trên cả ba OS:

```sh
docker compose ps -a
docker compose logs --tail=100 demo nominatim
docker compose stop
# Chạy lại stack
docker compose up -d demo nominatim
```

| Dữ liệu | Nơi lưu | Cách giữ lại |
|---|---|---|
| OSM/PostgreSQL | named volume `nominatim-db-19` của Compose project, hoặc server ở `NOMINATIM_DB_HOST` | Backup DB/volume nhất quán khi `nominatim-db` đã dừng, hoặc dùng quy trình backup PostgreSQL phù hợp; không copy file DB đang ghi |
| GeoNames / WOF / catalog / GIS | Database `geodata`, trên server ở `GEODATA_DB_HOST` (mặc định cùng server OSM; volume `geodata-db-19` nếu dùng container riêng) | Backup server đó; mất riêng các schema này thì chạy lại job init |
| Điểm nội bộ, ranh giới tự cung cấp, nguồn tải sẵn | `./data` trên host | Sao chép thư mục |
| Lựa chọn xác nhận đã lưu | Database `geodata`, schema `confirmations` | Bắt buộc backup server đó: không tạo lại được. Không `DROP DATABASE geodata` để import lại nguồn |
| Cache geocode | named volume `redis-cache` | Không cần backup, tự tạo lại khi có request |
| Cấu hình | `.env`, revision Git, image/version nguồn | Lưu ở nơi riêng có kiểm soát truy cập; không commit secret |

Named volume không nằm trong checkout Git và không tự đi theo bản sao `./data`. Xác định đúng tên volume thực tế bằng `docker volume ls` và mount của `docker inspect` cho container dự án; xem [backup/restore Docker volumes](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes). Kiểm thử restore ở project độc lập trước khi thay môi trường đang chạy. Không chạy `docker compose down -v`: lệnh này xóa cả DB OSM và dữ liệu lựa chọn đã lưu. `docker compose down` giữ named volumes nhưng dừng/xóa container và network.

Khi nâng cấp trên mọi OS: kiểm tra `git status`, backup, `git fetch origin`, `git switch develop`, `git pull --ff-only`, bổ sung biến mới vào `.env` bằng editor rồi dùng [bảng chọn lệnh theo mode](#chọn-lệnh-khởi-động-theo-mode) với `--build`. Giữ nguyên thư mục/tên Compose project (`-p`/`COMPOSE_PROJECT_NAME` nếu đã đặt), Docker context, mật khẩu DB và cổng để tái sử dụng đúng volume. Không dùng force checkout hoặc tự reset thay đổi local. Sau nâng cấp kiểm tra lại API health và một địa chỉ mẫu.
