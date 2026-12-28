# DRS Geocoding Demo

Geocoding địa chỉ Việt Nam self-host: Nominatim/OSM + GeoNames + Who’s On First (WOF) + Vietnamese Provinces Database GIS v5.2.0, kết hợp quy tắc địa chỉ Việt Nam. UI hiển thị địa chỉ đã phân tích, các truy vấn, ứng viên tọa độ, mức khớp và JSON đầy đủ để kiểm thử DRS.

**Nhánh hướng dẫn: `main`.** Nhánh này có Rules Parser, các job khởi tạo dữ liệu, cache, chuyển đổi địa chỉ và lưu lựa chọn của người vận hành. Các cấu hình PoC bên dưới là lựa chọn có chủ đích, không phải toàn bộ giá trị mặc định.

Hướng dẫn áp dụng cho **macOS, Windows và Linux**. Các khối `sh`/`bash` dùng Terminal macOS, Linux hoặc WSL; các khối `powershell` dùng PowerShell trên Windows. Các lệnh Git, Docker một dòng và npm không có phép gán biến đứng trước có thể dùng trên cả ba nền tảng. CMD không được dùng trong hướng dẫn này.

## Mục lục

- [Chọn chế độ](#1-chọn-chế-độ-triển-khai)
- [Chuẩn bị macOS, Windows, Linux](#2-chuẩn-bị-môi-trường)
- [Cài mới trên main](#3-cài-mới-trên-main)
- [Nâng cấp và giữ dữ liệu](#4-nâng-cấp-từ-bản-đang-chạy)
- [Reverse và Fixture](#5-các-chế-độtùy-chọn-khác)
- [Vận hành và cập nhật dữ liệu](#6-vận-hành-và-cập-nhật-dữ-liệu)
- [Thao tác đa nền tảng: API, batch, benchmark, backup](#7-thao-tác-đa-nền-tảng)
- [Đối chiếu polygon Việt Nam](#đối-chiếu-polygon-việt-nam)
- [Cấu hình đầy đủ](#cấu-hình-toàn-bộ-dịch-vụ-cache-và-chuyển-đổi-địa-chỉ)

## 1. Chọn chế độ triển khai

| Chế độ | Thành phần | Khi sử dụng |
|---|---|---|
| Fixture | Node.js 24, dữ liệu geocoder giả lập | Thử UI/API nhanh, không Docker |
| Rules | Docker: demo + Nominatim + 4 job init SQLite; GeoNames/WOF/GIS có thể tắt | Chạy dữ liệu OSM thật |

`routingEligible: false` ở mọi chế độ: các tọa độ là ứng viên cần xác minh, không phải điểm dừng thu hồi nợ đã được phê duyệt.

## 2. Chuẩn bị môi trường

| Thành phần | Yêu cầu |
|---|---|
| OS | macOS với Docker Desktop; Windows với Docker Desktop/Linux containers (WSL 2); Linux với Docker Engine + Compose plugin |
| Docker | Docker Engine/Desktop, Docker Compose V2 >= 2.20.0 (optional dependency); đủ RAM và dung lượng cho import OSM |
| Phần cứng PoC | 4 vCPU, 16 GB RAM, SSD 100 GB là cấu hình khởi điểm của Nominatim; WOF boundary cần thêm tài nguyên, phải đo dung lượng thực tế trước khi triển khai |
| Công cụ host | Git, Docker/Compose; curl hoặc trình duyệt để kiểm thử. Node.js/npm chỉ tùy chọn khi phát triển trên host |
| Demo | Node.js 24 trong container; HTTP cổng 3000 |
| Nominatim | `mediagis/nominatim:5.3`, PostgreSQL 16/PostGIS nội bộ |
| GeoNames / WOF / catalog / GIS | Các job init Docker dùng Node.js 24, npm dependency `adm-zip`, Git và SQLite; không cần database server riêng |

Máy host **không cần cài Node.js, npm, PostgreSQL hoặc PostGIS để triển khai Docker**. Các runtime/dependency nằm trong image tương ứng. Node.js >=24 và npm trên host chỉ cần cho fixture, chạy test, batch/benchmark hoặc sync thủ công ngoài Docker.

Outbound HTTPS cần truy cập Docker Hub/registry, Geofabrik, GeoNames, npm registry, GitHub và Debian package mirror. Nominatim dùng dữ liệu từ Geofabrik; các nguồn còn lại được tải khi chạy script hoặc build image. Không cần mở inbound port cho các nguồn dữ liệu.

Kiểm tra công cụ trước khi cài (macOS / Linux / WSL; PowerShell có khối riêng bên dưới):

```sh
git --version
docker version
docker compose version
df -h .
```

Trên Docker Desktop, kiểm tra giới hạn RAM/CPU/disk của VM Docker, không chỉ thông số MacBook. Với host giới hạn RAM (ví dụ 16 GB), nên theo dõi tài nguyên khi import Nominatim. Đồng bộ SQLite là tác vụ độc lập, có thể chuẩn bị song song nếu đủ tài nguyên.

Nếu Docker chỉ có khoảng 8 GB RAM, đặt trong `.env`: `POSTGRES_SHARED_BUFFERS=1GB`, `POSTGRES_MAINTENANCE_WORK_MEM=512MB`, `POSTGRES_EFFECTIVE_CACHE_SIZE=4GB`. Đổi các biến này sẽ tạo lại container Nominatim ở lần `up` tiếp theo nhưng giữ volume. Import lần đầu vẫn nên có 16 GB: tăng ở Docker Desktop → Settings → Resources → Memory.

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

Với Apple Silicon hoặc Windows ARM, Dockerfile parser có xử lý ARM64 nhưng vẫn cần kiểm chứng image Nominatim và build thực tế. Không mặc định ép `linux/amd64`; giả lập có thể tăng thời gian và RAM. Xem mục lỗi ARM64 nếu build thất bại.

Nếu chạy Node trên host, cài [Node.js 24 hoặc mới hơn](https://nodejs.org/en/download) và kiểm tra `node --version`, `npm --version`. Trên Windows, nếu PowerShell chặn `npm.ps1`, dùng `npm.cmd` thay cho `npm` trong các lệnh hướng dẫn; không cần nới ExecutionPolicy toàn hệ thống.

## 3. Cài mới trên main

Tất cả lệnh chạy từ thư mục gốc repo, trên cùng host và cùng Docker context/Compose project. Chọn đúng khối lệnh theo shell; Windows PowerShell dùng các khối riêng bên dưới.

### Bước 1 — Clone đúng nhánh

```sh
git clone --branch main --single-branch https://github.com/VuongNQ/Geocoding-seft-host.git
cd Geocoding-seft-host
git branch --show-current
```

Nếu repo đã có sẵn, thực hiện theo [mục nâng cấp](#4-nâng-cấp-từ-bản-đang-chạy), không clone lại hoặc xóa dữ liệu hiện tại.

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

Mở `.env` bằng editor và đặt cấu hình sau. **Thay giá trị mật khẩu minh họa bằng secret riêng trước khi chạy.** Nếu đã import Nominatim trước đó, giữ mật khẩu và cấu hình DB đang dùng.

```dotenv
NOMINATIM_PASSWORD=CHANGE_ME_TO_A_UNIQUE_SECRET
NOMINATIM_IMAGE=mediagis/nominatim:5.3
PBF_URL=https://download.geofabrik.de/asia/vietnam-latest.osm.pbf
UPDATE_MODE=none
DEMO_PORT=3000
GEONAMES_MODE=observe
WOF_MODE=observe
WOF_INCLUDE_BOUNDARIES=true
VN_POLYGON_MODE=observe
REVERSE_VALIDATION_MODE=off
GEOCODER_MODE=nominatim
WOF_POINT_CHECK_MODE=observe
ADMIN_RESOLVER_MODE=observe
ADMIN_BOUNDARY_MODE=off
VN_NORMALIZATION_MODE=off
CONTEXT_SEARCH_MODE=off
RURAL_SEARCH_MODE=off
ADDRESS_DEDUP_MODE=exact
GEOCODE_CACHE_MODE=off
```

| Biến / tùy chọn | Ý nghĩa |
|---|---|
| `GEONAMES_MODE=observe` | Đối chiếu GeoNames, không lọc cứng ứng viên |
| `WOF_MODE=observe` | Đối chiếu địa danh WOF, không lọc cứng |
| `WOF_INCLUDE_BOUNDARIES=true` | Tự tạo/nâng cấp index WOF có ranh giới; false chỉ yêu cầu index tên |
| `VN_POLYGON_MODE=observe` | Đối chiếu tọa độ với polygon Việt Nam, không đổi kết quả. Dùng Admin Resolver ở chế độ observe hoặc apply để so sánh mã xã. Mặc định là `apply`, xem [đối chiếu polygon](#đối-chiếu-polygon-việt-nam) |
| `DATA_INIT_USER=0:0` | UID:GID chạy job import; mặc định root trong container để ghi bind mount mới |
| `REVERSE_VALIDATION_MODE=off` | Mặc định tắt /reverse, bật `observe` khi cần đánh giá |
| `UPDATE_MODE=none` | Import snapshot OSM, chưa cập nhật replication tự động |
| `DEMO_PORT=3000` | Cổng loopback trên host; container luôn dùng 3000 |

`NOMINATIM_URL`, các đường dẫn SQLite và `GEOCODER_MODE=nominatim` đã được Compose cấu hình. Không cần thêm chúng vào `.env` khi chạy Docker. Không commit `.env`; script khởi tạo/import Nominatim có thể hiển thị thông tin nhạy cảm trong log, hãy che secret trước khi chia sẻ.

```sh
docker compose config --quiet
```

### Bước 3 — Khởi động toàn bộ stack bằng Docker

macOS / Linux / WSL:

```sh
bash scripts/start-stack.sh
```

Windows PowerShell, sau khi đặt `GEOCODER_MODE=nominatim` như bước 2:

```powershell
docker compose config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Compose config không hợp lệ' }
docker compose up -d --build --remove-orphans demo nominatim
if ($LASTEXITCODE -ne 0) { throw 'Khởi động thất bại; kiểm tra log Docker' }
```

Repo hiện có script khởi động Bash, chưa có `start-stack.ps1`. PowerShell dùng Compose trực tiếp; khi đổi mode hãy chọn lệnh theo bảng ở mục 7. Lệnh `config --quiet` kiểm tra cấu hình, không xác nhận mật khẩu đã được điền hay DB đã sẵn sàng. Đặt mật khẩu trước khi khởi động. Không dùng `docker compose up` toàn stack nếu muốn tắt Nominatim.

Không cần `npm ci`, `npm run sync:geonames`, `npm run sync:wof` hoặc `npm run sync:admin` trên host. Docker tự chuẩn bị:

| Service | Resource | Nơi lưu |
|---|---|---|
| `nominatim` | Image PostgreSQL/PostGIS/Nominatim, Vietnam PBF và chỉ mục OSM | Volume `nominatim-data` (DB) |
| `geonames-init` | VN.zip và chỉ mục GeoNames | `./data/geonames.sqlite` |
| `wof-init` | WOF Việt Nam (kèm boundary mặc định) | `./data/whosonfirst.sqlite` |
| `vn-polygon-init` | Vietnamese Provinces Database GIS v5.2.0 | `./data/vn-boundaries.sqlite` |
| `admin-init` | Danh mục mã hành chính và quan hệ cũ–mới | `./data/admin.sqlite` (observe/apply) |
| `redis` | Cache kết quả geocode | Volume `redis-cache`; không publish port |
| `demo` | Node.js, API/UI | Image demo; mount `./data` chỉ đọc; volume `geocode-cache` (lựa chọn xác nhận) ghi được |

Bốn job init dùng cùng cấu hình `Dockerfile.data` (Node 24, Git, `npm ci` từ lockfile), chạy một lần và có thể thực thi song song. Mỗi job kiểm tra metadata/schema và các bảng cần thiết của SQLite hiện có; chỉ tải khi thiếu/không đọc được hoặc WOF thiếu geometry khi bật boundary. Đây là kiểm tra readiness nhanh, không phải kiểm định toàn bộ tính toàn vẹn/độ phủ dữ liệu. Dữ liệu cũ được giữ nguyên nếu import hoặc kiểm tra bản mới thất bại. Job exit 0 khi import thành công, reuse hoặc nguồn bị tắt; exit khác 0 sẽ chặn khởi động mới demo. Riêng `vn-polygon-init --init` ghi cảnh báo và cho phép demo chạy nếu không tải hoặc nhập được GIS. Kiểm tra `vnPolygon.status` trong health. Không chạy hai lần import cùng một nguồn đồng thời.

Demo chờ cả bốn job init hoàn tất thành công. Nominatim được khởi động độc lập; demo có thể mở UI trong lúc Nominatim còn import và health sẽ báo chưa sẵn sàng. Điều này tránh bắt buộc chờ một import OSM kéo dài. Sau khi job thay thế file, nếu demo đã chạy từ trước và không được recreate, cần `docker compose restart demo` để mở index mới.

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

**Quyền dữ liệu trên Linux:** mặc định job chạy root trong container để ghi bind mount mới. SQLite xuất ra mode 0644, demo đọc read-only. Nếu muốn đồng bộ cả bằng user host, trước lần cài mới tạo `mkdir -p data`, chạy `id -u` và `id -g`, rồi đặt `DATA_INIT_USER=UID:GID` (ví dụ số thực tế `1000:1000`) trong .env. Với thư mục cũ, đảm bảo UID:GID được chọn có quyền ghi thư mục và demo có quyền đọc file; không chmod 777 hoặc thay quyền volume Nominatim. Trên Docker Desktop kiểm tra file sharing của thư mục dự án.

### Bước 7 — Kiểm tra end-to-end

macOS / Linux / WSL (Windows PowerShell dùng ví dụ API ở mục 7):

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
| `docker compose ps -a` | nominatim chạy/healthy, demo chạy, 4 job init Exited (0) |
| `GET /api/health` | HTTP 200, `ready: true`, `mode: nominatim`, `addressParserMode: rules` |
| GeoNames | `geonames.status` là found/ambiguous/no_match, không phải unavailable; có snapshot khi đọc được index |
| WOF | `whosonfirst.status: ready` trong health; `boundaries.status: ready` nếu đã import boundary |
| GIS Việt Nam | `vnPolygon.status` là `ready` trong health, snapshot có 34 tỉnh/thành và 3.321 xã/phường/đặc khu |
| Reverse | `reverseValidationMode: off` theo cấu hình mặc định; `reverseValidation.status: disabled` trong geocode |
| API/UI | Có `attempts`, `candidates`, `candidates[].validation` (khi có ứng viên), JSON copy; `routingEligible: false` |

`ready: true` chỉ xác nhận Nominatim sẵn sàng; không chứng minh mọi nguồn bổ trợ đang hoạt động. Kết quả `needs_review` hoặc `unresolved` không nhất thiết là lỗi cài đặt; phụ thuộc dữ liệu OSM và địa chỉ.

## 4. Nâng cấp từ bản đang chạy

Dùng đúng thư mục/Compose project hiện tại để tái sử dụng volume `nominatim-data`. Kiểm tra `git status` và lưu thay đổi local trước khi chuyển nhánh; không vượt qua các cảnh báo ghi đè.

```sh
git status --short
git fetch origin
git switch main
git pull --ff-only
```

Nếu chưa có local branch, thay lệnh `git switch` bằng `git switch --track origin/main` sau khi fetch. Nếu checkout trước đây dùng `--single-branch` cho nhánh khác, chạy `git fetch origin main:refs/remotes/origin/main` trước khi switch.

**Không ghi đè .env hiện có:** giữ mật khẩu, image, PBF, volume và cổng đang sử dụng. Kiểm tra cấu hình nguồn dữ liệu và resolver theo mục 2–3.

```sh
docker compose config --quiet
docker compose ps -a
```

Nếu Nominatim đang chạy, chỉ khởi tạo 4 job và cập nhật demo để không đụng đến Nominatim:

```sh
docker compose up -d --build geonames-init wof-init admin-init vn-polygon-init
docker compose logs -f geonames-init wof-init admin-init vn-polygon-init
docker compose ps -a geonames-init wof-init admin-init vn-polygon-init
# Sau khi các job hoàn tất:
docker compose up -d --build --no-deps demo
```

Nếu Nominatim đang dừng, dùng `bash scripts/start-stack.sh` hoặc `docker compose up -d --build --remove-orphans demo nominatim`. SQLite hợp lệ tại ./data sẽ được tái sử dụng.

Kiểm tra lại bước 7. Không chạy `docker compose down -v`, `docker volume rm` hoặc dùng project khác nếu muốn giữ dữ liệu đã import. `docker compose down` không có `-v` sẽ giữ named volume, nhưng vẫn gây gián đoạn.

## 5. Các chế độ/tùy chọn khác

### Bật Reverse Validation

Đặt `REVERSE_VALIDATION_MODE=observe` trong `.env`. Nominatim vẫn đang chạy:

```sh
docker compose up -d --no-deps demo
```

Không cần build image nếu chỉ đổi biến môi trường. Reverse chỉ cung cấp bằng chứng tham khảo và có thể tăng latency. Tắt lại bằng `off` rồi tạo lại demo tương tự.

### Chạy thử Fixture không cần Docker

```sh
npm ci
npm start
```

Mặc định `npm start` dùng fixture, parser rules và port 3000 khi không đặt các biến môi trường host tương ứng. `.env` của Compose không tự được nạp bởi lệnh này. Nếu Docker demo đang chạy trên 3000, có thể chọn `PORT=3001 npm start`. Tọa độ fixture không được dùng làm dữ liệu địa lý thật.

## 6. Vận hành và cập nhật dữ liệu

| Dữ liệu | Lệnh cập nhật bằng Docker |
|---|---|
| GeoNames | `docker compose run --rm --no-deps geonames-init --force` |
| WOF (tên + boundary) | `docker compose run --rm --no-deps -e WOF_INCLUDE_BOUNDARIES=true wof-init --force` |
| WOF (chỉ tên) | `docker compose run --rm --no-deps -e WOF_INCLUDE_BOUNDARIES=false wof-init --force` |
| GIS Việt Nam | `docker compose run --rm --build --no-deps vn-polygon-init --force` rồi `docker compose restart demo` |
| Liên kết địa giới | `docker compose run --rm --build --no-deps admin-init --force`; restart demo. Snapshot được cố định theo revision, nâng revision bằng PR. |
| OSM/Nominatim | Snapshot hoặc replication; không thay SQLite để cập nhật OSM |
| Tên đường, hẻm tự bổ sung | `npm run sync:roads -- <file.csv> --apply`, xem [hướng dẫn](#bổ-sung-tên-đường-hẻm-vào-nominatim) |

Refresh thủ công bằng `--force` yêu cầu tải/import lại ngay cả khi đã có index hợp lệ hoặc mode off. Nếu cần build image init mới trước refresh, thêm `--build` vào `docker compose run`. Chỉ bật WOF name-only khi thực sự muốn bỏ boundary; giữ .env nhất quán với cấu hình đó, nếu không lần up tiếp theo sẽ lại tự nâng cấp boundary.

Có thể chạy hai refresh khác nguồn song song; chỉ restart demo sau khi **cả hai lệnh đã thành công**:

```sh
docker compose run --rm --no-deps geonames-init --force
docker compose run --rm --no-deps wof-init --force
docker compose restart demo
```

Một job thất bại không ghi đè DB cũ. Không thực hiện cùng lúc nhiều job/script ghi cùng một DB. Init chỉ kiểm tra reuse, không tự lên lịch làm mới snapshot; cập nhật là thao tác vận hành riêng. Không cần build lại demo nếu chỉ đổi dữ liệu SQLite. Giữ snapshot/checksum nếu cần tái hiện benchmark.

Dùng dữ liệu đã tải sẵn (file/checkout phải nằm trong ./data để container truy cập được):

```sh
docker compose run --rm --no-deps geonames-init --force --zip /app/data/VN.zip
docker compose run --rm --no-deps wof-init --force --source /app/data/wof-vn
docker compose restart demo
```

Thư mục `./data/wof-vn` phải chứa thư mục con `data/` của bộ export WOF. Các lệnh `npm run sync:geonames` và `npm run sync:wof` vẫn được hỗ trợ cho dev/benchmark chạy trên host, không bắt buộc khi triển khai Docker. Không chạy host import đồng thời với job Docker cho cùng nguồn.

Với OSM, `UPDATE_MODE=none` giữ snapshot PoC; đổi `PBF_URL` không đồng nghĩa tự import lại DB đã tồn tại. Để thử một PBF mới độc lập, dùng Compose project/port khác và volume mới, không xóa DB đang chạy. Sau khi nghiệm thu, có thể đánh giá replication bằng `UPDATE_MODE=continuous` và áp dụng có kiểm soát với backup, kiểm tra `dataUpdated` qua API health. Để benchmark có thể lặp lại, lưu snapshot PBF, checksum, image digest đã kiểm chứng và giữ `UPDATE_MODE=none`.

### Bổ sung tên đường, hẻm vào Nominatim

Dùng khi OSM thiếu tên đường hoặc thiếu hẻm. Dữ liệu chỉ nằm trong Nominatim của bạn, không đưa lên openstreetmap.org. Cần Node 24 và Docker trên host, Nominatim đang chạy.

1. Chép `examples/duong-hem-mau.csv` thành `data/private/duong-hem.csv` (thư mục này không vào Git) rồi điền, mỗi dòng một đường/hẻm. Giữ một file duy nhất cho mọi thành phố.
2. Kiểm tra, chưa thay đổi database: `npm run sync:roads -- data/private/duong-hem.csv`
3. Sửa các lỗi và cảnh báo, rồi nạp: `npm run sync:roads -- data/private/duong-hem.csv --apply`
4. Đổi `GEOCODE_SOURCE_VERSION` trong `.env` rồi chạy `docker compose up -d demo` để không dùng kết quả cache cũ.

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

### Chẩn đoán nhanh

| Hiện tượng | Kiểm tra |
|---|---|
| HTTP 503 / ready false | `docker compose ps -a`, `docker compose logs --tail=100 nominatim`, API /status trong container |
| GeoNames unavailable | Kiểm tra log geonames-init, `data/geonames.sqlite`, quyền đọc/mount; chạy job init/refresh rồi restart demo |
| WOF unavailable | Kiểm tra log wof-init, `data/whosonfirst.sqlite`, quyền đọc/mount; chạy job init/refresh rồi restart demo |
| WOF boundary unavailable | Đặt `WOF_INCLUDE_BOUNDARIES=true`, chạy wof-init với `--force` và restart demo |
| GIS Việt Nam unavailable | Xem `docker compose logs vn-polygon-init` và [hướng dẫn đồng bộ](#đối-chiếu-polygon-việt-nam) |
| Init Exited (1) | Xem `docker compose logs geonames-init wof-init`; kiểm tra network, dung lượng, quyền bind mount. Sau khi sửa, chạy lại job rồi up demo. |
| Search partial | Kiểm tra `searchStopReason`, `attempts[].error`, tải Nominatim và log; không sử dụng suggested khi tra chưa hoàn tất |
| Port 3000 đã dùng | Đổi `DEMO_PORT` rồi chạy `docker compose up -d --no-deps demo` và cập nhật URL truy cập |
| Thiếu RAM / ổ đĩa | Kiểm tra `docker stats --no-stream`, `docker system df`, disk host và tài nguyên Docker Desktop; không xóa volume Nominatim |

**Log và JSON chứa địa chỉ/secret tiềm tàng:** dùng dữ liệu mẫu hoặc đã ẩn danh, che thông tin nhạy cảm trước khi gửi log/JSON.

## 7. Thao tác đa nền tảng

### Chọn lệnh khởi động theo mode

Sửa `.env` bằng editor trước, sau đó chọn đúng dòng. Các lệnh Compose một dòng sau chạy được trên macOS, Linux và PowerShell. Chỉ dùng `--no-deps` khi index/dependency đã sẵn sàng.

| `GEOCODER_MODE` | Khởi động / cập nhật | Dừng Nominatim khi không dùng |
|---|---|---|
| `nominatim` | `docker compose up -d --build --remove-orphans demo nominatim` | |
| `off` hoặc `fixture` | `docker compose up -d --build demo` | `docker compose stop nominatim` |

`off` chỉ tắt geocoder. Có thể đặt các mode nguồn dữ liệu thành off độc lập khi chỉ cần chuyển đổi hành chính.

Biến đã export trong shell có thể ghi đè `.env` của Compose. Nếu sửa `.env` nhưng mode không đổi, kiểm tra các biến shell và `docker compose config --environment` trên máy riêng; output có thể chứa secret, không đưa nguyên output vào ticket/log công khai. `docker compose restart demo` chỉ khởi động lại process với environment cũ; dùng `up -d` để áp dụng `.env` mới.

### Sửa lỗi Bash `set: pipefail: invalid option name` trên Windows

Nếu log hiển thị `invalid option name` ngay dòng 2 `set -euo pipefail`, nguyên nhân thường là file script có xuống dòng **CRLF**: Bash đọc thành `pipefail\r`. Phải chạy bằng Bash, không dùng `sh scripts/start-stack.sh`. Repo đặt `*.sh text eol=lf` trong `.gitattributes` để các lần checkout tiếp theo giữ LF, kể cả khi Git Windows bật `core.autocrlf=true`. File đang có trên máy có thể vẫn cần chuyển một lần.

Tại thư mục repo, mở PowerShell và chuyển riêng script sang LF, UTF-8 không BOM (giữ nội dung script):

```powershell
$scriptPath = (Resolve-Path .\scripts\start-stack.sh).Path
$scriptText = [System.IO.File]::ReadAllText($scriptPath)
$scriptText = $scriptText.Replace("`r`n", "`n")
[System.IO.File]::WriteAllText($scriptPath, $scriptText, [System.Text.UTF8Encoding]::new($false))
bash scripts/start-stack.sh
```

Lệnh cuối cần Bash từ Git for Windows hoặc WSL đã cài và truy cập được Docker. Với Git Bash / WSL / Linux, có thể chuyển file bằng:

```bash
sed -i 's/\r$//' scripts/start-stack.sh
bash scripts/start-stack.sh
```

Cách khác trên mọi OS: trong VS Code đổi **CRLF → LF** ở thanh trạng thái và lưu **UTF-8 không BOM**. Không bỏ `pipefail` để che lỗi xuống dòng. Nếu chưa cần Bash, giữ mode trong `.env` và dùng các lệnh Compose một dòng theo bảng ở trên bằng PowerShell.

### API bằng PowerShell (UTF-8)

Dùng `Invoke-RestMethod` để tránh khác biệt alias `curl` và cách escape JSON giữa Windows PowerShell và PowerShell 7. Các ví dụ dùng byte UTF-8 để giữ dấu tiếng Việt, không cần jq. Chạy từ thư mục repo; đổi cổng nếu đã đổi `DEMO_PORT`.

```powershell
$apiUrl = 'http://127.0.0.1:3000'
Invoke-RestMethod -Uri "$apiUrl/api/health" | ConvertTo-Json -Depth 30

$payload = @{ address = '53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh' } | ConvertTo-Json -Compress
$body = [System.Text.Encoding]::UTF8.GetBytes($payload)
$result = Invoke-RestMethod -Method Post -Uri "$apiUrl/api/geocode/raw" -ContentType 'application/json; charset=utf-8' -Body $body
$result | ConvertTo-Json -Depth 100

$compact = Invoke-RestMethod -Method Post -Uri "$apiUrl/api/geocode/compact" -ContentType 'application/json; charset=utf-8' -Body $body
$compact | ConvertTo-Json -Depth 100 | Set-Content -Encoding UTF8 -Path results-compact.json

$conversion = @{ address = '53/5A đường Nhiêu Tứ, Phường 5, Quận Phú Nhuận, TP. Hồ Chí Minh'; direction = 'old_to_new' } | ConvertTo-Json -Compress
Invoke-RestMethod -Method Post -Uri "$apiUrl/api/address/convert" -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($conversion)) | ConvertTo-Json -Depth 100
```

Chuyển đổi catalog cần `ADMIN_RESOLVER_MODE=observe` hoặc `apply` cùng index hợp lệ. API geocode có thể trả `needs_review` dù HTTP 200; kiểm tra status/candidates/precision, không suy ra đúng tọa độ chỉ từ mã HTTP. Khi health trả lỗi vì Nominatim đang import, xem log và chờ status nội bộ `status: 0`.

### Fixture và phát triển trên host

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

### CSV, import và benchmark

Trên cả ba OS, sau `npm ci`, các lệnh sau dùng cùng cú pháp:

```sh
npm run batch -- examples/addresses.csv results.csv --url http://127.0.0.1:3000
npm run benchmark:geocode -- examples/geocode-benchmark.json --url http://127.0.0.1:3000
npm test
```

CSV cần cột `id,address`, UTF-8; script hỗ trợ BOM, dấu phẩy trong ô quoted và xuống dòng. File output phải chưa tồn tại: đổi tên cho lần chạy sau, không xóa kết quả cũ ngoài ý muốn. `--url` trỏ đến API đang chạy. Bộ benchmark mẫu dùng fixture; muốn đo Nominatim thật cần bộ nhãn tọa độ độc lập của đơn vị vận hành. Batch CSV chỉ xuất tọa độ `suggested`; trường hợp cần xem tất cả ứng viên `needs_review`, dùng API đầy đủ hoặc compact theo mục JSON bên dưới.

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

Import thủ công bằng Node trên host dùng được trên ba OS, thay đường dẫn bằng vị trí thật và bọc đường dẫn có khoảng trắng trong dấu nháy:

```sh
npm run sync:geonames -- --zip "data/VN.zip" --output "data/geonames.sqlite"
npm run sync:wof -- --source "data/wof-vn" --include-boundaries
npm run sync:admin -- --source "data/admin-source"
npm run sync:vn-polygon -- --zip "data/vn_provinces_wards_geojson.zip"
```

ZIP của GeoNames và GIS cần chuẩn bị trước nếu dùng `--zip`; WOF source có thư mục con `data/`; admin source chứa `xa.csv` và `xa-cu-moi.csv` đúng revision. Bỏ `--zip` hoặc `--source` để dùng cơ chế tải của script tương ứng. WOF cần Git trên PATH khi clone; Với Docker, dùng các job refresh tại mục 6 để có runtime thống nhất; sau import thành công restart demo để mở SQLite mới. Không import cùng nguồn từ host và Docker đồng thời.

Benchmark Rules Parser có thể chạy trên host bằng `npm run benchmark:parser` hoặc trong demo bằng `docker compose exec demo node scripts/benchmark-parser.mjs`.

Các ví dụ Bash chuyên sâu phía dưới dùng `curl`, `jq`, `read`, `time`, gán biến `VAR=value command` hoặc dấu `\` nối dòng; chúng không dùng trực tiếp trong PowerShell. Windows có thể dùng WSL hoặc các ví dụ PowerShell tương ứng ở mục này. Đo thời gian import trên PowerShell bằng `Measure-Command { npm run sync:geonames -- --zip "data/VN.zip" --output "data/geonames-measure.sqlite" }`.

### Dừng, sao lưu và nâng cấp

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
| OSM/PostgreSQL | named volume `nominatim-data` của Compose project | Backup DB/volume nhất quán khi Nominatim đã dừng, hoặc dùng quy trình backup PostgreSQL phù hợp; không copy file DB đang ghi |
| GeoNames / WOF / catalog / GIS / điểm nội bộ | `./data` trên host | Dừng các job import và demo trước khi sao chép cả thư mục; giữ metadata nguồn/snapshot |
| Lựa chọn xác nhận đã lưu | named volume `geocode-cache` | Dừng demo trước khi backup volume; đây là dữ liệu cần giữ, không phải cache dù tên volume là vậy |
| Cache geocode | named volume `redis-cache` | Không cần backup, tự tạo lại khi có request |
| Cấu hình | `.env`, revision Git, image/version nguồn | Lưu ở nơi riêng có kiểm soát truy cập; không commit secret |

Named volume không nằm trong checkout Git và không tự đi theo bản sao `./data`. Xác định đúng tên volume thực tế bằng `docker volume ls` và mount của `docker inspect` cho container dự án; xem [backup/restore Docker volumes](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes). Kiểm thử restore ở project độc lập trước khi thay môi trường đang chạy. Không chạy `docker compose down -v`: lệnh này xóa cả DB OSM và dữ liệu lựa chọn đã lưu. `docker compose down` giữ named volumes nhưng dừng/xóa container và network.

Khi nâng cấp trên mọi OS: kiểm tra `git status`, backup, `git fetch origin`, `git switch main`, `git pull --ff-only`, bổ sung biến mới vào `.env` bằng editor rồi dùng lệnh khởi động theo mode với `--build`. Giữ nguyên thư mục/tên Compose project (`-p`/`COMPOSE_PROJECT_NAME` nếu đã đặt), Docker context, mật khẩu DB và cổng để tái sử dụng đúng volume. Không dùng force checkout hoặc tự reset thay đổi local. Sau nâng cấp kiểm tra lại API health và một địa chỉ mẫu.

### Khắc phục lỗi theo nền tảng

| Triệu chứng | Kiểm tra / xử lý |
|---|---|
| `Cannot connect to the Docker daemon` | Mở Docker Desktop, chờ Engine sẵn sàng; Linux kiểm tra service và quyền socket; kiểm tra `docker context show` |
| Windows báo image/OS không tương thích | Chuyển Docker Desktop sang Linux containers; kiểm tra WSL 2/virtualization và kiến trúc image |
| `bash` không được nhận diện trong PowerShell | Dùng lệnh Compose theo bảng mode; hoặc mở Ubuntu WSL và chạy script trong checkout WSL |
| `bad interpreter`, `$'\r'`, lỗi shell trên WSL | Lưu `scripts/start-stack.sh` với line ending LF, gọi `bash scripts/start-stack.sh`; không dùng CRLF cho script Linux |
| Windows chặn `npm.ps1` | Dùng `npm.cmd ci`, `npm.cmd start`, `npm.cmd test`, `npm.cmd run ...` |
| Bind mount bị từ chối / SQLite không ghi được | Kiểm tra Docker Desktop file sharing và quyền thư mục; Linux đặt `DATA_INIT_USER` theo UID:GID có quyền ghi; không chmod 777 |
| `Exited (0)` ở các job init | Bình thường. Với GIS, kiểm tra thêm `vnPolygon.status` trong health |
| API chưa ready, import lâu hoặc OOM | Theo dõi log Nominatim, dung lượng SSD và RAM VM Docker/WSL; dùng quy trình chia nhỏ bước 4, tránh build parser cùng import OSM |
| Cổng 3000 đã dùng | Đổi `DEMO_PORT` trong `.env`, chạy lại Compose up và đổi URL API/batch; Node host dùng `PORT` |
| Sửa `.env` nhưng API vẫn mode cũ | Kiểm tra override shell; dùng Compose up tạo lại demo thay vì restart |
| HTTPS/certificate hoặc tải dữ liệu lỗi | Cấu hình proxy/CA theo tổ chức cho host và Docker build/runtime; không tắt xác minh TLS |

## JSON tra cứu

Sau mỗi lần tra cứu, khối **JSON tra cứu đầy đủ** hiển thị địa chỉ gốc (request), mã HTTP và toàn bộ response API DRS. Nút **Sao chép JSON** lấy đúng nội dung đang hiển thị. Mỗi phần tử attempts chứa results với nguyên dữ liệu ứng viên mà Nominatim trả về cho truy vấn đó (tối đa 5), bao gồm các trường gốc như address, place_rank, importance, boundingbox và osm_id khi có. Ứng viên bị lọc khỏi kết quả DRS vẫn xuất hiện trong results. GeoNames hiển thị toàn bộ dữ liệu quan sát mà API trả về. Lỗi HTTP và lỗi kết nối cũng có JSON chẩn đoán.

### API rút gọn cho DRS Map — POST /api/geocode/compact

Dùng cùng body `{"address":"..."}` như `POST /api/geocode/raw`. Endpoint mới dùng chung luồng Rules Parser, catalog hành chính, Confidence Scoring, cache và dedup; chỉ rút gọn JSON ở bước trả response. Không phát sinh truy vấn Nominatim bổ sung để tạo response. API đầy đủ và các API xác nhận thủ công vẫn giữ nguyên.

```bash
curl -fsS http://127.0.0.1:3000/api/geocode/compact \
  -H 'Content-Type: application/json' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định"}'
```

Ví dụ response từ fixture (tọa độ giả lập, catalog hardcode legacy; không dùng để định tuyến):

```json
{
  "rawAddress": "Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định",
  "normalizedAddress": "Lộc Giang, xã Ân Tường Đông, huyện Hoài Ân, Bình Định",
  "updatedAddress": "Lộc Giang, xã Hoài Ân, Gia Lai",
  "administrativeStatus": "legacy",
  "lat": 14.28,
  "lon": 108.95,
  "confidenceScore": 89,
  "matchLevel": "village",
  "coordinateKind": "synthetic",
  "coordinateSource": { "provider": "fixture", "dataset": "synthetic" },
  "status": "candidate",
  "reviewCandidate": null,
  "reason": "single_verified_candidate",
  "routingEligible": false
}
```

- `rawAddress` giữ đúng chuỗi của request, kể cả khi response cache hit hoặc request được dedup.
- `normalizedAddress` là chuỗi đầu vào đã được chuẩn hóa theo pipeline trước khi đổi địa giới; giữ nguyên các chi tiết số nhà, hẻm, thôn/ấp/tổ.
- `updatedAddress` thay duy nhất phần chuỗi hành chính đã có mapping xác định. Với `ADMIN_RESOLVER_MODE=apply`, `administrativeStatus=exact` là chuyển đổi xác định và `current` là đã ở hệ thống hiện hành; `legacy` là mapping hardcode trước đây. Nếu chuyển đổi mơ hồ, thiếu dữ liệu, tắt dịch vụ hoặc ở chế độ quan sát, `updatedAddress=null`; xem `administrativeStatus` (`ambiguous`, `unresolved`, `disabled`, `observed_exact` / `observed_current` / `observed_ambiguous` / `observed_unresolved`).
- `lat`, `lon`, `confidenceScore`, `matchLevel` và `coordinateKind` chỉ lấy từ ứng viên `suggested` đã được Confidence Scoring chọn sau khi search hoàn tất. Không tự lấy `candidates[0]`, không dùng xác nhận thủ công như một kết quả scoring. Khi điểm hoặc chênh lệch không đủ, tọa độ nằm ngoài xã theo địa chỉ (`polygon_mismatch`), search còn partial, scoring tắt hoặc không có ứng viên, các trường này đều là `null`. `status` và `reason` cho biết vì sao cần duyệt hoặc không tìm thấy.
- `coordinateSource` cho biết `lat`, `lon` bên cạnh nó lấy từ đâu; `null` khi không có tọa độ. Dữ liệu thật trả `{"provider":"nominatim","dataset":"openstreetmap","osmType":"way","osmId":123}`, trong đó `osmType`/`osmId` là đối tượng OSM đã cho tọa độ. Fixture trả `{"provider":"fixture","dataset":"synthetic"}`. GeoNames, WOF, polygon GIS và điểm nội bộ chỉ dùng để đối chiếu, không bao giờ là nguồn của `lat`, `lon`.
- Khi `status=needs_review`, `reviewCandidate` hiển thị ứng viên để kiểm tra: ưu tiên `selection.top` do Confidence Scoring xếp hạng; nếu chưa có top hợp lệ (ví dụ scoring tắt), dùng ứng viên có tọa độ hợp lệ đầu tiên trong danh sách đã xếp hạng theo bằng chứng. Trường này không phải kết quả lựa chọn, không thay đổi trạng thái hay tự điền `lat/lon` chính thức. `reviewCandidate=null` khi không có ứng viên hợp lệ hoặc trạng thái là `candidate` / `unresolved`.
- `routingEligible=false` được giữ để không tự động đưa tọa độ đại diện hoặc giả lập vào lộ trình. `candidate` là đề xuất, không đồng nghĩa địa chỉ đã được người vận hành xác minh. Kết quả cập nhật hành chính và kết quả chọn tọa độ độc lập: có thể xác định địa chỉ mới nhưng chưa chọn được tọa độ (hoặc ngược lại).
- Không có biến môi trường mới. Khuyến nghị `ADMIN_RESOLVER_MODE=apply` và `CONFIDENCE_SCORING_MODE=apply`. Mọi ngưỡng scoring đều lấy từ cấu hình hiện tại. Lỗi request và lỗi upstream giữ nguyên HTTP status như API đầy đủ, trừ trường hợp tra cứu dở dang bên dưới.
- Nominatim lỗi hoặc hết thời gian giữa chừng khi chưa có ứng viên nào: trả HTTP 503 `{"error":"search_incomplete","reason":"upstream_timeout"}` kèm `Retry-After`. Hãy gọi lại sau, không ghi nhận là không tìm thấy. Nếu đã có ứng viên, vẫn trả 200 với `status=needs_review` và `reason=search_incomplete`. API đầy đủ luôn trả 200 kèm `searchStatus: partial`.
- Khi bên gọi ngắt kết nối, service dừng tra cứu và trả lại lượt xử lý, trừ khi có request khác đang chờ cùng địa chỉ.

Ví dụ một phần response `needs_review` từ fixture (tọa độ đại diện giả lập của khu vực, không phải vị trí số nhà):

```json
{
  "status": "needs_review",
  "lat": null,
  "lon": null,
  "confidenceScore": null,
  "reviewCandidate": {
    "address": "Phường Bồng Sơn, Gia Lai, Việt Nam",
    "lat": 14.43,
    "lon": 109.04,
    "confidenceScore": 67,
    "matchLevel": "area",
    "coordinateKind": "synthetic",
    "coordinateSource": { "provider": "fixture", "dataset": "synthetic" },
    "routingEligible": false
  },
  "reason": "no_verified_detail",
  "routingEligible": false
}
```

Với file JSON batch rút gọn, lọc các ứng viên cần duyệt mà vẫn giữ riêng tọa độ tham khảo:

```bash
jq '[.[] | select(.status == "needs_review") |
  {id, rawAddress, updatedAddress, reason, reviewCandidate}]' geocoding-results-compact.json
```

Test riêng: `node --test test/geocoding/geocode-compact.test.mjs`.

### API tra một địa chỉ cho DRS Map — POST /api/geocode

Dành cho `101-hds-drs-map` gọi nội bộ. Body và `data` giống một phần tử `items` trong request và response của `POST /api/v1/geocodes/batch` bên 101, thêm `geocode` là dữ liệu để lưu vào bảng `address_geocodes`. Đổi contract thì phải sửa cả hai service.

```bash
curl -fsS http://127.0.0.1:3000/api/geocode \
  -H 'Content-Type: application/json' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định","external_ref":"HD001","address_type":"rs"}'
```

```json
{
  "code": 200,
  "message": "OK",
  "data": {
    "external_ref": "HD001",
    "address_type": "rs",
    "status": "LOCATED",
    "location": { "lat": 14.28, "lng": 108.95 },
    "is_approximate_location": true,
    "location_storable_until": null,
    "geocode": {
      "address": "Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định",
      "status": "found",
      "lat": 14.28,
      "lng": 108.95,
      "precision": "APPROXIMATE",
      "partial_match": false,
      "formatted_address": "Lộc Giang, Xã Hoài Ân, Gia Lai, Việt Nam",
      "score": 0.89,
      "review_reason": "area_only",
      "candidates": [
        {
          "lat": 14.28,
          "lng": 108.95,
          "formatted_address": "Lộc Giang, Xã Hoài Ân, Gia Lai, Việt Nam",
          "precision": "APPROXIMATE",
          "partial_match": false,
          "score": 0.89
        }
      ],
      "error_message": null,
      "provider": "nominatim",
      "geocoded_at": "2026-12-28T04:19:15.533Z"
    }
  }
}
```

- `address` bắt buộc, tối đa 500 ký tự; `external_ref` (tối đa 50) và `address_type` (tối đa 20) tùy chọn, trả lại nguyên vẹn.
- `LOCATED`: có tọa độ. `is_approximate_location=false` chỉ khi khớp đúng số nhà và được Confidence Scoring chọn; tâm thôn/xã và mọi kết quả `needs_review` đều là `true`.
- `NO_GEOCODE`: không có ứng viên, hoặc ứng viên nằm ngoài khu vực hành chính ghi trong địa chỉ.
- `GEOCODING_UNAVAILABLE`: geocoder tắt, lỗi, bận, tra cứu dở dang hoặc quá 30 giây; gửi lại sau. HTTP vẫn là 200.
- `location_storable_until` luôn `null` vì tọa độ OSM không có hạn lưu.
- `geocode`: tên trường trùng tên cột của `address_geocodes`; `null` khi địa chỉ không có chữ hoặc số.

| Trường | Giá trị |
|---|---|
| `status` | `found`, `not_found`, `error`, ứng với `LOCATED`, `NO_GEOCODE`, `GEOCODING_UNAVAILABLE` |
| `precision` | `ROOFTOP`: đúng số nhà; `GEOMETRIC_CENTER`: tòa nhà, hẻm, đường; `APPROXIMATE`: khu vực. Tọa độ đã chọn luôn là `APPROXIMATE` khi `is_approximate_location=true`; mức khớp gốc nằm trong `candidates` |
| `partial_match` | `true` khi chưa khớp đủ phần chi tiết hoặc khu vực hành chính của địa chỉ |
| `score` | Điểm Confidence Scoring chia 100, từ 0 tới 1; `null` khi tắt chấm điểm. Không cùng công thức với điểm 101 tự chấm |
| `review_reason` | `null`: tin được; `area_only`: chỉ là tâm thôn; còn lại là `reason` của `/raw`, ví dụ `below_min_score` |
| `candidates` | Mọi ứng viên có tọa độ, kể cả ứng viên bị loại khi `status=not_found` |
| `error_message` | Mã lỗi khi `status=error`, ví dụ `busy`, `timeout`, `upstream_timeout`; không chứa địa chỉ |
| `provider` | `nominatim`, hoặc `fixture` khi chạy dữ liệu giả lập |
| `geocoded_at` | Thời điểm 102 trả lời (UTC); kết quả lấy từ cache có thể được tra trước đó |

- 101 tự đặt `address_key` (từ `address`), `expires_at` (theo cấu hình TTL), `id`, `created_at` và `updated_at`.
- Lỗi cũng dùng `{code, message, data}`: 401, 413, 415, 422 (`data.errors`), 429, 500. API này không lưu hợp đồng như bên 101.

**Thay đổi không tương thích:** response đầy đủ trước đây của `POST /api/geocode` (`candidates`, `attempts`, `suggested`, `confirmationReceipt`...) nay ở `POST /api/geocode/raw`, giữ nguyên request, response và mã lỗi. UI, `npm run batch` và `benchmark:geocode` dùng `/raw`.

### Link mở Google Maps — `includeGoogleMapsUrl`

Thêm `"includeGoogleMapsUrl": true` vào body của `POST /api/geocode/raw` hoặc `POST /api/geocode/compact` để nhận thêm `googleMapsUrl`. Mặc định là `false` và response không có trường này. Giá trị không phải boolean trả HTTP 400 `invalid_include_google_maps_url`.

```bash
curl -fsS http://127.0.0.1:3000/api/geocode/compact \
  -H 'Content-Type: application/json' \
  -d '{"address":"Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định","includeGoogleMapsUrl":true}'
```

```json
{ "googleMapsUrl": "https://www.google.com/maps/search/?api=1&query=14.28%2C108.95" }
```

- API đầy đủ: có trong từng phần tử `candidates[]` và trong `suggested`.
- API rút gọn: có ở cấp ngoài cùng (`null` khi `lat`, `lon` là `null`) và trong `reviewCandidate`.
- Link theo [Maps URLs](https://developers.google.com/maps/documentation/urls/get-started), không cần API key. Service không gọi Google; link chỉ chứa tọa độ, không chứa địa chỉ. Google chỉ nhận tọa độ khi có người mở link.
- Link ghim đúng tọa độ do Nominatim/OSM trả về, không phải kết quả geocoding của Google và không làm tăng độ chính xác.

## Chạy danh sách CSV

Chạy lệnh sau khi API đã sẵn sàng (Node.js 24 trở lên).

```sh
ADDRESS_DEDUP_MODE=exact npm run batch -- examples/addresses.csv results.csv
```

Khi bật dedup, batch tra cứu một lần cho mỗi địa chỉ trùng chính xác trong cùng lần chạy và vẫn xuất đủ dòng/id theo thứ tự đầu vào. Dùng DB tạm trên đĩa, tự dọn khi kết thúc; lỗi kỹ thuật không được lưu tái sử dụng.

CSV đầu vào là UTF-8 với các cột `id,address`. Kết quả ghi trạng thái, cấp đối tượng, nguồn, tọa độ ứng viên được đề xuất và số ứng viên. Dòng cần duyệt hoặc thiếu dữ liệu có ô tọa độ trống. Lỗi kỹ thuật có trạng thái `error` và script trả mã thoát khác 0 nếu có dòng lỗi. Tên file đầu ra phải mới. Dùng `--url` để chọn cổng khác.

## Cách đọc kết quả

| Trạng thái | Ý nghĩa |
|---|---|
| `candidate` | Có duy nhất một ứng viên cấp địa chỉ khớp số nhà/đường và chuỗi hành chính, hoặc nếu không có địa chỉ khớp thì có duy nhất một ứng viên cấp thôn khớp tên và chuỗi hành chính; search hoàn tất |
| `needs_review` | Có ứng viên để xem, còn thiếu căn cứ để chọn tọa độ |
| `unresolved` | Không có ứng viên hợp lệ; kiểm tra `searchStatus` để phân biệt hết truy vấn và tra cứu chưa hoàn tất |

Demo có ba ánh xạ địa giới Bình Định cũ → Gia Lai theo Nghị quyết 1664 và một số chuỗi phường cũ Phú Nhuận theo Nghị quyết 1685 (xem mục nhận diện hẻm). Chưa có ánh xạ toàn quốc. `searchStatus: partial` không có `suggested` dù có ứng viên để xem. Khi gặp địa chỉ khác, API vẫn trả ứng viên từ Nominatim để người dùng xem. Tất cả kết quả mang `routingEligible: false`. Tọa độ OSM đại diện cho đối tượng tìm được, cần xác minh độc lập để dùng làm điểm dừng. Demo xử lý CSV tuần tự tại máy người chạy, chưa có lưu job, cache, quyền người duyệt hoặc bộ đo sai số trên pin thực địa. Chạy trong môi trường nội bộ với dữ liệu thử.

## Cấu trúc thư mục

| Đường dẫn | Nội dung |
|---|---|
| `src/api.ts` | File API duy nhất ở ngoài module: khai báo route, xác thực, khởi động HTTP server |
| `src/modules/address/` | Phân tích và chuẩn hóa địa chỉ Việt Nam, khóa địa chỉ |
| `src/modules/administrative/` | Chuyển đổi địa giới cũ và mới |
| `src/modules/geodata/` | Đọc GeoNames, WOF, GIS Việt Nam, điểm địa chỉ cục bộ, hình học ranh giới |
| `src/modules/geocoding/` | Lập truy vấn, gọi Nominatim, kiểm tra và chấm điểm ứng viên, dạng kết quả rút gọn |
| `src/modules/cache/` | Cache Redis, gộp yêu cầu trùng và hàng đợi |
| `src/modules/confirmations/` | Lưu lựa chọn của người vận hành |
| `src/modules/auth/` | API key |
| `src/modules/http/` | Đọc request, gửi response, header bảo mật |
| `src/modules/shared/` | Cấu hình và hàm dùng chung |
| `scripts/` | Lệnh import dữ liệu, batch, benchmark |
| `test/` | Toàn bộ test, chia thư mục theo module; `test/helpers/` chứa phần giả lập |

Mỗi module chỉ công khai những gì có trong `index.ts` của nó. `src/api.ts`, các script và module khác import qua `index.ts`, không import file bên trong. Riêng test được import trực tiếp file cần kiểm thử.

## Kiểm tra và tài liệu

Trước khi commit: `npm run format` định dạng code bằng Prettier, `npm run format:check` chỉ kiểm tra. Markdown và thư mục `examples/` không được định dạng tự động.

`src/` là TypeScript; `public/`, `scripts/` và `test/` là JavaScript. Node 24 chạy thẳng file `.ts`, không có bước build. Node chỉ bỏ type chứ không kiểm tra, nên phải chạy `npm run typecheck` trước khi commit. Import ghi rõ đuôi `.ts`; không dùng `enum`, `namespace` hay parameter properties.

`npm test` kiểm tra parser, alias địa giới, query planner, xếp hạng, Nominatim Search/Reverse qua HTTP mô phỏng, GeoNames/WOF, boundary và benchmark. Không thay thế kiểm thử import/độ chính xác trên dữ liệu thực tế.

- [Geofabrik Việt Nam](https://download.geofabrik.de/asia/vietnam/)
- [Cấu hình image Nominatim](https://github.com/mediagis/nominatim-docker/blob/master/howto.md)
- [Nominatim Search API](https://nominatim.org/release-docs/latest/api/Search/)
- [Nghị quyết 1664](https://xaydungchinhsach.chinhphu.vn/toan-van-nghi-quyet-so-1664-nq-ubtvqh15-sap-xep-cac-dvhc-cap-xa-cua-tinh-gia-lai-nam-2025-119250616194200895.htm)
- [© OpenStreetMap contributors và giấy phép ODbL](https://www.openstreetmap.org/copyright)

## Đối chiếu địa danh với GeoNames

Chỉ mục `data/geonames.sqlite` được tạo bằng Node.js và được API đọc ở chế độ chỉ đọc.

### Môi trường riêng cho đồng bộ GeoNames ngoài Docker (tùy chọn)

| Thành phần | Cấu hình |
|---|---|
| Host | macOS/Linux/Windows (PowerShell hoặc WSL), Git; Docker tùy chọn cho import trực tiếp bằng Node |
| Runtime trên host | Node.js >= 24, npm |
| Thư viện import | `adm-zip` từ package-lock.json, `node:sqlite` |
| API/UI trong Docker | Node.js 24 |
| Nominatim | `mediagis/nominatim:5.3` (image độc lập, đóng gói sẵn runtime nội bộ) |
| Batch CSV tùy chọn | `npm run batch` hoặc gọi REST API |
| Outbound HTTPS cho GeoNames | download.geonames.org, registry.npmjs.org khi npm ci |

Chạy tất cả các lệnh từ thư mục gốc của repo. Cấu hình file `.env` từ `.env.example` và đặt mật khẩu Nominatim riêng trước khi chạy Docker Compose lần đầu.

### Import GeoNames trên host (tùy chọn)

Thông thường Docker job `geonames-init` tự xử lý. Các lệnh dưới dành cho dev/benchmark ngoài Docker.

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

Lần đầu cài bằng Docker, job geonames-init tự tạo index theo [quy trình cài mới](#3-cài-mới-trên-main). Nếu tự nhập trên host hoặc refresh job Docker trong khi demo đang chạy, restart sau khi import:

```sh
docker compose restart demo
docker compose exec demo ls -lh /app/data/geonames.sqlite
```

Kiểm tra `geonames.status` và `snapshot` trong **POST /api/geocode/raw**, không phải health API. `unavailable` cho biết chưa đọc được chỉ mục; `disabled` cho biết đã tắt quan sát. Không cần dừng hay import lại Nominatim để cập nhật GeoNames.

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

Chạy nhiều lượt và lấy trung vị. Windows PowerShell dùng `Measure-Command` như mục 7.

**Luồng quan sát.** Sau khi chuẩn hóa, API tra lần lượt các thành phần phân cách bằng dấu phẩy, từ chi tiết tới địa bàn rộng hơn. Ở thành phần đầu tiên có kết quả, ứng dụng tìm cả tên và bí danh, xếp các gợi ý theo số tên đơn vị cha khớp ngữ cảnh rồi ưu tiên khớp có dấu. Giao diện cho xem tối đa 5 ứng viên cùng tổng số trùng tên. Trường matchedParents cho biết chính xác cấp cha nào khớp. Một tên duy nhất hoặc một tỉnh trùng tên chỉ là gợi ý. Các mã địa bàn cũ và mới đôi khi thiếu liên kết trong nguồn, khi đó giao diện hiển thị phần thông tin xác định được.

POST /api/geocode/raw bổ sung trường `geonames` gồm trạng thái, snapshot, từ khóa đã khớp, cờ `parentFallback`, tổng số và danh sách ứng viên. Các trạng thái gồm `found`, `ambiguous`, `no_match`, `unavailable` và `disabled`. Chỉ mục thiếu hoặc lỗi vẫn cho phép tra Nominatim. Để tắt quan sát, đặt biến môi trường `GEONAMES_MODE=off` cho Node hoặc đặt trong .env rồi tạo lại service demo bằng Compose.

**Đánh giá theo lô.** Chạy script batch trên cùng một CSV có nhãn xã/thôn. Các cột `geonames_term`, `geonames_status`, `geonames_total`, `geonames_parent_fallback`, `geonames_ids` và `geonames_snapshot` cho phép đếm tỷ lệ tìm được, tỷ lệ mơ hồ và đối chiếu thủ công top 5. Ghi riêng các dòng chỉ tìm được thành phần địa chỉ rộng hơn. Chế độ này thu thập bằng chứng để chọn quy tắc thử tiếp theo. Việc thay đổi thứ tự truy vấn hoặc đưa gợi ý vào viewbox cần một lượt đánh giá riêng trên tập có nhãn.

Nguồn tên, bí danh và mã địa danh: [GeoNames](https://www.geonames.org/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Chỉ mục được lọc theo quốc gia, loại đối tượng và chuẩn hóa tên từ [bản trích xuất chính thức](https://download.geonames.org/export/dump/).

## Rules Parser tiếng Việt

Parser chạy trong Node.js, nhận diện số nhà, đường, hẻm và các cấp địa giới. Thành phần chưa đủ căn cứ được giữ trong `unclassified`. API trả `addressParser.mode=rules`; không cần sidecar.

Chạy benchmark có nhãn bằng `npm run benchmark:parser`. Có thể truyền file khác bằng `npm run benchmark:parser -- /path/to/labeled.json` với các phần tử `{address, expected}`. Kết quả gồm số trường khớp và P50/P95 thời gian parse.

## Đối chiếu polygon Việt Nam

DRS dùng [Vietnamese Provinces Database GIS v5.2.0](https://github.com/thanglequoc/vietnamese-provinces-database/releases/tag/v5.2.0) để kiểm tra tọa độ có nằm trong xã theo địa chỉ hay không. Nguồn này bổ sung cho WOF, GeoNames và Admin Resolver. Chỉ mục hiện hành có 34 tỉnh/thành và 3.321 đơn vị cấp xã. Mốc danh mục là 20/09/2026. Mốc này không xác nhận ngày đo thực địa của từng đường biên.

### Bật trên máy đang chạy

Giữ nguyên mật khẩu, cấu hình Nominatim, parser, WOF và các volume. Docker mặc định bật `VN_POLYGON_MODE=apply`. File `.env` đang có `VN_POLYGON_MODE=observe` vẫn giữ `observe`, cần tự đổi. Để so sánh mã cấp xã, dùng `ADMIN_RESOLVER_MODE=observe` hoặc giữ `apply` nếu đang dùng. Với `legacy` hoặc `off`, GIS vẫn tìm được vùng chứa điểm nhưng thiếu mã kỳ vọng để kết luận khớp. Để tắt riêng GIS, đặt `VN_POLYGON_MODE=off`.

| Chế độ | Tác dụng |
|---|---|
| `off` | Không đối chiếu |
| `observe` | Chỉ ghi `vnPolygon` vào response |
| `apply` | Như `observe`, thêm: ứng viên đề xuất có trạng thái `mismatch` chuyển sang `needs_review` với `reason=polygon_mismatch`. Chỉ có tác dụng khi `ADMIN_RESOLVER_MODE=apply`; với chế độ khác, GIS chạy như `observe` và health báo `vnPolygon.mode=observe` |

```dotenv
VN_POLYGON_MODE=apply
ADMIN_RESOLVER_MODE=apply
```

Khi Nominatim đang chạy, dùng các lệnh sau từ thư mục dự án. Chọn cùng Compose project với stack hiện có.

```sh
docker compose run --rm --build --no-deps admin-init
docker compose run --rm --build --no-deps vn-polygon-init --force
docker compose up -d --build --no-deps demo
docker compose exec demo node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>r.json()).then(h=>console.log(h.vnPolygon,h.administrative.status))"
```

Kiểm tra `vnPolygon.status=ready`, `snapshot.provinces=34`, `snapshot.wards=3321` và `administrative.status=ready`. Không cần nhập lại OSM. Khi chỉ thay chỉ mục đang dùng, chạy `docker compose restart demo`. Sau khi thay biến môi trường, tạo lại container demo bằng `docker compose up -d --no-deps demo`.

### Đồng bộ và xác minh

- Job `vn-polygon-init` dùng bản [ZIP gốc cố định](https://raw.githubusercontent.com/thanglequoc/vietnamese-provinces-database/62b1abdfe39625289c37a58ef6678e9db3d37f84/json/vn_provinces_wards_geojson.zip) khoảng 50 MB. Cần cho phép HTTPS đến `raw.githubusercontent.com`. Chỉ mục SQLite khoảng 160 MiB, cần chỗ trống cho cả bản cũ và bản tạm khi đồng bộ lại.
- Job kiểm tra SHA-256 của ZIP, đọc từng GeoJSON, kiểm tra vòng khép kín, tọa độ, diện tích khác 0 và danh sách cặp mã tỉnh/xã đối chiếu với `xa.csv` ở revision `17bc7dd`. Sau khi kiểm tra SQLite và R-tree, job mới thay file trên cùng filesystem. Không chạy đồng thời hai job ghi cùng chỉ mục.
- Khởi động tự động dùng lại chỉ mục hợp lệ. Khi nguồn không khả dụng, job tự động ghi lỗi và cho phép demo chạy. Xem `docker compose logs vn-polygon-init` và health, vì `ready` của geocoder và trạng thái GIS độc lập. Cập nhật thủ công bằng `--force` trả mã lỗi khi thất bại và giữ bản cũ.
- Offline trên Docker, đặt ZIP nguyên bản vào `./data/vn_provinces_wards_geojson.zip` rồi đặt `VN_POLYGON_ZIP=/app/data/vn_provinces_wards_geojson.zip`. Có thể dùng `docker compose run --rm --build --no-deps vn-polygon-init --zip /app/data/vn_provinces_wards_geojson.zip`.
- Trên host có Node.js 24, chạy `npm ci` và `npm run sync:vn-polygon`. Có thể thêm `-- --force` hoặc `-- --zip data/vn_provinces_wards_geojson.zip`. Đặt biến môi trường cho tiến trình Node khi chạy trực tiếp. Để kiểm thử thêm với ZIP thật, đặt `VN_POLYGON_TEST_ZIP` trỏ tới file ZIP trước khi chạy `npm test`. Bài kiểm thử dùng DB tạm riêng.

### Đọc kết quả GIS

`POST /api/geocode/raw` trả `vnPolygon.expected` và `vnPolygon.pointChecks`. Chỉ mục `candidateIndex` tính từ 0 trong `candidates`. Kiểm tra tối đa ba ứng viên đầu, ưu tiên giữ ứng viên được đề xuất nếu nó nằm ngoài nhóm này. `truncated=true` khi còn ứng viên chưa kiểm tra. Các điểm fixture trả `synthetic`. Giao diện hiển thị trong mục **Đối chiếu không gian**. API compact giữ nguyên định dạng.

| Trạng thái điểm | Diễn giải |
|---|---|
| `match` / `mismatch` | Một xã và một tỉnh nhất quán về hình học, so sánh với mã duy nhất từ catalog hiện hành hoặc chuyển đổi cũ → mới toàn bộ |
| `ambiguous` | Có nhiều vùng cùng cấp chứa điểm, hoặc địa chỉ cũ có quan hệ chưa xác định. Xem `spatialStatus` và `expected.status` để phân biệt |
| `boundary` | Tọa độ nằm trên biên một vùng. Biên chung có nhiều vùng khớp trả `ambiguous` |
| `inconsistent` | Mã tỉnh của xã khác tỉnh chứa tọa độ |
| `no_coverage` | Thiếu vùng chứa điểm ở một hoặc cả hai cấp |
| `no_context` | Thiếu mã kỳ vọng hoặc mốc danh mục không tương thích |
| `unavailable` / `invalid_coordinate` | Dữ liệu không đọc được hoặc tọa độ đầu vào không hợp lệ |

R-tree lọc theo khung bao, sau đó DRS kiểm tra từng polygon, kể cả vùng loại trừ bên trong. Không giới hạn tìm kiếm theo tỉnh kỳ vọng. Ví dụ điểm thử `lat=22.520, lon=103.937` thuộc cả `02647`, `02683`, `02746` trên bản v5.2.0 ([issue #203](https://github.com/thanglequoc/vietnamese-provinces-database/issues/203)). Hệ thống giữ cả ba kết quả. Một hình học hợp lệ vẫn có thể chồng lấn hình học khác.

Ở chế độ `apply`, chỉ `mismatch` mới rút đề xuất. `ambiguous`, `boundary`, `inconsistent`, `no_coverage`, `no_context` và lỗi dữ liệu không đổi kết quả. GIS không chọn ứng viên khác thay thế, không đổi truy vấn, điểm tin cậy, thứ tự `candidates` hay `routingEligible`; ứng viên bị rút vẫn nằm ở `selection.top` và `reviewCandidate`. Điểm gần ranh giới có thể bị báo lệch do sai số của OSM hoặc polygon, nên cần người duyệt. Khớp địa bàn chưa xác minh số nhà hoặc sai số ≤ 500 m. Bộ hiện hành không thay thế polygon lịch sử hay `ADMIN_BOUNDARY_FILE` đã kiểm định cho `/api/address/convert`. Không dùng tọa độ do geocoder vừa sinh để tự chọn xã khi chia tách.

Nguồn hình học theo [tài liệu GIS](https://github.com/thanglequoc/vietnamese-provinces-database/blob/v5.2.0/docs/gis/README.md) là [bản đồ tra cứu của Nhà xuất bản Tài nguyên – Môi trường và Bản đồ Việt Nam](https://sapnhap.bando.com.vn/). Kiểm tra điều kiện tái sử dụng dữ liệu gốc trước khi triển khai thương mại. Mã nguồn kho dữ liệu có [giấy phép MIT](https://github.com/thanglequoc/vietnamese-provinces-database/blob/v5.2.0/LICENSE). Repo DRS không lưu ZIP hay SQLite.

## Who’s On First (WOF) — Việt Nam

Nguồn thứ ba của PoC là [Who’s On First administrative Vietnam](https://github.com/whosonfirst-data/whosonfirst-data-admin-vn), một gazetteer hành chính (không phải tile map hay cơ sở dữ liệu số nhà). Luồng Node.js: chuẩn hóa địa chỉ → Address Parser → GeoNames + WOF (đối chiếu địa danh) → Nominatim/OSM → ứng viên và JSON. WOF chỉ cung cấp bằng chứng, không lọc cứng, không chọn tọa độ thay Nominatim hoặc thay đổi routingEligible.

### Cài và cập nhật dữ liệu

Docker job `wof-init` tự đồng bộ với cấu hình `WOF_INCLUDE_BOUNDARIES`. Xem [lệnh cập nhật bằng Docker](#6-vận-hành-và-cập-nhật-dữ-liệu). Các lệnh bên dưới là tùy chọn ngoài Docker, cần Node.js >=24, Git, outbound HTTPS tới github.com. Không cần DB server bổ sung. Từ thư mục repo:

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

## Nhận diện hẻm, truy vấn và đối chiếu

Ví dụ `53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh`: giữ nguyên số nhà `53/5A`; phân tích `hẻm 53` + số nhà còn lại `5A` là **giả thuyết**, không phải dữ liệu xác minh. Tên Phú Nhuận không có tiền tố vẫn mơ hồ giữa quận cũ và phường mới.

- Query planner giữ truy vấn gốc, thử địa giới mới khi đủ chuỗi hành chính, và tạo biến thể số nhà/hẻm/đường cùng ngữ cảnh; Structured Search dùng tham số riêng của Nominatim thay vì kết hợp với `q`. Khi gặp ứng viên có đường tương thích và địa bàn hợp lý, có thể thử thêm biến thể dùng tên phường từ ứng viên. Đây là giả thuyết, không tự đổi địa chỉ khách hàng.
- Ánh xạ cục bộ theo Nghị quyết 1664 và 1685/NQ-UBTVQH15: giữ ba chuỗi cũ Bình Định → Gia Lai, thêm các phường cũ nguyên vẹn của Quận Phú Nhuận → Cầu Kiệu, Đức Nhuận, Phú Nhuận. Không chuyển toàn quận Phú Nhuận thành một phường; không ánh xạ phường cũ bị chia nếu thiếu dữ kiện. Chưa bao phủ cả nước.
- Mỗi lần tra thử tối đa 12 biến thể, tuần tự, giới hạn upstream khoảng 22 giây cho request geocode (bao gồm parser và thời gian trôi qua các bước local), mỗi HTTP Nominatim tối đa 8 giây. Nếu đã có phản hồi nhưng truy vấn sau lỗi/hết thời gian, JSON báo `searchStatus: partial`, không gợi ý tọa độ; lỗi upstream đầu tiên vẫn trả HTTP 503. Riêng API rút gọn trả 503 `search_incomplete` khi chưa có ứng viên nào.
- Xếp hạng theo bằng chứng số nhà, tên đường/hẻm, cấp đối tượng và hành chính. Các trường `houseMatches`, `streetMatches`, `alleyMatches`, `administrativeMatch`, `validation`, `objectLevel`, `matchLevel` giúp phân biệt số nhà với tòa nhà, hẻm, đường và địa bàn. Giữ raw response ở `attempts[].results`, tham số structured, lỗi từng lượt và trạng thái hoàn tất. Xem/copy toàn bộ JSON từ UI.
- Chỉ đề xuất ứng viên khi duy nhất có bằng chứng khớp yêu cầu và chuỗi hành chính; `routingEligible: false` vẫn bắt buộc. Ví dụ kết quả OSM "Chung cư Nhiêu Tứ 1, Hẻm 53 Nhiêu Tứ, Phường Cầu Kiệu" có thể hỗ trợ truy vấn hẻm/phường tiếp theo, nhưng không chứng minh tọa độ nhà 53/5A.

### Kiểm tra ranh giới WOF (tùy chọn)

Mặc định Docker init bật boundary. Nếu cần refresh:

```sh
docker compose run --rm --no-deps -e WOF_INCLUDE_BOUNDARIES=true wof-init --force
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

Xem [quy trình nâng cấp](#4-nâng-cấp-từ-bản-đang-chạy). Giữ volume Nominatim; không cần import lại OSM.


## Cấu hình toàn bộ dịch vụ, cache và chuyển đổi địa chỉ

Các biến dưới đây nằm trong `.env.example`. Tạo hoặc bổ sung vào `.env`, không ghi đè mật khẩu và cấu hình DB hiện tại. Các mode nguồn dữ liệu/cache giữ mặc định cũ; ba mode cải thiện truy vấn mới mặc định apply và có thể tắt độc lập. Chạy `bash scripts/start-stack.sh` trên macOS/Linux/WSL sau mỗi lần đổi cấu hình; Windows PowerShell dùng bảng theo mode ở mục 7. Script chọn đúng container Nominatim, dừng container không dùng (không xóa volume), và để các job init bỏ qua nguồn đã tắt. Không dùng lệnh Compose up toàn stack không chỉ định service khi muốn tắt Nominatim. Khi chỉ cần chuyển đổi địa chỉ, có thể chạy demo với geocoder off và parser rules.

| Biến | Mặc định | Giá trị / tác dụng |
|---|---|---|
| `GEOCODER_MODE` | nominatim (Docker), fixture (host) | nominatim = OSM thật; off = không gọi Nominatim; fixture = test giả lập |
| `GEONAMES_MODE` | observe | off / observe |
| `WOF_MODE` | observe | off / observe |
| `WOF_INCLUDE_BOUNDARIES` | true | true / false, điều khiển import geometry WOF |
| `WOF_POINT_CHECK_MODE` | observe | off / observe, điều khiển kiểm tra điểm với boundary WOF; cần WOF đang bật |
| `VN_POLYGON_MODE` | apply | off / observe / apply, kiểm tra polygon sau khi chọn ứng viên, độc lập với WOF; apply chuyển đề xuất lệch xã sang needs_review khi `ADMIN_RESOLVER_MODE=apply` |
| `VN_POLYGON_ZIP` | trống | Đường dẫn ZIP gốc trong container khi chạy offline, ví dụ `/app/data/vn_provinces_wards_geojson.zip` |
| `VN_POLYGON_DB` | `data/vn-boundaries.sqlite` | Đường dẫn đọc trên host. Compose đặt cố định `/app/data/vn-boundaries.sqlite` |
| `REVERSE_VALIDATION_MODE` | off | off / observe, cần Nominatim để reverse thật |
| `ADMIN_RESOLVER_MODE` | legacy | off = bỏ mapping; legacy = mapping hardcode cũ; observe = trả đối chiếu catalog nhưng giữ query cũ; apply = dùng mapping chính xác và mở rộng truy vấn có kiểm soát cho quan hệ chưa chắc chắn (không tự chọn mapping) |
| `ADMIN_BOUNDARY_MODE` | off | off / observe / apply, chỉ áp dụng kết quả GIS khi resolver apply |
| `ADMIN_BOUNDARY_FILE` | /app/data/admin-boundaries.geojson | file boundary tùy chọn do đơn vị vận hành cung cấp |
| `ADMIN_SOURCE_DIR` | trống | thư mục offline trong container, chứa đúng hai CSV của revision đã pin |
| `ADAPTIVE_SEARCH_MODE` | apply | off / apply: bỏ truy vấn cấp đường hoặc khu vực còn lại khi đã có đường khớp địa bàn |
| `LOCAL_ADDRESS_POINTS_MODE` | off | off / observe: đối chiếu điểm số nhà từ JSONL nội bộ |
| `LOCAL_ADDRESS_POINTS_FILE` | data/address-points.jsonl | đường dẫn file JSONL; Docker dùng /app/data/address-points.jsonl |
| `VN_NORMALIZATION_MODE` | apply | off / apply: chuẩn hóa phường/quận số, bỏ dấu gạch đứng riêng và ký tự `=-` đầu dòng, viết đủ tên tỉnh/huyện viết tắt (TT Huế, Kontum, Vũng Tàu, BMT, TDM), coi "Hòa" và "Hoà" là một khi so với catalog, nhận diện chuỗi hành chính từ catalog; sai loại xã/phường/thị trấn chỉ là giả thuyết |
| `CONTEXT_SEARCH_MODE` | apply | off / apply: truy vấn theo các phường đích khi chia tách (tối đa 4), tìm đường trong quận cũ khi thiếu mapping, thử alias OSM và viewbox mềm từ ranh giới phường đã đối chiếu |
| `RURAL_SEARCH_MODE` | apply | off / apply: phân tích thôn/ấp/khóm/tổ/khu phố, truy vấn locality có/không tiền tố, tách đường và locality; không nâng cấp độ chính xác từ centroid |
| `CONFIDENCE_SCORING_MODE` | apply | off / apply: xếp hạng, phân tích điểm và kiểm tra chênh lệch ứng viên đủ điều kiện |
| `CONFIDENCE_MIN_SCORE` | 80 | Ngưỡng điểm đề xuất, số nguyên 1–100 |
| `CONFIDENCE_MIN_MARGIN` | 10 | Chênh lệch tối thiểu giữa hai ứng viên đủ điều kiện, số nguyên 1–100 |
| `ADDRESS_CONFIRMATION_MODE` | off | off / apply: lưu và tra lại lựa chọn của người vận hành |
| `ADDRESS_CONFIRMATION_TOKEN` | rỗng | Secret tối thiểu 24 ký tự khi bật lưu xác nhận; không commit vào Git |
| `ADDRESS_CONFIRMATION_DB` | /app/cache/address-confirmations.sqlite (Docker) | SQLite dùng volume geocode-cache; host mặc định data/cache/address-confirmations.sqlite |
| `GEOCODE_API_KEY` | trống | Khóa dùng chung, tối thiểu 24 ký tự. Khi đặt, `/api/geocode`, `/api/geocode/raw`, `/api/geocode/compact` và `/api/address/convert` yêu cầu header `X-API-Key`, sai hoặc thiếu trả 401. `npm run batch` và `benchmark:geocode` đọc cùng biến này từ shell. Bắt buộc đặt trước khi cho máy khác truy cập API |
| `GEOCODE_MAX_CONCURRENT` | 4 | Số địa chỉ xử lý cùng lúc, 1–32. Tăng thì phải đo lại tải Nominatim |
| `GEOCODE_MAX_QUEUE` | 16 | Số request được chờ khi đã đủ lượt xử lý, 0–256; 0 = trả 429 ngay |
| `GEOCODE_QUEUE_TIMEOUT_MS` | 5000 | Thời gian chờ tối đa trong hàng đợi, 1–30000; quá hạn trả 429 kèm `Retry-After` |
| `POSTGRES_SHARED_BUFFERS`, `POSTGRES_MAINTENANCE_WORK_MEM`, `POSTGRES_EFFECTIVE_CACHE_SIZE` | 2GB, 1GB, 8GB | Bộ nhớ Postgres của Nominatim, xem mục 2 |
| `ADDRESS_DEDUP_MODE` | exact (Docker), off (host) | off / exact, gộp request đồng thời trùng chính xác và hỗ trợ batch |
| `GEOCODE_CACHE_MODE` | off (`.env.example`: read_write) | off / read_only / read_write; chưa hoạt động khi thiếu `GEOCODE_SOURCE_VERSION` |
| `GEOCODE_CACHE_TTL_SECONDS` | 86400 | TTL kết quả dương, 1–31536000 giây |
| `GEOCODE_CACHE_NEGATIVE_TTL_SECONDS` | 900 | TTL no-match/kết quả chưa xác định, 1–86400 giây |
| `GEOCODE_CACHE_MAX_MEMORY` | 256mb | `maxmemory` của Redis trong Compose, gồm cả response và search; khi đầy, Redis loại bản ghi lâu không dùng nhất |
| `REDIS_URL` | redis://redis:6379 (Docker), redis://127.0.0.1:6379 (host) | `redis://` hoặc `rediss://`; chỉ đổi khi dùng Redis khác. Khi đó `GEOCODE_CACHE_MAX_MEMORY` không có tác dụng, tự cấu hình `maxmemory` và policy bên Redis đó |
| `REDIS_IMAGE` | redis:7-alpine | image Redis |
| `GEOCODE_SOURCE_VERSION` | trống | bắt buộc cho cache OSM thật; mã nhận diện snapshot PBF/database đang dùng, gợi ý `vietnam-<dataUpdated trong /api/health>`; đổi khi dữ liệu OSM đổi |
| `NOMINATIM_PASSWORD` | trống | bắt buộc nếu Nominatim bật; giữ mật khẩu DB đã import |
| `NOMINATIM_IMAGE` | mediagis/nominatim:5.3 | image provider |
| `PBF_URL` | Vietnam latest Geofabrik | nguồn import lần đầu |
| `UPDATE_MODE` | none | chế độ replication Nominatim |
| `DEMO_PORT` | 3000 | cổng loopback host |
| `DATA_INIT_USER` | 0:0 | uid:gid chạy job import |

Biến runtime được Compose đặt sẵn: `NOMINATIM_URL=http://nominatim:8080`, `GEONAMES_DB=/app/data/geonames.sqlite`, `WOF_DB=/app/data/whosonfirst.sqlite`, `ADMIN_DB=/app/data/admin.sqlite`. Khi chạy Node trực tiếp trên host, tự export các biến tương ứng (path SQLite mặc định dưới data/, cache Redis tại `REDIS_URL`; PORT và HOST mặc định 3000 và 127.0.0.1).

### Cấu hình PoC khuyến nghị

Giai đoạn đo chất lượng đối chứng, chưa áp dụng ba nâng cấp mới và chưa thay đổi query theo catalog:

```dotenv
ADMIN_RESOLVER_MODE=observe
ADMIN_BOUNDARY_MODE=off
VN_NORMALIZATION_MODE=off
CONTEXT_SEARCH_MODE=off
RURAL_SEARCH_MODE=off
ADDRESS_DEDUP_MODE=exact
GEOCODE_CACHE_MODE=off
```

Giai đoạn tối ưu sau khi nghiệm thu, đổi version minh họa thành snapshot **thực tế** đã kiểm chứng:

```dotenv
ADMIN_RESOLVER_MODE=apply
ADMIN_BOUNDARY_MODE=off
VN_NORMALIZATION_MODE=apply
CONTEXT_SEARCH_MODE=apply
RURAL_SEARCH_MODE=apply
ADDRESS_DEDUP_MODE=exact
GEOCODE_CACHE_MODE=read_write
GEOCODE_SOURCE_VERSION=your-osm-snapshot-id
GEOCODE_CACHE_TTL_SECONDS=86400
GEOCODE_CACHE_NEGATIVE_TTL_SECONDS=900
GEOCODE_CACHE_MAX_MEMORY=256mb
```

Cache nằm trong Redis, tách riêng khỏi DB nguồn, dùng chung được giữa nhiều instance demo. Redis lưu snapshot vào volume `redis-cache` khi dừng bình thường và mỗi 300 giây nếu có thay đổi; nếu bị kill đột ngột có thể mất phần ghi gần nhất. Redis lỗi không làm hỏng geocoding: request bỏ qua cache, `cache.status` trong health là `unavailable` và tự kết nối lại. Redis treo làm mỗi lượt đọc chờ tối đa 500 ms, sau đó cache tạm bỏ qua 5 giây. Cache có hai tầng: response địa chỉ đầy đủ (tránh parser và geocoder) và search query (tái sử dụng truy vấn giống nhau giữa các biến thể, kể cả cũ/mới). Không merge số nhà, hẻm, tên đường hay địa bàn khác nhau bằng fuzzy matching. Không cache lỗi kết nối hoặc toàn bộ response chưa hoàn chỉnh. Namespace phụ thuộc provider/snapshot/parser, modes (bao gồm ba mode nâng cấp), phiên bản thuật toán và metadata nguồn; namespace bao gồm phiên bản Rules Parser; thay version khi snapshot OSM thay đổi. Nếu dùng replication liên tục mà chưa có quy trình đổi version theo snapshot thì giữ cache off. Cache off không kết nối Redis; read_only chỉ đọc; cache miss ở geocoder off trả HTTP 503, API chuyển địa chỉ vẫn hoạt động.

Cache có địa chỉ dân sự và kết quả địa lý: chỉ dùng nội bộ, phân quyền volume, TTL phù hợp, backup được kiểm soát và không đưa cache vào Git. Redis của Compose không đặt mật khẩu và chỉ mở trong mạng Compose, không publish port 6379. Khi cần xóa cache, chạy `docker compose exec redis redis-cli FLUSHDB`; không xóa volume `geocode-cache` (lựa chọn xác nhận) hay volume Nominatim. Redis tự xóa bản ghi hết TTL.

Nâng cấp từ bản dùng cache SQLite: cache cũ không được chuyển sang, Redis bắt đầu trống. `GEOCODE_CACHE_DB` và `GEOCODE_CACHE_MAX_ENTRIES` không còn tác dụng, có thể bỏ khỏi `.env`. File `/app/cache/geocode.sqlite` (kèm `-wal`, `-shm`) trong volume `geocode-cache` không còn được dùng nhưng vẫn chứa địa chỉ; xóa riêng các file này sau khi nâng cấp, giữ `address-confirmations.sqlite`.

### Nguồn chuyển đổi hành chính Việt Nam

Catalog tham khảo được pin tại [HuyChuong/vietnam-administrative-units, revision 17bc7dd](https://github.com/HuyChuong/vietnam-administrative-units/tree/17bc7dd44aa71b1aff671664c6ccb2bd21ed5e32), attribution Địa Chỉ Việt ([dữ liệu mở](https://diachiviet.com/du-lieu-mo/), CC BY 4.0). Hai CSV có 3.321 xã/phường/đặc khu hiện tại, 34 tỉnh/thành và 10.618 quan hệ cũ–mới. Đếm quan hệ không phải đếm số đơn vị cũ riêng biệt; có dòng thiếu mã cũ, chia tách và quan hệ trung gian. Đây là nguồn cộng đồng, cần đối chiếu với Nghị quyết 202/2025/QH15, các nghị quyết sắp xếp cấp xã và Quyết định 19/2025/QĐ-TTg trước khi dùng như dữ liệu pháp lý. Không tuyên bố bao phủ lịch sử mọi năm.

`admin-init` tự tải và kiểm tra checksum, số dòng, quan hệ và integrity SQLite trước khi thay file. Lần sau reuse snapshot. Để chạy offline, đặt hai CSV đúng revision trong `./data/admin-source` và `ADMIN_SOURCE_DIR=/app/data/admin-source`. Import thủ công:

```sh
docker compose run --rm --build --no-deps admin-init --force
docker compose restart demo
# Hoặc dùng Node 24 trên host
npm run sync:admin -- --source data/admin-source
```

Endpoint riêng không phụ thuộc Nominatim:
```sh
curl -fsS http://127.0.0.1:3000/api/address/convert \
  -H 'Content-Type: application/json' \
  -d '{"address":"53/5A đường Nhiêu Tứ, Phường 5, Quận Phú Nhuận, TP. Hồ Chí Minh","direction":"old_to_new","sourceDate":"2025-06-30","targetDate":"2026-09-20"}'

curl -fsS http://127.0.0.1:3000/api/address/convert \
  -H 'Content-Type: application/json' \
  -d '{"address":"Phường 15, Quận Phú Nhuận, Hồ Chí Minh","direction":"old_to_new"}'
```

Hỗ trợ direction auto / old_to_new / new_to_old; ngày là nhãn hai snapshot (2025-06-30 và 2026-09-20), không phải API lịch sử theo ngày tùy ý. Chuỗi hành chính cần đầy đủ cấp và tách bằng dấu phẩy. exact trả convertedAddress; ambiguous trả danh sách candidates (mã, tên, phạm vi, nghị quyết) cùng convertedAddress null; unresolved khi không đủ dữ liệu. Chuyển ngược từ phường mới về phường cũ rất thường là một-nhiều. Không tự xác định điểm nhà hoặc chọn ngẫu nhiên khi chia tách. GIS tùy chọn cần bộ polygon được kiểm định theo mã và snapshot, cùng điểm xác minh độc lập; không sử dụng centroid WOF hay tọa độ geocoding chưa duyệt để chọn. Repo chưa kèm bộ polygon pháp lý. `routingEligible: false` vẫn giữ nguyên trong API geocode ở tất cả chế độ.

### Kiểm thử ba nâng cấp geocoding Việt Nam (P1–P3)

Giữ file `.env` hiện tại (đặc biệt mật khẩu và volume Nominatim). Để đo chất lượng thật, dùng cấu hình sau rồi khởi động lại theo mode ở mục 7 (macOS/Linux/WSL có thể dùng `bash scripts/start-stack.sh`):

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

- **P1:** chuẩn hóa `P.05` → `phường 5`, `Q.08` → `quận 8`, giữ nguyên số nhà/hẻm và bỏ dấu gạch đứng riêng. Catalog xác nhận tên cấp tỉnh, huyện và xã/phường nếu đủ chuỗi. Sai loại xã/phường/thị trấn nhưng trùng tên và cha hành chính là `ambiguous` với reason `historical_ward_type_mismatch`, không có convertedAddress. Không tự bịa mapping cho phường đã biến mất trước snapshot 2025-06-30; cần nguồn lịch sử bổ sung cho các trường hợp này.
- **P2:** `possible_admin_address` và `possible_admin_street` thử cả các đích chia tách khi có không quá 4 đích; `legacy_district_address/street` chỉ thử quận/huyện cũ đã được catalog nhận diện khi thiếu mapping phường. Mọi truy vấn mở rộng do quan hệ chưa chắc chắn đều gắn `reviewOnly: true`. Với catalog exact, dùng tên đường/alias do OSM trả (chỉ alias từ đối tượng đường và đủ chuỗi hành chính), hoặc `ward_biased_address/street` dùng viewbox mềm từ đối tượng boundary có tên phường và tỉnh khớp. Viewbox **không** phải kiểm tra polygon và không chứng minh vị trí nhà. GeoNames/WOF vẫn chỉ cung cấp quan sát, không chọn tọa độ.
- **P3:** `addressParser.localities` giữ tên và loại thôn/ấp/khóm/tổ/khu phố; thử `rural_locality`, `rural_locality_name`, `rural_street` và giả thuyết `rural_unlabeled_locality` có ngữ cảnh hành chính. Không suy diễn số tổ/khóm thành số nhà. Một điểm thôn phù hợp chỉ có thể là candidate cấp village nếu input thực sự chỉ yêu cầu thôn đó và đủ chuỗi hành chính; địa chỉ nhà, đường hoặc tổ nhỏ hơn vẫn cần review nếu chỉ tìm được điểm thôn.

Các mode độc lập: tắt P1 không tắt catalog gốc, tắt P2 không tắt các biến thể địa chỉ/hẻm/đường vốn có, tắt P3 không tắt parsing thôn/ấp cơ bản cũ. `ADMIN_RESOLVER_MODE=observe` không áp dụng mapping/giả thuyết catalog vào query; những cải thiện cú pháp và nông thôn độc lập vẫn có thể chạy nếu mode tương ứng bật. Ba mode mới xuất hiện trong `/api/health` và `queryFeatures` của geocode response. Giới hạn giữ nguyên tối đa 12 biến thể / 22 giây mỗi địa chỉ (8 giây mỗi search); ứng viên và các biến thể có thể bị bỏ qua do giới hạn hoặc sớm tìm đủ bằng chứng. `reviewOnly` và `routingEligible: false` bắt buộc giữ khi phía gọi xử lý kết quả.

```bash
curl -fsS http://127.0.0.1:3000/api/health
ADDRESS_DEDUP_MODE=exact npm run batch -- data/private/addresses-input.csv data/private/results-p123.csv
npm test
```

Chạy lại cùng bộ input, tắt cache khi so sánh chất lượng cold giữa các cấu hình. So sánh candidate, needs_review, unresolved, precision, attempts/resultCount, chi phí và thời gian. Mapping exact chỉ xác nhận quan hệ hành chính trong catalog tham khảo, không phản ánh độ chính xác số nhà. Không gửi địa chỉ dân sự / kết quả thực lên Git: để trong `data/private/` (đã ignore); dùng fixture giả lập cho unit test.

### Tối ưu sau kiểm thử 36 địa chỉ

Ứng viên được xếp theo bằng chứng khớp số nhà, địa danh, đường và địa bàn. Khi đã có đường khớp địa bàn, chế độ adaptive bỏ các truy vấn cấp rộng còn lại và vẫn thực hiện các truy vấn số nhà. Có thể tắt bằng `ADAPTIVE_SEARCH_MODE=off`. Kết quả API có `searchMetrics` ghi số lần thử và các biến thể đã bỏ. Việc dừng sớm có thể giảm số ứng viên fallback, nên hãy so sánh cả chất lượng lẫn số lượt gọi trên bộ chuẩn.

Tùy chọn đối chiếu điểm số nhà nội bộ dùng file JSONL UTF-8, mỗi dòng là một đối tượng. Ví dụ minh họa cấu trúc

```json
{"address":"12/5 Đường Mẫu, Phường 1, HCM","lat":10.7,"lon":106.7,"source":"survey-internal","verified":true,"verifiedAt":"2026-12-01"}
```

Đặt file ở `./data/address-points.jsonl` và bật `LOCAL_ADDRESS_POINTS_MODE=observe`, `LOCAL_ADDRESS_POINTS_FILE=/app/data/address-points.jsonl` trong .env, sau đó khởi động lại theo mode ở mục 7 (macOS/Linux/WSL có thể dùng `bash scripts/start-stack.sh`). File được đọc khi khởi động demo. Giới hạn 100 MiB, phù hợp tập nhỏ. Bảo vệ file như dữ liệu cá nhân. Chỉ nhập tọa độ đã xác minh và có quyền sử dụng. Trường verified do đơn vị vận hành xác nhận. Tra cứu giữ nguyên dấu, số nhà, dấu gạch chéo và các thành phần địa bàn, chỉ chuẩn hóa chữ hoa và khoảng trắng. Các tọa độ xung đột được trả về với trạng thái ambiguous. `localAddressPoints` là bằng chứng độc lập để duyệt, luôn reviewOnly và routingEligible=false. Để sử dụng cho định tuyến cần quy trình xác minh riêng.

Đo lại cùng bộ địa chỉ với cache off và so sánh adaptive off/apply. Kiểm tra số truy vấn, latency, độ chính xác theo nhãn chuẩn và tỷ lệ tìm được số nhà. Không dùng số lượng candidate làm thước đo độ chính xác.

### Kiểm tra hiệu quả cache/dedup

```sh
curl -fsS http://127.0.0.1:3000/api/health
ADDRESS_DEDUP_MODE=exact npm run batch -- examples/addresses.csv results.csv
```

Health có administrative.snapshot/status, cache.mode/status/hits/misses/writes/errors, dedup.enabled/active/joined và metrics.requests/executions/responseHits/searchCalls/reverseCalls/parserCalls (counter trong vòng đời process). Ghi counter trước và sau cùng tập dữ liệu; chạy cold, warm và cache off làm đối chứng. Ví dụ giả định 100.000 dòng, 80% trùng chính xác, batch dedup giảm còn 20.000 lượt gọi API (80%); số search Nominatim giảm thực tế phụ thuộc số biến thể và cache hit. So sánh tỷ lệ đúng và sai số từ benchmark với ground truth đã kiểm chứng; không coi hit rate hay mapping exact là bằng chứng tọa độ nhà đúng.


### Xếp hạng ứng viên theo Confidence Score

Mặc định `CONFIDENCE_SCORING_MODE=apply`, ngưỡng 80 và chênh lệch tối thiểu 10 điểm. Đặt `off` để trở về cơ chế đề xuất duy nhất trước đây. Điểm là **điểm bằng chứng, không phải xác suất đúng tọa độ**.

| Bằng chứng | Trọng số tối đa |
|---|---:|
| Số nhà đầy đủ | 30 |
| Tên đường | 25 |
| Địa bàn cấp xã/phường (hoặc quận/huyện khi không yêu cầu xã/phường) | 20 |
| Tỉnh/thành phố | 10 |
| Hẻm được ghi rõ hoặc thôn/ấp/khóm/tổ | 10 |
| Điểm nội bộ độc lập đã xác minh | 5 |

Chỉ tính các thành phần được yêu cầu; chuẩn hóa tổng điểm theo tổng trọng số áp dụng (không có thành phần phân tích được thì điểm là 0). Nguồn độc lập luôn dành 5 điểm: chỉ nhận điểm khi `localAddressPoints.status=exact` và ứng viên nằm trong 50 m của điểm nội bộ; không tính điểm từ fixture, bản ghi nội bộ mâu thuẫn, GeoNames/WOF centroid, hoặc reverse của chính OSM. Hẻm suy luận từ dấu / không được coi là hẻm ghi rõ. Nếu có cả hẻm rõ ràng và thôn/ấp, mỗi nhóm nhận 5 điểm. Một phần địa danh nông thôn khớp chỉ nhận điểm một phần; không tự nâng cấp từ thôn/ấp thành số nhà.

- `candidates[].confidenceScore`: điểm 0–100; `confidenceBreakdown`: điểm từng thành phần.
- `selection`: `top`, `runnerUp`, `margin`, `eligibleCount`, `comparisonScope`, `reason` và các ngưỡng.
- Chỉ đề xuất nhóm ứng viên đã khớp chuỗi hành chính và chi tiết số nhà/đường hoặc địa danh thôn; không đề xuất đối tượng reviewOnly, khu vực, đường đơn thuần hay truy vấn chưa hoàn tất.
- `candidates` trong response xếp theo `confidenceScore` từ cao xuống thấp; điểm bằng nhau thì theo cấp bằng chứng. Khi `CONFIDENCE_SCORING_MODE=off`, danh sách xếp theo cấp bằng chứng.
- Việc chọn `suggested` và `selection.top` vẫn theo cấp bằng chứng trước, điểm sau, nên `selection.top` có thể khác `candidates[0]`. Một thôn/ấp có đúng tên và địa bàn nhưng thiếu tổ/nhóm có thể xếp trước vùng rộng, vẫn phải duyệt. Khi nhiều ứng viên đủ điều kiện, so sánh trong nhóm chính xác nhất (số nhà trước thôn), bỏ trùng ứng viên tại cùng điểm. Không chọn nếu điểm thấp hơn ngưỡng hoặc chênh lệch nhỏ hơn ngưỡng.
- Ngưỡng 10 được chọn thận trọng; trong thử nghiệm đã có nguồn điểm nội bộ đáng tin cậy, có thể thử ngưỡng 5 và đo trên dữ liệu gán nhãn. Không giảm ngưỡng để ép tỷ lệ resolved.
- Tất cả kết quả, kể cả `status=candidate`, vẫn có `routingEligible=false`. Không tạo thêm truy vấn Nominatim chỉ để chấm điểm. Cache response tự tách namespace theo chế độ/threshold mới.

```dotenv
CONFIDENCE_SCORING_MODE=apply
CONFIDENCE_MIN_SCORE=80
CONFIDENCE_MIN_MARGIN=10
```

### Lưu lựa chọn địa chỉ của người vận hành (tùy chọn)

Bật khi cần tái sử dụng lựa chọn đã được người vận hành kiểm tra. Tính năng này lưu **lựa chọn** chứ không xác minh chính xác số nhà hoặc tự động cho phép định tuyến. Nó không biến centroid phố/thôn/xã thành tọa độ nhà.

1. Sinh token ngẫu nhiên trên máy tin cậy, ví dụ `openssl rand -hex 32`; cập nhật `.env` (không ghi đè các cấu hình đang dùng):

   ```dotenv
   ADDRESS_CONFIRMATION_MODE=apply
   ADDRESS_CONFIRMATION_TOKEN=<token ngẫu nhiên của bạn>
   ```

2. Tạo lại demo: `docker compose up -d --build --no-deps demo`. Không cần import lại OSM, GeoNames, WOF hay catalog hành chính.
3. Kiểm tra `/api/health`: `addressConfirmation.status=ready`. Nếu token thiếu/ngắn hoặc không mở được SQLite, tính năng xác nhận không sẵn sàng; geocoding vẫn hoạt động. Fixture không cấp phiếu và không lưu điểm giả lập.
4. Trong demo nhập token, chọn nút **Xác nhận** bên cạnh ứng viên đã kiểm tra. Có thể dùng **Tra lựa chọn đã lưu** để tra lại mà không gọi Nominatim.

API:
- `POST /api/geocode/raw` trả `candidates[].confirmationReceipt` cho ứng viên có tọa độ hợp lệ, không mâu thuẫn hành chính. Phiếu ký số có hạn 20 phút, gắn với địa chỉ đầu vào và đúng ứng viên đã trả về. Không chấp nhận lat/lon do client tự gửi. Nếu có Bearer token hợp lệ, response cũng trả `confirmedAddress` khi đã có lựa chọn.
- `POST /api/geocode/confirm`: header `Authorization: Bearer <token>`, body `{"address":"...","receipt":"..."}`. Trả `status=saved` và `confirmedAddress`. Lưu lại cùng địa chỉ sẽ thay lựa chọn trước đó.
- `POST /api/geocode/confirmed`: cùng header, body `{"address":"..."}`. Trả `status=found` hoặc `no_match`. **Không gọi provider/parser**; có thể tra ngay cả khi `GEOCODER_MODE=off`. Đây là đường tra cứu tiết kiệm chi phí cho địa chỉ lặp lại. Nếu no_match, phía gọi tiếp tục API geocode bình thường.
- Mã trạng thái 401 khi token không hợp lệ, 409 khi dịch vụ xác nhận chưa sẵn sàng, 400 khi phiếu không hợp lệ/hết hạn.

Ví dụ với curl và jq (kiểm tra ứng viên trước khi chọn index; không tự động xác nhận kết quả đầu):

```bash
ADDRESS='12 Đường Mẫu, Phường Mẫu, Tỉnh Mẫu'
# Nhập token đã cấu hình, không đưa token vào lịch sử lệnh.
read -rs TOKEN
echo
curl -fsS http://localhost:3000/api/geocode/raw \
  -H 'Content-Type: application/json' \
  -d "$(jq -n --arg address "$ADDRESS" '{address:$address}')" > geocode.json
jq '.candidates | to_entries | map({index:.key,label:.value.label,precision:.value.precision,score:.value.confidenceScore,lat:.value.lat,lon:.value.lon})' geocode.json
# Sau khi kiểm tra, nhập chỉ số ứng viên thực sự muốn lưu.
read -r INDEX
RECEIPT=$(jq -er --argjson i "$INDEX" '.candidates[$i].confirmationReceipt' geocode.json)
curl -fsS http://localhost:3000/api/geocode/confirm \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "$(jq -n --arg address "$ADDRESS" --arg receipt "$RECEIPT" '{address:$address,receipt:$receipt}')"
curl -fsS http://localhost:3000/api/geocode/confirmed \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "$(jq -n --arg address "$ADDRESS" '{address:$address}')"
unset TOKEN RECEIPT
```

SQLite lưu hash của toàn bộ địa chỉ (giữ dấu, chữ hoa/thường, số nhà, hẻm và địa giới; chỉ chuẩn hóa Unicode và khoảng trắng như inputKey), ứng viên, thời điểm lựa chọn và mức precision gốc. Không áp dụng fuzzy match, alias trước/sau sáp nhập hoặc lựa chọn của địa chỉ gần giống. Không đưa lựa chọn xác nhận vào bộ điểm độc lập; không dùng lại phiếu trong cache/dedup. Dữ liệu lưu trên volume `geocode-cache` tồn tại sau restart; bảo vệ và backup file như dữ liệu cá nhân. Dùng API trong mạng nội bộ có kiểm soát hoặc HTTPS, không công khai token. Nếu cần nhiều đơn vị vận hành, phân quyền theo người dùng hoặc lịch sử duyệt, cần một DB và cơ chế xác thực tập trung riêng.

Chạy kiểm thử:

```bash
npm test
# Hoặc chỉ chạy một phần:
node --test test/geocoding/confidence-scoring.test.mjs test/confirmations/address-confirmations.test.mjs
```

