# Cài đặt và nâng cấp

Hướng dẫn đầy đủ cho macOS, Windows và Linux. Bản rút gọn nằm ở [README](../README.md#cài-đặt-nhanh).

Các khối `sh`/`bash` dùng Terminal macOS, Linux hoặc WSL; các khối `powershell` dùng PowerShell trên Windows. Lệnh Git, Docker một dòng và npm không có phép gán biến đứng trước dùng được trên cả ba nền tảng. Không dùng CMD.

## Chuẩn bị môi trường

| Thành phần | Yêu cầu |
|---|---|
| OS | macOS với Docker Desktop; Windows với Docker Desktop/Linux containers (WSL 2); Linux với Docker Engine + Compose plugin |
| Docker | Docker Engine/Desktop, Docker Compose V2 >= 2.20.0 (optional dependency); đủ RAM và dung lượng cho import OSM |
| Phần cứng PoC | 4 vCPU, 16 GB RAM, SSD 100 GB là cấu hình khởi điểm của Nominatim; database `geodata` cần thêm dưới 1 GB, kể cả lúc đồng bộ lại |
| Công cụ host | Git, Docker/Compose; curl hoặc trình duyệt để kiểm thử. Node.js/npm chỉ tùy chọn khi phát triển trên host |
| Demo | Node.js 24 trong container; HTTP cổng 3000 |
| Nominatim | `mediagis/nominatim:5.3`; PostgreSQL 19/PostGIS ở container riêng `nominatim-db` |
| GeoNames / WOF / catalog / GIS | Các job init Docker dùng Node.js 24, npm dependency `adm-zip`, `pg` và Git; lưu trong database `geodata` của `nominatim-db` |

Máy host **không cần cài Node.js, npm, PostgreSQL hoặc PostGIS để triển khai Docker**. Các runtime/dependency nằm trong image tương ứng. Node.js >=24 và npm trên host chỉ cần cho fixture, chạy test, batch/benchmark hoặc sync thủ công ngoài Docker.

Outbound HTTPS cần truy cập Docker Hub/registry, Geofabrik, GeoNames, npm registry, GitHub và Debian package mirror. Nominatim dùng dữ liệu từ Geofabrik; các nguồn còn lại được tải khi chạy script hoặc build image. Không cần mở inbound port cho các nguồn dữ liệu.

Kiểm tra công cụ trước khi cài (macOS / Linux / WSL; PowerShell có khối riêng bên dưới):

```sh
git --version
docker version
docker compose version
df -h .
```

Trên Docker Desktop, kiểm tra giới hạn RAM/CPU/disk của VM Docker, không chỉ thông số MacBook. Với host giới hạn RAM (ví dụ 16 GB), nên theo dõi tài nguyên khi import Nominatim. Đồng bộ bốn nguồn còn lại là tác vụ độc lập, có thể chuẩn bị song song nếu đủ tài nguyên.

Nếu Docker chỉ có khoảng 8 GB RAM, đặt trong `.env`: `POSTGRES_SHARED_BUFFERS=1GB`, `POSTGRES_MAINTENANCE_WORK_MEM=512MB`, `POSTGRES_EFFECTIVE_CACHE_SIZE=4GB`. Đổi các biến này sẽ tạo lại container `nominatim-db` ở lần `up` tiếp theo nhưng giữ volume. Import lần đầu vẫn nên có 16 GB: tăng ở Docker Desktop → Settings → Resources → Memory.

`--remove-orphans` (có sẵn trong `start-stack.sh`) xóa container của service không còn trong `compose.yaml`, ví dụ `address-parser` của bản dùng Libpostal; không xóa volume.

### Cài công cụ theo hệ điều hành

| Nền tảng | Chuẩn bị | Shell thực hiện |
|---|---|---|
| macOS Intel / Apple Silicon | Cài Git qua Xcode Command Line Tools (`xcode-select --install` nếu chưa có Git). Cài [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/) đúng kiến trúc, mở ứng dụng và chờ Engine chạy | Terminal, bash/zsh |
| Windows | Cài [Git for Windows](https://git-scm.com/downloads/win), [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/), bật backend WSL 2 và **Linux containers**. Mở lại terminal sau cài đặt | PowerShell; hoặc Ubuntu WSL để dùng toàn bộ lệnh Bash |
| Linux (Ubuntu làm ví dụ) | Cài Git (`sudo apt-get update`, sau đó `sudo apt-get install -y git ca-certificates`). Cài [Docker Engine từ hướng dẫn Ubuntu chính thức](https://docs.docker.com/engine/install/ubuntu/), gồm `docker-buildx-plugin` và `docker-compose-plugin` | Bash |

Docker Desktop đã kèm Compose; Linux Engine cần Compose plugin. Dùng `docker compose`, không dùng binary `docker-compose` V1. Với distro Linux khác, dùng [hướng dẫn Engine tương ứng](https://docs.docker.com/engine/install/), không áp dụng nguyên lệnh apt của Ubuntu.

Windows: trong PowerShell có quyền quản trị nếu cần cài WSL lần đầu:

```powershell
wsl --install -d Ubuntu
wsl --update
wsl --list --verbose
```

Khởi động lại nếu Windows yêu cầu, hoàn tất tạo user Ubuntu. Trong Docker Desktop bật WSL integration cho distro Ubuntu nếu chọn làm việc bằng WSL. Chỉ chọn **một** nơi clone/chạy dự án: ví dụ `C:\work\Geocoding-seft-host` với PowerShell, hoặc `~/work/Geocoding-seft-host` trong WSL. Với WSL, ưu tiên filesystem Linux thay vì `/mnt/c` cho tác vụ nhiều file. Không chạy song song hai checkout như hai Compose project khi chưa chủ động tách port/volume.

Windows PowerShell kiểm tra công cụ và ổ đĩa:

```powershell
git --version
docker version
docker compose version
Get-PSDrive -PSProvider FileSystem
```

Trên Linux, nếu daemon chưa chạy: `sudo systemctl enable --now docker` (host dùng systemd). Nếu user chưa có quyền truy cập Docker, cấu hình theo [post-install chính thức](https://docs.docker.com/engine/install/linux-postinstall/) rồi đăng nhập lại; nhóm `docker` có quyền tương đương root. Dùng nhất quán user/context, tránh lúc chạy Docker bằng sudo lúc chạy bằng user khác.

Với Apple Silicon hoặc Windows ARM, cần kiểm chứng image Nominatim và build thực tế. Không mặc định ép `linux/amd64`; giả lập có thể tăng thời gian và RAM.

Nếu chạy Node trên host, cài [Node.js 24 hoặc mới hơn](https://nodejs.org/en/download) và kiểm tra `node --version`, `npm --version`. Trên Windows, nếu PowerShell chặn `npm.ps1`, dùng `npm.cmd` thay cho `npm` trong các lệnh hướng dẫn; không cần nới ExecutionPolicy toàn hệ thống.

## Cài mới

Tất cả lệnh chạy từ thư mục gốc repo, trên cùng host và cùng Docker context/Compose project. Chọn đúng khối lệnh theo shell; Windows PowerShell dùng các khối riêng bên dưới.

### Bước 1 — Clone nhánh develop

```sh
git clone https://github.com/VuongNQ/Geocoding-seft-host.git
cd Geocoding-seft-host
git branch --show-current
```

Nếu repo đã có sẵn, thực hiện theo [mục nâng cấp](#nâng-cấp-từ-bản-đang-chạy), không clone lại hoặc xóa dữ liệu hiện tại.

### Bước 2 — Cấu hình .env

macOS / Linux / WSL:

```sh
test -f .env || cp .env.example .env
```

Windows PowerShell:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
notepad .env
```

Lưu file tên chính xác `.env`, UTF-8 (không phải `.env.txt`). Các lệnh trên giữ nguyên file đã có.

`.env.example` đã có đủ biến. Chỉ cần sửa:

```dotenv
# Secret riêng, đặt trước khi chạy lần đầu.
NOMINATIM_DB_PASSWORD=CHANGE_ME_TO_A_UNIQUE_SECRET
# Dùng catalog 34 tỉnh/thành để đổi xã, tỉnh cũ sang mới. File mẫu để legacy.
ADMIN_RESOLVER_MODE=apply
```

Nếu đã import Nominatim trước đó, giữ mật khẩu và cấu hình DB đang dùng. Với `ADMIN_RESOLVER_MODE=legacy`, service chỉ đổi được vài địa bàn ghi sẵn trong code và không lọc kết quả lệch xã. Ý nghĩa mọi biến và bộ cấu hình để đo đối chứng: [configuration.md](configuration.md).

`NOMINATIM_URL`, kết nối database `geodata` và `GEOCODER_MODE=nominatim` đã được Compose cấu hình. Không cần thêm chúng vào `.env` khi chạy Docker. Không commit `.env`; script khởi tạo/import Nominatim có thể hiển thị thông tin nhạy cảm trong log, hãy che secret trước khi chia sẻ.

```sh
docker compose config --quiet
```

### Bước 3 — Khởi động toàn bộ stack bằng Docker

macOS / Linux / WSL:

```sh
bash scripts/start-stack.sh
```

Windows PowerShell, với `GEOCODER_MODE=nominatim`:

```powershell
docker compose config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Compose config không hợp lệ' }
docker compose up -d --build --remove-orphans demo nominatim
if ($LASTEXITCODE -ne 0) { throw 'Khởi động thất bại; kiểm tra log Docker' }
```

Repo hiện có script khởi động Bash, chưa có `start-stack.ps1`. PowerShell dùng Compose trực tiếp; khi đổi mode hãy chọn lệnh theo [bảng chọn lệnh theo mode](operations.md#chọn-lệnh-khởi-động-theo-mode). Lệnh `config --quiet` kiểm tra cấu hình, không xác nhận mật khẩu đã được điền hay DB đã sẵn sàng. Đặt mật khẩu trước khi khởi động. Không dùng `docker compose up` toàn stack nếu muốn tắt Nominatim.

Không cần `npm ci`, `npm run sync:geonames`, `npm run sync:wof` hoặc `npm run sync:admin` trên host. Docker tự chuẩn bị:

| Service | Resource | Nơi lưu |
|---|---|---|
| `nominatim` | Image Nominatim, Vietnam PBF | Không lưu gì, dữ liệu nằm ở `nominatim-db` |
| `nominatim-db` | PostgreSQL/PostGIS: database `nominatim` (OSM) và `geodata` | Volume `nominatim-db-19` |
| `geonames-init` | VN.zip và chỉ mục GeoNames | `geodata`, schema `geonames` |
| `wof-init` | WOF Việt Nam (kèm boundary mặc định) | `geodata`, schema `wof` |
| `vn-polygon-init` | Vietnamese Provinces Database GIS v5.2.0 | `geodata`, schema `vn_polygon` |
| `admin-init` | Danh mục mã hành chính và quan hệ cũ–mới | `geodata`, schema `admin` (observe/apply) |
| `redis` | Cache kết quả geocode | Volume `redis-cache`; không publish port |
| `demo` | Node.js, API/UI | Image demo; mount `./data` chỉ đọc; lựa chọn xác nhận lưu ở `geodata`, schema `confirmations` |

Bốn job init dùng cùng cấu hình `Dockerfile.data` (Node 24, Git, `npm ci` từ lockfile), chạy một lần và có thể thực thi song song. Mỗi job kiểm tra metadata/schema và các bảng cần thiết trong database `geodata`; chỉ tải khi thiếu/không đọc được hoặc WOF thiếu geometry khi bật boundary. Đây là kiểm tra readiness nhanh, không phải kiểm định toàn bộ tính toàn vẹn/độ phủ dữ liệu. Dữ liệu cũ được giữ nguyên nếu import hoặc kiểm tra bản mới thất bại. Job exit 0 khi import thành công, reuse hoặc nguồn bị tắt; exit khác 0 sẽ chặn khởi động mới demo. Riêng `vn-polygon-init --init` ghi cảnh báo và cho phép demo chạy nếu không tải hoặc nhập được GIS. Kiểm tra `vnPolygon.status` trong health.

Demo chờ cả bốn job init hoàn tất thành công. Nominatim được khởi động độc lập; demo có thể mở UI trong lúc Nominatim còn import và health sẽ báo chưa sẵn sàng. Điều này tránh bắt buộc chờ một import OSM kéo dài. Sau khi job thay dữ liệu, nếu demo đã chạy từ trước và không được recreate, cần `docker compose restart demo` để dùng dữ liệu mới.

### Bước 4 — Theo dõi khởi tạo

```sh
docker compose logs -f nominatim
```

Ctrl+C dừng theo dõi log. Lần đầu import OSM có thể mất nhiều thời gian. Giữ volume Nominatim.

### Bước 5 — Kiểm tra dữ liệu

```sh
docker compose ps -a
docker compose logs --tail=100 geonames-init wof-init admin-init vn-polygon-init
```

Các job init kết thúc với mã 0 khi hoàn tất hoặc bỏ qua. Kiểm tra thêm `vnPolygon.status` trong health vì job GIS có thể kết thúc thành công khi tải thất bại.

### Bước 6 — Truy cập demo

Mở [http://127.0.0.1:3000](http://127.0.0.1:3000). Nếu đổi `DEMO_PORT`, dùng cổng tương ứng trong API và UI. Trên VM từ xa, dùng SSH tunnel từ máy người dùng:

```sh
ssh -L 3000:127.0.0.1:3000 user@vm
```

Compose chỉ publish demo ở loopback. Nominatim và PostgreSQL/PostGIS không công bố port ra host. Dùng reverse proxy nội bộ có kiểm soát truy cập nếu tích hợp UAT; không công bố API trực tiếp ra Internet.

### Bước 7 — Kiểm tra end-to-end

macOS / Linux / WSL (Windows PowerShell dùng [ví dụ API](api.md#api-bằng-powershell-utf-8)):

```sh
curl -i http://127.0.0.1:3000/api/health

curl -fsS http://127.0.0.1:3000/api/geocode/raw \
  -H 'Content-Type: application/json' \
  -d '{"address":"53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh"}'

curl -fsS http://127.0.0.1:3000/api/geocode/raw \
  -H 'Content-Type: application/json' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định"}'
```

Checklist nghiệm thu cài đặt:

| Kiểm tra | Kết quả mong đợi |
|---|---|
| `docker compose ps -a` | nominatim và nominatim-db chạy/healthy, demo chạy, 4 job init Exited (0) |
| `GET /api/health` | HTTP 200, `ready: true`, `mode: nominatim`, `addressParserMode: rules` |
| GeoNames | `geonames.status: ready` trong health, có `snapshot` |
| WOF | `whosonfirst.status: ready` trong health; `boundaries.status: ready` nếu đã import boundary |
| Catalog hành chính | `administrative.status: ready`, `administrative.mode: apply` trong health |
| GIS Việt Nam | `vnPolygon.status` là `ready` trong health, snapshot có 34 tỉnh/thành và 3.321 xã/phường/đặc khu |
| Reverse | `reverseValidationMode: off` theo cấu hình mặc định; `reverseValidation.status: disabled` trong geocode |
| API/UI | `/api/geocode/raw` có `attempts`, `candidates`, `candidates[].validation` (khi có ứng viên), JSON copy; `routingEligible: false` |

`ready: true` chỉ xác nhận Nominatim sẵn sàng; không chứng minh mọi nguồn bổ trợ đang hoạt động. Kết quả `needs_review` hoặc `unresolved` không nhất thiết là lỗi cài đặt; phụ thuộc dữ liệu OSM và địa chỉ.

## Nâng cấp từ bản đang chạy

Dùng đúng thư mục/Compose project hiện tại để tái sử dụng volume `nominatim-db-19`. Kiểm tra `git status` và lưu thay đổi local trước khi chuyển nhánh; không vượt qua các cảnh báo ghi đè.

```sh
git status --short
git fetch origin
git switch develop
git pull --ff-only
```

Nếu chưa có local branch, thay lệnh `git switch` bằng `git switch --track origin/develop` sau khi fetch. Nếu checkout trước đây dùng `--single-branch` cho nhánh khác, chạy `git fetch origin develop:refs/remotes/origin/develop` trước khi switch.

**Không ghi đè .env hiện có:** giữ mật khẩu, image, PBF, volume và cổng đang sử dụng. Kiểm tra cấu hình nguồn dữ liệu và resolver theo [configuration.md](configuration.md).

```sh
docker compose config --quiet
docker compose ps -a
```

### Kiểm tra volume trước khi `up`

Làm bước này trước mọi lệnh `docker compose up` bên dưới; bỏ qua thì database mới sẽ trống và phải import lại từ đầu.

```sh
docker volume ls --filter name=nominatim-d --filter name=geodata-db
```

Tên volume có tiền tố là tên Compose project. Chỉ xét volume của project đang nâng cấp, chọn dòng đúng đầu tiên:

| Volume hiện có | Việc cần làm |
|---|---|
| `nominatim-db` hoặc `geodata-db`, chưa có bản đuôi `-19` tương ứng | `bash scripts/upgrade-postgres.sh`, xem [nâng cấp PostgreSQL](operations.md#nâng-cấp-postgresql) |
| `nominatim-data`, chưa có `nominatim-db-19` | `bash scripts/migrate-nominatim-db.sh`, xem [chuyển dữ liệu từ bản cũ](operations.md#chuyển-dữ-liệu-từ-bản-cũ) |
| Đã có bản đuôi `-19` | Không cần chuyển dữ liệu |

Hai script chạy trên macOS/Linux/WSL và giữ nguyên volume cũ. Chạy xong thì khởi động bằng `bash scripts/start-stack.sh`. `start-stack.sh` chỉ phát hiện trường hợp ở dòng đầu, không cảnh báo khi còn `nominatim-data`; `docker compose up` trực tiếp không kiểm tra trường hợp nào.

### Khởi động bản mới

Bản dùng bốn file SQLite trong `./data` không cần chuyển dữ liệu: job init tải và import lại vào database `geodata`. Bốn file cũ `geonames.sqlite`, `whosonfirst.sqlite`, `vn-boundaries.sqlite`, `admin.sqlite` không còn được dùng, có thể xóa sau khi kiểm tra health.

Nếu Nominatim đang chạy (bỏ `nominatim-db` khỏi lệnh khi dùng server riêng), chỉ khởi tạo 4 job và cập nhật demo để không đụng đến Nominatim:

```sh
docker compose up -d --build nominatim-db geonames-init wof-init admin-init vn-polygon-init
docker compose logs -f geonames-init wof-init admin-init vn-polygon-init
docker compose ps -a geonames-init wof-init admin-init vn-polygon-init
# Sau khi các job hoàn tất:
docker compose up -d --build --no-deps demo
```

Nếu Nominatim đang dừng, dùng `bash scripts/start-stack.sh` hoặc `docker compose up -d --build --remove-orphans demo nominatim`. Dữ liệu hợp lệ trong `geodata` sẽ được tái sử dụng.

Kiểm tra lại theo [bước 7](#bước-7--kiểm-tra-end-to-end). Không chạy `docker compose down -v`, `docker volume rm` hoặc dùng project khác nếu muốn giữ dữ liệu đã import. `docker compose down` không có `-v` sẽ giữ named volume, nhưng vẫn gây gián đoạn.
