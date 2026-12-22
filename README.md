# DRS Geocoding Demo — Hybrid Address Parser

Geocoding địa chỉ Việt Nam self-host: Nominatim/OSM + GeoNames + Who’s On First (WOF) + Vietnamese Provinces Database GIS v5.2.0, kết hợp Libpostal và quy tắc địa chỉ Việt Nam. UI hiển thị địa chỉ đã phân tích, các truy vấn, ứng viên tọa độ, mức khớp và JSON đầy đủ để kiểm thử DRS.

**Nhánh hướng dẫn: `main`.** Nhánh này đã có Rules/Hybrid, các job khởi tạo dữ liệu, cache, chuyển đổi địa chỉ và lưu lựa chọn của người vận hành. `.env.example` mặc định dùng parser `rules`; muốn dùng Libpostal phải bật **cả `ADDRESS_PARSER_MODE=hybrid` và service `address-parser`**. Các cấu hình PoC bên dưới là lựa chọn có chủ đích, không phải toàn bộ giá trị mặc định.

Hướng dẫn áp dụng cho **macOS, Windows và Linux**. Các khối `sh`/`bash` dùng Terminal macOS, Linux hoặc WSL; các khối `powershell` dùng PowerShell trên Windows. Các lệnh Git, Docker một dòng và npm không có phép gán biến đứng trước có thể dùng trên cả ba nền tảng. CMD không được dùng trong hướng dẫn này.

## Mục lục

- [Chọn chế độ](#1-chọn-chế-độ-triển-khai)
- [Chuẩn bị macOS, Windows, Linux](#2-chuẩn-bị-môi-trường)
- [Cài mới trên main](#3-cài-mới-hybrid-khuyến-nghị)
- [Nâng cấp và giữ dữ liệu](#4-nâng-cấp-từ-bản-đang-chạy)
- [Rules, Hybrid và Fixture](#5-các-chế-độtùy-chọn-khác)
- [Vận hành và cập nhật dữ liệu](#6-vận-hành-và-cập-nhật-dữ-liệu)
- [Thao tác đa nền tảng: API, batch, benchmark, backup](#7-thao-tác-đa-nền-tảng)
- [Đối chiếu polygon Việt Nam](#đối-chiếu-polygon-việt-nam)
- [Cấu hình đầy đủ](#cấu-hình-toàn-bộ-dịch-vụ-cache-và-chuyển-đổi-địa-chỉ)

## 1. Chọn chế độ triển khai

| Chế độ | Thành phần | Khi sử dụng |
|---|---|---|
| Fixture | Node.js 24, dữ liệu geocoder giả lập | Thử UI/API nhanh, không Docker |
| Rules | Docker: demo + Nominatim + 4 job init SQLite; GeoNames/WOF/GIS có thể tắt | Chạy dữ liệu OSM thật, không Libpostal |
| Hybrid (hướng dẫn chính) | Docker: demo + Nominatim + address-parser (Libpostal) + 4 job init SQLite | Kiểm thử đầy đủ địa chỉ Việt Nam |

`routingEligible: false` ở mọi chế độ: các tọa độ là ứng viên cần xác minh, không phải điểm dừng thu hồi nợ đã được phê duyệt.

## 2. Chuẩn bị môi trường

| Thành phần | Yêu cầu |
|---|---|
| OS | macOS với Docker Desktop; Windows với Docker Desktop/Linux containers (WSL 2); Linux với Docker Engine + Compose plugin |
| Docker | Docker Engine/Desktop, Docker Compose V2 >= 2.20.0 (optional dependency); đủ RAM và dung lượng cho import OSM và build model |
| Phần cứng PoC | 4 vCPU, 16 GB RAM, SSD 100 GB là cấu hình khởi điểm của Nominatim; Hybrid và WOF boundary cần thêm tài nguyên, phải đo dung lượng thực tế trước khi triển khai |
| Công cụ host | Git, Docker/Compose; curl hoặc trình duyệt để kiểm thử. Node.js/npm chỉ tùy chọn khi phát triển trên host |
| Demo | Node.js 24 trong container; HTTP cổng 3000 |
| Address Parser | Python 3.12 + Libpostal/C bridge trong container; HTTP nội bộ cổng 8081 |
| Nominatim | `mediagis/nominatim:5.3`, PostgreSQL 16/PostGIS nội bộ |
| GeoNames / WOF / catalog / GIS | Các job init Docker dùng Node.js 24, npm dependency `adm-zip`, Git và SQLite; không cần database server riêng |

Máy host **không cần cài Node.js, npm, Python, PostgreSQL, PostGIS hoặc Libpostal để triển khai Docker**. Các runtime/dependency nằm trong image tương ứng. Node.js >=24 và npm trên host chỉ cần cho fixture, chạy test, batch/benchmark hoặc sync thủ công ngoài Docker.

Outbound HTTPS cần truy cập Docker Hub/registry, Geofabrik, GeoNames, npm registry, GitHub (repo và release model Libpostal, gồm các host tải asset chuyển hướng) và Debian package mirror. Nominatim dùng dữ liệu từ Geofabrik; các nguồn còn lại được tải khi chạy script hoặc build image. Không cần mở inbound port cho các nguồn dữ liệu.

Kiểm tra công cụ trước khi cài (macOS / Linux / WSL; PowerShell có khối riêng bên dưới):

```sh
git --version
docker version
docker compose version
df -h .
```

Trên Docker Desktop, kiểm tra giới hạn RAM/CPU/disk của VM Docker, không chỉ thông số MacBook. Với host giới hạn RAM (ví dụ 16 GB), nên chờ import Nominatim hoàn tất rồi build Libpostal thay vì chạy hai tác vụ nặng cùng lúc. Đồng bộ SQLite là tác vụ độc lập, có thể chuẩn bị song song nếu đủ tài nguyên.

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

## 3. Cài mới Hybrid (khuyến nghị)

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
ADDRESS_PARSER_MODE=hybrid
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
| `ADDRESS_PARSER_MODE=hybrid` | Chạy Rules trước, gọi Libpostal theo LIBPOSTAL_POLICY |
| `--profile hybrid` | Kích hoạt service `address-parser` của Compose |
| `GEONAMES_MODE=observe` | Đối chiếu GeoNames, không lọc cứng ứng viên |
| `WOF_MODE=observe` | Đối chiếu địa danh WOF, không lọc cứng |
| `WOF_INCLUDE_BOUNDARIES=true` | Tự tạo/nâng cấp index WOF có ranh giới; false chỉ yêu cầu index tên |
| `VN_POLYGON_MODE=observe` | Đối chiếu tọa độ với polygon Việt Nam. Dùng Admin Resolver ở chế độ observe hoặc apply để so sánh mã xã |
| `DATA_INIT_USER=0:0` | UID:GID chạy job import; mặc định root trong container để ghi bind mount mới |
| `REVERSE_VALIDATION_MODE=off` | Mặc định tắt /reverse, bật `observe` khi cần đánh giá |
| `UPDATE_MODE=none` | Import snapshot OSM, chưa cập nhật replication tự động |
| `DEMO_PORT=3000` | Cổng loopback trên host; container luôn dùng 3000 |

`LIBPOSTAL_URL`, `NOMINATIM_URL`, các đường dẫn SQLite và `GEOCODER_MODE=nominatim` đã được Compose cấu hình. Không cần thêm chúng vào `.env` khi chạy Docker. Không commit `.env`; script khởi tạo/import Nominatim có thể hiển thị thông tin nhạy cảm trong log, hãy che secret trước khi chia sẻ.

```sh
docker compose --profile hybrid config --quiet
```

### Bước 3 — Khởi động toàn bộ stack bằng Docker

macOS / Linux / WSL:

```sh
bash scripts/start-stack.sh
```

Windows PowerShell, sau khi đã chọn `GEOCODER_MODE=nominatim` và `ADDRESS_PARSER_MODE=hybrid` như bước 2:

```powershell
docker compose --profile hybrid config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Compose config không hợp lệ' }
docker compose --profile hybrid up -d --build demo nominatim address-parser
if ($LASTEXITCODE -ne 0) { throw 'Khởi động thất bại; kiểm tra log Docker' }
```

Repo hiện có script khởi động Bash, chưa có `start-stack.ps1`. PowerShell dùng Compose trực tiếp; khi đổi mode hãy chọn lệnh theo bảng ở mục 7. Lệnh `config --quiet` kiểm tra cấu hình, không xác nhận mật khẩu đã được điền hay DB đã sẵn sàng. Đặt mật khẩu trước khi khởi động. Không dùng `docker compose up` toàn stack nếu muốn tắt Nominatim.

Không cần `npm ci`, `npm run sync:geonames`, `npm run sync:wof` hoặc `npm run sync:admin` trên host. Docker tự chuẩn bị:

| Service | Resource | Nơi lưu |
|---|---|---|
| `nominatim` | Image PostgreSQL/PostGIS/Nominatim, Vietnam PBF và chỉ mục OSM | Volume `nominatim-data` (DB) |
| `address-parser` | Libpostal source, model, Python/C bridge | Image parser |
| `geonames-init` | VN.zip và chỉ mục GeoNames | `./data/geonames.sqlite` |
| `wof-init` | WOF Việt Nam (kèm boundary mặc định) | `./data/whosonfirst.sqlite` |
| `vn-polygon-init` | Vietnamese Provinces Database GIS v5.2.0 | `./data/vn-boundaries.sqlite` |
| `admin-init` | Danh mục mã hành chính và quan hệ cũ–mới | `./data/admin.sqlite` (observe/apply) |
| `demo` | Node.js, API/UI | Image demo; mount `./data` chỉ đọc; volume `geocode-cache` ghi được |

Bốn job init dùng cùng cấu hình `Dockerfile.data` (Node 24, Git, `npm ci` từ lockfile), chạy một lần và có thể thực thi song song. Mỗi job kiểm tra metadata/schema và các bảng cần thiết của SQLite hiện có; chỉ tải khi thiếu/không đọc được hoặc WOF thiếu geometry khi bật boundary. Đây là kiểm tra readiness nhanh, không phải kiểm định toàn bộ tính toàn vẹn/độ phủ dữ liệu. Dữ liệu cũ được giữ nguyên nếu import hoặc kiểm tra bản mới thất bại. Job exit 0 khi import thành công, reuse hoặc nguồn bị tắt; exit khác 0 sẽ chặn khởi động mới demo. Riêng `vn-polygon-init --init` ghi cảnh báo và cho phép demo chạy nếu không tải hoặc nhập được GIS. Kiểm tra `vnPolygon.status` trong health. Không chạy hai lần import cùng một nguồn đồng thời.

Demo chờ cả bốn job init hoàn tất thành công, và chờ parser healthy khi profile Hybrid được bật (parser là dependency tùy chọn, API vẫn có fallback rules). Nominatim được khởi động độc lập; demo có thể mở UI trong lúc Nominatim còn import và health sẽ báo chưa sẵn sàng. Điều này tránh bắt buộc chờ một import OSM kéo dài. Sau khi job thay thế file, nếu demo đã chạy từ trước và không được recreate, cần `docker compose restart demo` để mở index mới.

### Bước 4 — Tùy chọn chia nhỏ cài đặt trên host ít RAM

Chỉ dùng luồng sau **thay cho** lệnh one-command ở bước 3 nếu cần tránh build Libpostal đồng thời với import OSM:

```sh
docker compose up -d nominatim
docker compose logs -f nominatim
```

Có thể khởi động bốn job SQLite trong terminal khác nếu đủ tài nguyên:

```sh
docker compose up -d --build geonames-init wof-init admin-init vn-polygon-init
docker compose logs -f geonames-init wof-init admin-init vn-polygon-init
```

Nominatim thật sự sẵn sàng khi HTTP status nội bộ trả JSON `status: 0`:

```sh
docker compose exec nominatim curl -sS 'http://localhost:8080/status?format=json'
```

Sau khi Nominatim hoàn tất, build/start parser và các dependency còn lại:

```sh
docker compose --profile hybrid up -d --build address-parser
docker compose --profile hybrid up -d --build demo
```

Lần đầu import OSM và build Libpostal có thể mất nhiều thời gian. Các rank index không phải tổng phần trăm tiến độ. Ctrl+C khi theo dõi log không dừng container. Không xóa volume khi health Nominatim còn starting.

### Bước 5 — Kiểm tra các resource đã nạp

```sh
docker compose --profile hybrid ps -a
docker compose logs --tail=100 geonames-init wof-init admin-init vn-polygon-init
docker compose logs --tail=100 nominatim
docker compose --profile hybrid logs --tail=100 address-parser
docker compose exec demo ls -lh /app/data/geonames.sqlite /app/data/whosonfirst.sqlite
```

**`geonames-init` và `wof-init` có trạng thái Exited (0) là bình thường** (one-shot job, không phải daemon). Log `existing index ready; reusing` cho biết file đã có và không tải lại. Log `published` cho biết SQLite mới đã được xác nhận và publish. Nếu mode off thì job sẽ skip. Nếu job lỗi, xem log và chạy lại bằng `docker compose up -d geonames-init wof-init`, rồi khởi động demo khi job đã thành công (`docker compose --profile hybrid up -d demo`).

Kiểm tra trực tiếp parser:

```sh
docker compose --profile hybrid exec address-parser python -c "import urllib.request; print(urllib.request.urlopen('http://localhost:8081/health', timeout=3).read().decode())"
docker compose --profile hybrid exec address-parser python -c "from postal_adapter import parse_address; print(parse_address('53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh'))"
```

Health sidecar trả `{"ready": true}`. Nếu build lỗi model/transliteration hoặc ARM64, xem [khắc phục lỗi Libpostal](#khắc-phục-lỗi-build-libpostal-trên-arm64). Không công bố port 8081 hoặc pip install postal trên host.

### Bước 6 — Truy cập demo

Mở [http://127.0.0.1:3000](http://127.0.0.1:3000). Nếu đổi `DEMO_PORT`, dùng cổng tương ứng trong API và UI. Trên VM từ xa, dùng SSH tunnel từ máy người dùng:

```sh
ssh -L 3000:127.0.0.1:3000 user@vm
```

Compose chỉ publish demo ở loopback. Nominatim, PostgreSQL/PostGIS và Libpostal không công bố port ra host. Dùng reverse proxy nội bộ có kiểm soát truy cập nếu tích hợp UAT; không công bố API trực tiếp ra Internet.

**Quyền dữ liệu trên Linux:** mặc định job chạy root trong container để ghi bind mount mới. SQLite xuất ra mode 0644, demo đọc read-only. Nếu muốn đồng bộ cả bằng user host, trước lần cài mới tạo `mkdir -p data`, chạy `id -u` và `id -g`, rồi đặt `DATA_INIT_USER=UID:GID` (ví dụ số thực tế `1000:1000`) trong .env. Với thư mục cũ, đảm bảo UID:GID được chọn có quyền ghi thư mục và demo có quyền đọc file; không chmod 777 hoặc thay quyền volume Nominatim. Trên Docker Desktop kiểm tra file sharing của thư mục dự án.

### Bước 7 — Kiểm tra end-to-end

macOS / Linux / WSL (Windows PowerShell dùng ví dụ API ở mục 7):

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
| `docker compose --profile hybrid ps -a` | nominatim/address-parser chạy/healthy, demo chạy, 4 job init Exited (0) |
| `GET /api/health` | HTTP 200, `ready: true`, `mode: nominatim`, `addressParserMode: hybrid` |
| Parser health nội bộ | `ready: true`; API demo health không tự kiểm tra sidecar |
| `POST /api/geocode` → `addressParser` | `mode: hybrid`, `modelStatus: skipped` với mẫu 53/5a khi dùng `conditional`, xem thêm `modelSkipReason` |
| GeoNames | `geonames.status` là found/ambiguous/no_match, không phải unavailable; có snapshot khi đọc được index |
| WOF | `whosonfirst.status: ready` trong health; `boundaries.status: ready` nếu đã import boundary |
| GIS Việt Nam | `vnPolygon.status` là `ready` trong health, snapshot có 34 tỉnh/thành và 3.321 xã/phường/đặc khu |
| Reverse | `reverseValidationMode: off` theo cấu hình mặc định; `reverseValidation.status: disabled` trong geocode |
| API/UI | Có `attempts`, `candidates`, `candidates[].validation` (khi có ứng viên), JSON copy; `routingEligible: false` |

`ready: true` chỉ xác nhận Nominatim sẵn sàng; không chứng minh mọi nguồn bổ trợ hoặc Libpostal đang hoạt động. Trường `addressParser.modelStatus: unavailable` nghĩa là đã fallback rules; xem lại sidecar nếu cần Hybrid. Kết quả `needs_review` hoặc `unresolved` không nhất thiết là lỗi cài đặt; phụ thuộc dữ liệu OSM và địa chỉ.

## 4. Nâng cấp từ bản đang chạy

Dùng đúng thư mục/Compose project hiện tại để tái sử dụng volume `nominatim-data`. Kiểm tra `git status` và lưu thay đổi local trước khi chuyển nhánh; không vượt qua các cảnh báo ghi đè.

```sh
git status --short
git fetch origin
git switch main
git pull --ff-only
```

Nếu chưa có local branch, thay lệnh `git switch` bằng `git switch --track origin/main` sau khi fetch. Nếu checkout trước đây dùng `--single-branch` cho nhánh khác, chạy `git fetch origin main:refs/remotes/origin/main` trước khi switch.

**Không ghi đè .env hiện có:** kiểm tra cấu hình theo bước 2, bổ sung biến mới (đặc biệt `ADDRESS_PARSER_MODE=hybrid`, `WOF_MODE=observe`, `WOF_INCLUDE_BOUNDARIES=true`, `VN_POLYGON_MODE=observe`, `REVERSE_VALIDATION_MODE=off`); giữ nguyên password, image, PBF, volume và cổng đang sử dụng.

```sh
docker compose --profile hybrid config --quiet
docker compose --profile hybrid ps -a
```

Nếu Nominatim đang chạy và sidecar đã có, chỉ khởi tạo 4 job và cập nhật demo để không đụng đến Nominatim:

```sh
docker compose up -d --build geonames-init wof-init admin-init vn-polygon-init
docker compose logs -f geonames-init wof-init admin-init vn-polygon-init
docker compose ps -a geonames-init wof-init admin-init vn-polygon-init
# Sau khi cả ba Exited (0):
docker compose --profile hybrid up -d --build --no-deps demo
```

Nếu Nominatim/sidecar còn dừng hoặc thiếu, dùng lệnh one-command ở bước 3 với đúng Compose project, image và cấu hình .env cũ. Nếu chỉ thiếu sidecar, khởi động bằng `docker compose --profile hybrid up -d --build address-parser` và kiểm tra health trước demo.

Sau khi cập nhật .env, dùng `bash scripts/start-stack.sh` trên macOS/Linux/WSL; Windows PowerShell dùng bảng lệnh theo mode ở mục 7 để áp dụng cấu hình bật/tắt các dịch vụ. SQLite hợp lệ tại ./data sẽ được reuse; WOF name-only được tự nâng cấp nếu `WOF_INCLUDE_BOUNDARIES=true`. Không cần Node.js/npm trên host, không cần build lại parser nếu không đổi sidecar, không cần import lại OSM.

Kiểm tra lại bước 7. Không chạy `docker compose down -v`, `docker volume rm` hoặc dùng project khác nếu muốn giữ dữ liệu đã import. `docker compose down` không có `-v` sẽ giữ named volume, nhưng vẫn gây gián đoạn.

## 5. Các chế độ/tùy chọn khác

### Bật hoặc tắt Hybrid

Để chuyển từ Rules đang chạy sang Hybrid, đặt `ADDRESS_PARSER_MODE=hybrid` trong `.env`, chạy `docker compose --profile hybrid up -d --build address-parser`, kiểm tra health rồi tạo lại demo bằng `docker compose --profile hybrid up -d --no-deps demo` (Nominatim và index đã sẵn sàng).

Để quay về Rules, đặt `ADDRESS_PARSER_MODE=rules` trong `.env`:

```sh
docker compose up -d --no-deps demo
docker compose --profile hybrid stop address-parser
```

Demo vẫn dùng dữ liệu Nominatim thật, GeoNames và WOF (nếu bật). Không phải import lại OSM. Nếu cài mới Rules, làm bước 1–2, chọn `ADDRESS_PARSER_MODE=rules`, chạy `docker compose up -d --build` không bật profile hybrid và kiểm tra parser mode là rules. Hai job SQLite vẫn tự chạy theo cấu hình observe/off.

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

| Dữ liệu | Lệnh cập nhật bằng Docker |
|---|---|
| GeoNames | `docker compose run --rm --no-deps geonames-init --force` |
| WOF (tên + boundary) | `docker compose run --rm --no-deps -e WOF_INCLUDE_BOUNDARIES=true wof-init --force` |
| WOF (chỉ tên) | `docker compose run --rm --no-deps -e WOF_INCLUDE_BOUNDARIES=false wof-init --force` |
| GIS Việt Nam | `docker compose run --rm --build --no-deps vn-polygon-init --force` rồi `docker compose restart demo` |
| Liên kết địa giới | `docker compose run --rm --build --no-deps admin-init --force`; restart demo. Snapshot được cố định theo revision, nâng revision bằng PR. |
| OSM/Nominatim | Snapshot hoặc replication; không thay SQLite để cập nhật OSM |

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

### Chẩn đoán nhanh

| Hiện tượng | Kiểm tra |
|---|---|
| HTTP 503 / ready false | `docker compose ps -a`, `docker compose logs --tail=100 nominatim`, API /status trong container |
| Parser model unavailable | Kiểm tra `.env` và profile, `docker compose --profile hybrid ps`, parser health và log |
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

| `GEOCODER_MODE` / `ADDRESS_PARSER_MODE` | Khởi động / cập nhật | Dừng service không còn dùng khi đổi mode |
|---|---|---|
| `nominatim` / `hybrid` | `docker compose --profile hybrid up -d --build demo nominatim address-parser` | Không có |
| `nominatim` / `rules` | `docker compose up -d --build demo nominatim` | `docker compose --profile hybrid stop address-parser` |
| `off` hoặc `fixture` / `rules` | `docker compose up -d --build demo` | `docker compose --profile hybrid stop nominatim address-parser` |
| `off` hoặc `fixture` / `hybrid` | `docker compose --profile hybrid up -d --build demo address-parser` | `docker compose stop nominatim` |

`off` chỉ tắt geocoder, không tự tắt GeoNames/WOF/catalog/GIS hoặc Libpostal. Muốn triển khai chuyển đổi hành chính gọn: đặt `GEOCODER_MODE=off`, `ADDRESS_PARSER_MODE=rules`, `GEONAMES_MODE=off`, `WOF_MODE=off`, `WOF_POINT_CHECK_MODE=off`, `VN_POLYGON_MODE=off`, `REVERSE_VALIDATION_MODE=off`, `ADMIN_RESOLVER_MODE=apply`. Bốn job vẫn được tạo nhưng bỏ qua nguồn off, catalog được import. Với parser Rules (kể cả Fixture mặc định), kiểm tra health `addressParserMode=rules`; không áp dụng checklist Libpostal của Hybrid.

Biến đã export trong shell có thể ghi đè `.env` của Compose. Nếu sửa `.env` nhưng mode không đổi, kiểm tra các biến shell và `docker compose --profile hybrid config --environment` trên máy riêng; output có thể chứa secret, không đưa nguyên output vào ticket/log công khai. `docker compose restart demo` chỉ khởi động lại process với environment cũ; dùng `up -d` để áp dụng `.env` mới.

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
$result = Invoke-RestMethod -Method Post -Uri "$apiUrl/api/geocode" -ContentType 'application/json; charset=utf-8' -Body $body
$result | ConvertTo-Json -Depth 100

$compact = Invoke-RestMethod -Method Post -Uri "$apiUrl/api/geocode/compact" -ContentType 'application/json; charset=utf-8' -Body $body
$compact | ConvertTo-Json -Depth 100 | Set-Content -Encoding UTF8 -Path results-compact.json

$conversion = @{ address = '53/5A đường Nhiêu Tứ, Phường 5, Quận Phú Nhuận, TP. Hồ Chí Minh'; direction = 'old_to_new' } | ConvertTo-Json -Compress
Invoke-RestMethod -Method Post -Uri "$apiUrl/api/address/convert" -ContentType 'application/json; charset=utf-8' -Body ([System.Text.Encoding]::UTF8.GetBytes($conversion)) | ConvertTo-Json -Depth 100
```

Chuyển đổi catalog cần `ADMIN_RESOLVER_MODE=observe` hoặc `apply` cùng index hợp lệ. API geocode có thể trả `needs_review` dù HTTP 200; kiểm tra status/candidates/precision, không suy ra đúng tọa độ chỉ từ mã HTTP. Khi health trả lỗi vì Nominatim đang import, xem log và chờ status nội bộ `status: 0`.

### Fixture và phát triển trên host

Cài Node >=24, chạy `npm ci` rồi `npm start` ở thư mục repo. Mở UI tại `http://127.0.0.1:3000`; Ctrl+C để dừng. Chế độ mặc định khi không có biến shell là fixture/rules; không yêu cầu Docker, import OSM hay Libpostal. `.env` dùng cho Compose **không tự được npm start nạp**. Không nạp nguyên `.env` Docker vào Node host vì hostname `nominatim`, `address-parser` và đường dẫn `/app/...` thuộc mạng/container.

Nếu cổng 3000 đang dùng, macOS / Linux / WSL:

```sh
PORT=3001 GEOCODER_MODE=fixture ADDRESS_PARSER_MODE=rules npm start
```

Windows PowerShell, dùng terminal riêng để không lưu biến tạm vào các phiên vận hành khác:

```powershell
$env:PORT = '3001'
$env:GEOCODER_MODE = 'fixture'
$env:ADDRESS_PARSER_MODE = 'rules'
npm start
# Sau khi Ctrl+C, xóa các override của phiên hiện tại:
Remove-Item Env:PORT, Env:GEOCODER_MODE, Env:ADDRESS_PARSER_MODE -ErrorAction SilentlyContinue
```

Chạy Node host với Nominatim thật cần endpoint truy cập được từ host; Compose hiện không publish Nominatim/Libpostal. Để thử dữ liệu thật theo cấu hình sẵn có, chạy demo trong Docker thay vì dùng hostname nội bộ từ host.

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

ZIP của GeoNames và GIS cần chuẩn bị trước nếu dùng `--zip`; WOF source có thư mục con `data/`; admin source chứa `xa.csv` và `xa-cu-moi.csv` đúng revision. Bỏ `--zip` hoặc `--source` để dùng cơ chế tải của script tương ứng. WOF cần Git trên PATH khi clone; không cần Python host. Với Docker, dùng các job refresh tại mục 6 để có runtime thống nhất; sau import thành công restart demo để mở SQLite mới. Không import cùng nguồn từ host và Docker đồng thời.

Benchmark parser thật chạy trong mạng Docker bằng lệnh một dòng, tránh phải publish port parser:

```sh
docker compose --profile hybrid exec -e LIBPOSTAL_URL=http://address-parser:8081 demo node scripts/benchmark-parser.mjs
```

Các ví dụ Bash chuyên sâu phía dưới dùng `curl`, `jq`, `read`, `time`, gán biến `VAR=value command` hoặc dấu `\` nối dòng; chúng không dùng trực tiếp trong PowerShell. Windows có thể dùng WSL hoặc các ví dụ PowerShell tương ứng ở mục này. Đo thời gian import trên PowerShell bằng `Measure-Command { npm run sync:geonames -- --zip "data/VN.zip" --output "data/geonames-measure.sqlite" }`.

### Dừng, sao lưu và nâng cấp

Các lệnh dùng được trên cả ba OS:

```sh
docker compose --profile hybrid ps -a
docker compose --profile hybrid logs --tail=100 demo nominatim address-parser
docker compose --profile hybrid stop
# Chạy lại theo mode đã chọn, ví dụ Hybrid:
docker compose --profile hybrid up -d demo nominatim address-parser
```

| Dữ liệu | Nơi lưu | Cách giữ lại |
|---|---|---|
| OSM/PostgreSQL | named volume `nominatim-data` của Compose project | Backup DB/volume nhất quán khi Nominatim đã dừng, hoặc dùng quy trình backup PostgreSQL phù hợp; không copy file DB đang ghi |
| GeoNames / WOF / catalog / GIS / điểm nội bộ | `./data` trên host | Dừng các job import và demo trước khi sao chép cả thư mục; giữ metadata nguồn/snapshot |
| Cache và lựa chọn đã lưu | named volume `geocode-cache` | Dừng demo trước khi backup volume; lựa chọn xác nhận là dữ liệu cần giữ, không chỉ cache có thể tạo lại |
| Cấu hình | `.env`, revision Git, image/version nguồn | Lưu ở nơi riêng có kiểm soát truy cập; không commit secret |

Named volume không nằm trong checkout Git và không tự đi theo bản sao `./data`. Xác định đúng tên volume thực tế bằng `docker volume ls` và mount của `docker inspect` cho container dự án; xem [backup/restore Docker volumes](https://docs.docker.com/engine/storage/volumes/#back-up-restore-or-migrate-data-volumes). Kiểm thử restore ở project độc lập trước khi thay môi trường đang chạy. Không chạy `docker compose down -v`: lệnh này xóa cả DB OSM và dữ liệu lựa chọn đã lưu. `docker compose --profile hybrid down` giữ named volumes nhưng dừng/xóa container và network.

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
| HTTPS/certificate hoặc tải model lỗi | Cấu hình proxy/CA theo tổ chức cho host và Docker build/runtime; không tắt xác minh TLS |

## JSON tra cứu

Sau mỗi lần tra cứu, khối **JSON tra cứu đầy đủ** hiển thị địa chỉ gốc (request), mã HTTP và toàn bộ response API DRS. Nút **Sao chép JSON** lấy đúng nội dung đang hiển thị. Mỗi phần tử attempts chứa results với nguyên dữ liệu ứng viên mà Nominatim trả về cho truy vấn đó (tối đa 5), bao gồm các trường gốc như address, place_rank, importance, boundingbox và osm_id khi có. Ứng viên bị lọc khỏi kết quả DRS vẫn xuất hiện trong results. GeoNames hiển thị toàn bộ dữ liệu quan sát mà API trả về. Lỗi HTTP và lỗi kết nối cũng có JSON chẩn đoán.

### API rút gọn cho DRS Map — POST /api/geocode/compact

Dùng cùng body `{"address":"..."}` như `POST /api/geocode`. Endpoint mới dùng chung pipeline Hybrid, catalog hành chính, Confidence Scoring, cache và dedup; chỉ rút gọn JSON ở bước trả response. Không phát sinh truy vấn Nominatim bổ sung để tạo response. API đầy đủ và các API xác nhận thủ công vẫn giữ nguyên.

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
  "status": "candidate",
  "reviewCandidate": null,
  "reason": "single_verified_candidate",
  "routingEligible": false
}
```

- `rawAddress` giữ đúng chuỗi của request, kể cả khi response cache hit hoặc request được dedup.
- `normalizedAddress` là chuỗi đầu vào đã được chuẩn hóa theo pipeline trước khi đổi địa giới; giữ nguyên các chi tiết số nhà, hẻm, thôn/ấp/tổ.
- `updatedAddress` thay duy nhất phần chuỗi hành chính đã có mapping xác định. Với `ADMIN_RESOLVER_MODE=apply`, `administrativeStatus=exact` là chuyển đổi xác định và `current` là đã ở hệ thống hiện hành; `legacy` là mapping hardcode trước đây. Nếu chuyển đổi mơ hồ, thiếu dữ liệu, tắt dịch vụ hoặc ở chế độ quan sát, `updatedAddress=null`; xem `administrativeStatus` (`ambiguous`, `unresolved`, `disabled`, `observed_exact` / `observed_current` / `observed_ambiguous` / `observed_unresolved`).
- `lat`, `lon`, `confidenceScore`, `matchLevel` và `coordinateKind` chỉ lấy từ ứng viên `suggested` đã được Confidence Scoring chọn sau khi search hoàn tất. Không tự lấy `candidates[0]`, không dùng xác nhận thủ công như một kết quả scoring. Khi điểm hoặc chênh lệch không đủ, search còn partial, scoring tắt hoặc không có ứng viên, các trường này đều là `null`. `status` và `reason` cho biết vì sao cần duyệt hoặc không tìm thấy.
- Khi `status=needs_review`, `reviewCandidate` hiển thị ứng viên để kiểm tra: ưu tiên `selection.top` do Confidence Scoring xếp hạng; nếu chưa có top hợp lệ (ví dụ scoring tắt), dùng ứng viên có tọa độ hợp lệ đầu tiên trong danh sách đã xếp hạng theo bằng chứng. Trường này không phải kết quả lựa chọn, không thay đổi trạng thái hay tự điền `lat/lon` chính thức. `reviewCandidate=null` khi không có ứng viên hợp lệ hoặc trạng thái là `candidate` / `unresolved`.
- `routingEligible=false` được giữ để không tự động đưa tọa độ đại diện hoặc giả lập vào lộ trình. `candidate` là đề xuất, không đồng nghĩa địa chỉ đã được người vận hành xác minh. Kết quả cập nhật hành chính và kết quả chọn tọa độ độc lập: có thể xác định địa chỉ mới nhưng chưa chọn được tọa độ (hoặc ngược lại).
- Không có biến môi trường mới. Khuyến nghị `ADMIN_RESOLVER_MODE=apply` và `CONFIDENCE_SCORING_MODE=apply`. Mọi ngưỡng scoring đều lấy từ cấu hình hiện tại. Lỗi request và lỗi upstream giữ nguyên HTTP status như API đầy đủ.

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

Test riêng: `node --test src/geocode-compact.test.mjs`.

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

Lần đầu cài bằng Docker, job geonames-init tự tạo index theo [quy trình cài mới](#3-cài-mới-hybrid-khuyến-nghị). Nếu tự nhập trên host hoặc refresh job Docker trong khi demo đang chạy, restart sau khi import:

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

Chạy nhiều lượt và lấy trung vị. Windows PowerShell dùng `Measure-Command` như mục 7.

**Luồng quan sát.** Sau khi chuẩn hóa, API tra lần lượt các thành phần phân cách bằng dấu phẩy, từ chi tiết tới địa bàn rộng hơn. Ở thành phần đầu tiên có kết quả, ứng dụng tìm cả tên và bí danh, xếp các gợi ý theo số tên đơn vị cha khớp ngữ cảnh rồi ưu tiên khớp có dấu. Giao diện cho xem tối đa 5 ứng viên cùng tổng số trùng tên. Trường matchedParents cho biết chính xác cấp cha nào khớp. Một tên duy nhất hoặc một tỉnh trùng tên chỉ là gợi ý. Các mã địa bàn cũ và mới đôi khi thiếu liên kết trong nguồn, khi đó giao diện hiển thị phần thông tin xác định được.

POST /api/geocode bổ sung trường `geonames` gồm trạng thái, snapshot, từ khóa đã khớp, cờ `parentFallback`, tổng số và danh sách ứng viên. Các trạng thái gồm `found`, `ambiguous`, `no_match`, `unavailable` và `disabled`. Chỉ mục thiếu hoặc lỗi vẫn cho phép tra Nominatim. Để tắt quan sát, đặt biến môi trường `GEONAMES_MODE=off` cho Node hoặc đặt trong .env rồi tạo lại service demo bằng Compose.

**Đánh giá theo lô.** Chạy script batch trên cùng một CSV có nhãn xã/thôn. Các cột `geonames_term`, `geonames_status`, `geonames_total`, `geonames_parent_fallback`, `geonames_ids` và `geonames_snapshot` cho phép đếm tỷ lệ tìm được, tỷ lệ mơ hồ và đối chiếu thủ công top 5. Ghi riêng các dòng chỉ tìm được thành phần địa chỉ rộng hơn. Chế độ này thu thập bằng chứng để chọn quy tắc thử tiếp theo. Việc thay đổi thứ tự truy vấn hoặc đưa gợi ý vào viewbox cần một lượt đánh giá riêng trên tập có nhãn.

Nguồn tên, bí danh và mã địa danh: [GeoNames](https://www.geonames.org/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Chỉ mục được lọc theo quốc gia, loại đối tượng và chuẩn hóa tên từ [bản trích xuất chính thức](https://download.geonames.org/export/dump/).

## Hybrid Address Parser (Libpostal + quy tắc Việt Nam)

Pipeline: địa chỉ gốc → chuẩn hóa/alias → Address Parser → GeoNames và Who’s On First (observe) → Nominatim → kiểm tra cấp khớp → đối chiếu polygon Việt Nam (observe) → JSON/UI.

- `rules` (mặc định): Node.js 24, không cần cài Python hay tải model. Nhận diện số nhà có dấu /, đường, tiền tố hành chính, thành phố Hồ Chí Minh. Các thành phần thiếu căn cứ giữ null hoặc đưa vào unclassified.
- `hybrid`: Node.js gọi HTTP nội bộ sang Python 3.12 (ctypes) + [libpostal](https://github.com/openvenues/libpostal) (MIT; source pin `25099c506612b34b23b1bfe286ca6321fcf06f35`, model chính thức v1.0.0) qua C bridge tối giản; không cần gói pip postal. Python chỉ phục vụ parser; API/UI và GeoNames vẫn chạy bằng Node. Mỗi request có timeout 1,5 giây; lỗi hoặc thiếu sidecar tự fallback về rules. Không log địa chỉ trong container parser.
- Kết quả model giữ nguyên trong `addressParser.model`. Quy tắc ưu tiên hơn model; model chỉ bổ sung số nhà/đường có mặt trong input. Dự đoán cấp hành chính của model chưa được xác nhận, không tự dùng để đổi phường/xã hay thu hẹp địa bàn. Các alias cũ/mới được quản lý trong src/admin-mapping.mjs, có nguồn nghị quyết; chưa phải bộ ánh xạ toàn quốc.
- GeoNames bỏ qua thành phần số nhà/đường được nhận diện bằng rules; đối chiếu tên cha HCMC với Ho Chi Minh City (HCMC). Vẫn là lớp quan sát, không loại bỏ ứng viên Nominatim.
- Nominatim thử nguyên địa chỉ trước, sau đó các truy vấn có ngữ cảnh thích hợp (xem mục nâng cấp bên dưới). Không nâng kết quả cấp hẻm/đường thành cấp số nhà; routingEligible vẫn false trong PoC.

### Môi trường và triển khai

Thực hiện [quy trình cài mới Hybrid](#3-cài-mới-hybrid-khuyến-nghị) hoặc [nâng cấp từ bản đang chạy](#4-nâng-cấp-từ-bản-đang-chạy). Python chỉ chạy trong container `address-parser`; API/UI và script đồng bộ chạy Node.js. Dockerfile xử lý ARM64 bằng `--disable-sse2`; cần kiểm chứng build thực tế theo kiến trúc host trước khi triển khai UAT.

UI có phần Phân tích địa chỉ; JSON copy chứa components, sources, unclassified, detailIndexes, modelStatus (ok/empty/unavailable/disabled/skipped), model, durationMs, GeoNames, Who’s On First và raw Nominatim responses. Phú Nhuận không có tiền tố hành chính được giữ là tên chưa phân loại vì có thể chỉ địa bàn cũ hoặc phường mới. Không tự suy ra phường từ số nhà.

### Khi nào Hybrid gọi Libpostal?

`ADDRESS_PARSER_MODE=hybrid` dùng `LIBPOSTAL_POLICY=conditional` theo mặc định. Khi parser chạy, `addressParser.modelStatus=skipped` và `model=[]` cho biết hệ thống chủ động bỏ qua HTTP. Xem `modelSkipReason` để phân biệt các trường hợp.

| Lý do | Điều kiện |
|---|---|
| `complete_detail` | Rules đã nhận diện số nhà và đường, không thấy dấu hiệu địa giới lẫn vào tên đường |
| `rural_locality` | Có `localities` và bước hợp nhất sẽ bỏ qua dự đoán từ model |
| `street_only` | Có đường, thiếu số nhà, không còn phần chưa phân loại |
| `administrative_only` | Chỉ nhận diện các cấp hành chính |

`VN_NORMALIZATION_MODE=apply` hỗ trợ tiền tố “Nhà số”, “Nhà” và tách một số chuỗi thiếu dấu phẩy có cấp hành chính rõ ràng, ví dụ `12 Nguyễn Huệ Phường Bến Nghé Quận 1 TP.HCM`. Parser cũng nhận diện “Đặc khu” và “ĐK.” ở cấp xã. Nếu còn dấu hiệu địa giới trong tên đường, `reviewReason=possible_admin_in_road` giữ các ứng viên ở `reviewOnly`. Dự đoán tên đường khác được đánh dấu `modelConflict=road` và không ghi đè Rules. Model chỉ bổ sung số nhà và đường từ phần văn bản chưa phân loại.

Nếu ngữ cảnh chỉ còn một xã, phường hoặc đặc khu và không có mapping, hệ thống giữ truy vấn đầy đủ. Việc bỏ qua các truy vấn hẻm và đường trong trường hợp này có thể giảm số gợi ý cần duyệt.

Dùng `LIBPOSTAL_POLICY=always` để thu dự đoán thô khi so sánh. Chế độ này chỉ thay đổi tần suất gọi. Cache hit vẫn bỏ qua parser. Tạo lại container demo sau khi đổi cấu hình. `GET /api/health` có `libpostalPolicy` và ba bộ đếm trong `metrics` gồm `parserCalls` (lượt phân tích), `libpostalCalls` (lượt gọi HTTP kể cả lỗi) và `libpostalSkipped` (lượt chủ động bỏ qua). Nếu service lỗi, `modelStatus=unavailable` và API dùng Rules, không lưu response đó vào cache.

GeoNames và WOF tái sử dụng chuỗi đã tách, bỏ qua chi tiết số nhà và đường. WOF vẫn xét phần có địa danh nhỏ đi kèm. Cơ chế kiểm tra polygon và điều kiện duyệt tọa độ giữ nguyên.

### Benchmark parser

```sh
npm test
npm run benchmark:parser
# Dùng sidecar nội bộ từ demo (không cần expose parser).
# Dockerfile demo có scripts và examples để chạy benchmark.
docker compose --profile hybrid exec -e LIBPOSTAL_URL=http://address-parser:8081 demo node scripts/benchmark-parser.mjs
```

Tập mẫu nhỏ chỉ kiểm thử chức năng. Thay bằng JSON cục bộ gồm các item `{address, expected}`, với expected là các field có nhãn chính xác (null nếu chưa xác định). Có thể chạy trên host: `npm run benchmark:parser -- /path/to/labeled.json`, hoặc mount dữ liệu vào thư mục data đã có và truyền đường dẫn trong container. Nếu có LIBPOSTAL_URL, chạy lần lượt với LIBPOSTAL_POLICY=always và conditional trên cùng tập mẫu. Script so sánh rules/hybrid, ghi số lần gọi HTTP, số trường khớp, tỷ lệ khớp toàn bộ (exact/rows), trạng thái model, P50/P95 latency. Hybrid unavailable làm lệnh exit 1. Không xuất địa chỉ thô trong báo cáo tổng hợp. Không sử dụng thông tin khách hàng thật trong repo; chuẩn bị 1.000–5.000 địa chỉ đã ẩn danh để đo trước khi dùng production. Số liệu chưa phải benchmark GeoNames/Nominatim hay độ chính xác tọa độ.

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

## Đối chiếu polygon Việt Nam

DRS dùng [Vietnamese Provinces Database GIS v5.2.0](https://github.com/thanglequoc/vietnamese-provinces-database/releases/tag/v5.2.0) ở chế độ `observe`. Nguồn này bổ sung cho WOF, GeoNames và Admin Resolver. Chỉ mục hiện hành có 34 tỉnh/thành và 3.321 đơn vị cấp xã. Mốc danh mục là 20/09/2026. Mốc này không xác nhận ngày đo thực địa của từng đường biên.

### Bật trên máy đang chạy

Giữ nguyên mật khẩu, cấu hình Nominatim, parser, WOF và các volume. Docker mặc định bật `VN_POLYGON_MODE=observe`. Để so sánh mã cấp xã, dùng `ADMIN_RESOLVER_MODE=observe` hoặc giữ `apply` nếu đang dùng. Với `legacy` hoặc `off`, GIS vẫn tìm được vùng chứa điểm nhưng thiếu mã kỳ vọng để kết luận khớp. Để tắt riêng GIS, đặt `VN_POLYGON_MODE=off`.

```dotenv
VN_POLYGON_MODE=observe
ADMIN_RESOLVER_MODE=observe
```

Khi Nominatim và parser cần thiết đã chạy, dùng các lệnh sau từ thư mục dự án (PowerShell, Bash hoặc macOS). Chọn cùng Compose project với stack hiện có. Thêm `--profile hybrid` sau `docker compose` nếu đang dùng profile này.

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

`POST /api/geocode` trả `vnPolygon.expected` và `vnPolygon.pointChecks`. Chỉ mục `candidateIndex` tính từ 0 trong `candidates`. Kiểm tra tối đa ba ứng viên đầu, ưu tiên giữ ứng viên được đề xuất nếu nó nằm ngoài nhóm này. `truncated=true` khi còn ứng viên chưa kiểm tra. Các điểm fixture trả `synthetic`. Giao diện hiển thị trong mục **Đối chiếu không gian**. API compact giữ nguyên định dạng.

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

Lớp quan sát này không đổi truy vấn, điểm tin cậy, ứng viên đề xuất hay `routingEligible`. Khớp địa bàn chưa xác minh số nhà hoặc sai số ≤ 500 m. Bộ hiện hành không thay thế polygon lịch sử hay `ADMIN_BOUNDARY_FILE` đã kiểm định cho `/api/address/convert`. Không dùng tọa độ do geocoder vừa sinh để tự chọn xã khi chia tách.

Nguồn hình học theo [tài liệu GIS](https://github.com/thanglequoc/vietnamese-provinces-database/blob/v5.2.0/docs/gis/README.md) là [bản đồ tra cứu của Nhà xuất bản Tài nguyên – Môi trường và Bản đồ Việt Nam](https://sapnhap.bando.com.vn/). Kiểm tra điều kiện tái sử dụng dữ liệu gốc trước khi triển khai thương mại. Mã nguồn kho dữ liệu có [giấy phép MIT](https://github.com/thanglequoc/vietnamese-provinces-database/blob/v5.2.0/LICENSE). Repo DRS không lưu ZIP hay SQLite.

## Who’s On First (WOF) — Việt Nam

Nguồn thứ ba của PoC là [Who’s On First administrative Vietnam](https://github.com/whosonfirst-data/whosonfirst-data-admin-vn), một gazetteer hành chính (không phải tile map hay cơ sở dữ liệu số nhà). Luồng Node.js: chuẩn hóa địa chỉ → Address Parser → GeoNames + WOF (đối chiếu địa danh) → Nominatim/OSM → ứng viên và JSON. WOF chỉ cung cấp bằng chứng, không lọc cứng, không chọn tọa độ thay Nominatim hoặc thay đổi routingEligible.

### Cài và cập nhật dữ liệu

Docker job `wof-init` tự đồng bộ với cấu hình `WOF_INCLUDE_BOUNDARIES`. Xem [lệnh cập nhật bằng Docker](#6-vận-hành-và-cập-nhật-dữ-liệu). Các lệnh bên dưới là tùy chọn ngoài Docker, cần Node.js >=24, Git, outbound HTTPS tới github.com. Không cần Python hoặc DB server bổ sung. Từ thư mục repo:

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

Xem [quy trình nâng cấp](#4-nâng-cấp-từ-bản-đang-chạy). Giữ volume Nominatim; không cần build lại Libpostal nếu sidecar không thay đổi.


## Cấu hình toàn bộ dịch vụ, cache và chuyển đổi địa chỉ

Các biến dưới đây nằm trong `.env.example`. Tạo hoặc bổ sung vào `.env`, không ghi đè mật khẩu và cấu hình DB hiện tại. Các mode nguồn dữ liệu/cache giữ mặc định cũ; ba mode cải thiện truy vấn mới mặc định apply và có thể tắt độc lập. Chạy `bash scripts/start-stack.sh` trên macOS/Linux/WSL sau mỗi lần đổi cấu hình; Windows PowerShell dùng bảng theo mode ở mục 7. Script chọn đúng container Nominatim/Libpostal, dừng container không dùng (không xóa volume), và để các job init bỏ qua nguồn đã tắt. Không dùng lệnh Compose up toàn stack không chỉ định service khi muốn tắt Nominatim. Khi chỉ cần chuyển đổi địa chỉ, có thể chạy demo với geocoder off và parser rules.

| Biến | Mặc định | Giá trị / tác dụng |
|---|---|---|
| `GEOCODER_MODE` | nominatim (Docker), fixture (host) | nominatim = OSM thật; off = không gọi Nominatim; fixture = test giả lập |
| `ADDRESS_PARSER_MODE` | rules | rules = parser nội bộ, không chạy Libpostal; hybrid = Rules trước, Libpostal bổ sung chi tiết |
| `LIBPOSTAL_POLICY` | conditional | `conditional` gọi khi cần, `always` gọi cho mỗi lượt phân tích Hybrid |
| `GEONAMES_MODE` | observe | off / observe |
| `WOF_MODE` | observe | off / observe |
| `WOF_INCLUDE_BOUNDARIES` | true | true / false, điều khiển import geometry WOF |
| `WOF_POINT_CHECK_MODE` | observe | off / observe, điều khiển kiểm tra điểm với boundary WOF; cần WOF đang bật |
| `VN_POLYGON_MODE` | observe | off / observe, kiểm tra polygon sau khi chọn ứng viên, độc lập với WOF |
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
| `VN_NORMALIZATION_MODE` | apply | off / apply: chuẩn hóa phường/quận số, bỏ dấu gạch đứng riêng, nhận diện chuỗi hành chính từ catalog; sai loại xã/phường/thị trấn chỉ là giả thuyết |
| `CONTEXT_SEARCH_MODE` | apply | off / apply: truy vấn theo các phường đích khi chia tách (tối đa 4), tìm đường trong quận cũ khi thiếu mapping, thử alias OSM và viewbox mềm từ ranh giới phường đã đối chiếu |
| `RURAL_SEARCH_MODE` | apply | off / apply: phân tích thôn/ấp/khóm/tổ/khu phố, truy vấn locality có/không tiền tố, tách đường và locality; không nâng cấp độ chính xác từ centroid |
| `CONFIDENCE_SCORING_MODE` | apply | off / apply: xếp hạng, phân tích điểm và kiểm tra chênh lệch ứng viên đủ điều kiện |
| `CONFIDENCE_MIN_SCORE` | 80 | Ngưỡng điểm đề xuất, số nguyên 1–100 |
| `CONFIDENCE_MIN_MARGIN` | 10 | Chênh lệch tối thiểu giữa hai ứng viên đủ điều kiện, số nguyên 1–100 |
| `ADDRESS_CONFIRMATION_MODE` | off | off / apply: lưu và tra lại lựa chọn của người vận hành |
| `ADDRESS_CONFIRMATION_TOKEN` | rỗng | Secret tối thiểu 24 ký tự khi bật lưu xác nhận; không commit vào Git |
| `ADDRESS_CONFIRMATION_DB` | /app/cache/address-confirmations.sqlite (Docker) | SQLite dùng volume geocode-cache; host mặc định data/cache/address-confirmations.sqlite |
| `ADDRESS_DEDUP_MODE` | off | off / exact, gộp request đồng thời trùng chính xác và hỗ trợ batch |
| `GEOCODE_CACHE_MODE` | off | off / read_only / read_write |
| `GEOCODE_CACHE_TTL_SECONDS` | 86400 | TTL kết quả dương, 1–31536000 giây |
| `GEOCODE_CACHE_NEGATIVE_TTL_SECONDS` | 900 | TTL no-match/kết quả chưa xác định, 1–86400 giây |
| `GEOCODE_CACHE_MAX_ENTRIES` | 20000 | 1–200000 bản ghi, gồm cả response và search; không phải số byte |
| `GEOCODE_SOURCE_VERSION` | trống | bắt buộc cho cache OSM thật; mã nhận diện snapshot PBF/database đang dùng |
| `ADDRESS_PARSER_VERSION` | trống | bắt buộc nếu bật cache và hybrid; mã model/build parser thực tế |
| `NOMINATIM_PASSWORD` | trống | bắt buộc nếu Nominatim bật; giữ mật khẩu DB đã import |
| `NOMINATIM_IMAGE` | mediagis/nominatim:5.3 | image provider |
| `PBF_URL` | Vietnam latest Geofabrik | nguồn import lần đầu |
| `UPDATE_MODE` | none | chế độ replication Nominatim |
| `DEMO_PORT` | 3000 | cổng loopback host |
| `DATA_INIT_USER` | 0:0 | uid:gid chạy job import |

Biến runtime được Compose đặt sẵn: `NOMINATIM_URL=http://nominatim:8080`, `LIBPOSTAL_URL=http://address-parser:8081`, `GEONAMES_DB=/app/data/geonames.sqlite`, `WOF_DB=/app/data/whosonfirst.sqlite`, `ADMIN_DB=/app/data/admin.sqlite`, `GEOCODE_CACHE_DB=/app/cache/geocode.sqlite`. Khi chạy Node trực tiếp trên host, tự export các biến tương ứng (path SQLite mặc định dưới data/, cache data/cache/geocode.sqlite; PORT và HOST mặc định 3000 và 127.0.0.1).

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

Giai đoạn tối ưu sau khi nghiệm thu, đổi version minh họa thành snapshot/model **thực tế** đã kiểm chứng:

```dotenv
ADMIN_RESOLVER_MODE=apply
ADMIN_BOUNDARY_MODE=off
VN_NORMALIZATION_MODE=apply
CONTEXT_SEARCH_MODE=apply
RURAL_SEARCH_MODE=apply
ADDRESS_DEDUP_MODE=exact
GEOCODE_CACHE_MODE=read_write
GEOCODE_SOURCE_VERSION=your-osm-snapshot-id
ADDRESS_PARSER_VERSION=your-libpostal-model-build-id
GEOCODE_CACHE_TTL_SECONDS=86400
GEOCODE_CACHE_NEGATIVE_TTL_SECONDS=900
GEOCODE_CACHE_MAX_ENTRIES=20000
```

Cache SQLite tách riêng khỏi DB nguồn, không mất khi restart container. Cache có hai tầng: response địa chỉ đầy đủ (tránh parser và geocoder) và search query (tái sử dụng truy vấn giống nhau giữa các biến thể, kể cả cũ/mới). Không merge số nhà, hẻm, tên đường hay địa bàn khác nhau bằng fuzzy matching. Không cache lỗi kết nối hoặc toàn bộ response chưa hoàn chỉnh. Namespace phụ thuộc provider/snapshot/parser, modes (bao gồm ba mode nâng cấp), phiên bản thuật toán và metadata nguồn; bản này dùng namespace v5 và tách cache theo LIBPOSTAL_POLICY; thay version khi OSM/model thay đổi. Nếu dùng replication liên tục mà chưa có quy trình đổi version theo snapshot thì giữ cache off. Cache off không đọc/ghi DB; read_only không tạo mới DB; cache miss ở geocoder off trả HTTP 503, API chuyển địa chỉ vẫn hoạt động.

Cache có địa chỉ dân sự và kết quả địa lý: chỉ dùng nội bộ, phân quyền volume, TTL phù hợp, backup được kiểm soát và không đưa cache vào Git. Khi cần xóa, dừng demo trước và xác minh đúng volume cache của Compose project; không xóa volume Nominatim. TTL được kiểm tra khi đọc; bản ghi hết hạn được dọn khi ghi mới, không phải cơ chế xóa vật lý đúng thời điểm TTL.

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
ADDRESS_PARSER_MODE=hybrid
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
- **P3:** `addressParser.localities` giữ tên và loại thôn/ấp/khóm/tổ/khu phố; thử `rural_locality`, `rural_locality_name`, `rural_street` và giả thuyết `rural_unlabeled_locality` có ngữ cảnh hành chính. Không dùng số tổ/khóm do model nhận nhầm làm số nhà. Một điểm thôn phù hợp chỉ có thể là candidate cấp village nếu input thực sự chỉ yêu cầu thôn đó và đủ chuỗi hành chính; địa chỉ nhà, đường hoặc tổ nhỏ hơn vẫn cần review nếu chỉ tìm được điểm thôn.

Các mode độc lập: tắt P1 không tắt catalog gốc, tắt P2 không tắt các biến thể địa chỉ/hẻm/đường vốn có, tắt P3 không tắt parsing thôn/ấp cơ bản cũ. `ADMIN_RESOLVER_MODE=observe` không áp dụng mapping/giả thuyết catalog vào query; những cải thiện cú pháp và nông thôn độc lập vẫn có thể chạy nếu mode tương ứng bật. Ba mode mới xuất hiện trong `/api/health` và `queryFeatures` của geocode response. Giới hạn giữ nguyên tối đa 12 biến thể / 22 giây mỗi địa chỉ (8 giây mỗi search); ứng viên và các biến thể có thể bị bỏ qua do giới hạn hoặc sớm tìm đủ bằng chứng. `reviewOnly` và `routingEligible: false` bắt buộc giữ khi phía gọi xử lý kết quả.

```bash
curl -fsS http://127.0.0.1:3000/api/health
ADDRESS_DEDUP_MODE=exact npm run batch -- addresses-input.csv results-p123.csv
npm test
```

Chạy lại cùng bộ input, tắt cache khi so sánh chất lượng cold giữa các cấu hình. So sánh candidate, needs_review, unresolved, precision, attempts/resultCount, chi phí và thời gian. Mapping exact chỉ xác nhận quan hệ hành chính trong catalog tham khảo, không phản ánh độ chính xác số nhà. Không gửi địa chỉ dân sự / kết quả thực lên Git; dùng fixture giả lập cho unit test.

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
- Xếp hạng theo cấp bằng chứng trước, điểm sau. Một thôn/ấp có đúng tên và địa bàn nhưng thiếu tổ/nhóm có thể xếp trước vùng rộng, vẫn phải duyệt. Khi nhiều ứng viên đủ điều kiện, so sánh trong nhóm chính xác nhất (số nhà trước thôn), bỏ trùng ứng viên tại cùng điểm. Không chọn nếu điểm thấp hơn ngưỡng hoặc chênh lệch nhỏ hơn ngưỡng.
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

2. Tạo lại demo: `docker compose --profile hybrid up -d --build --no-deps demo`. Không cần import lại OSM, GeoNames, WOF hay catalog hành chính.
3. Kiểm tra `/api/health`: `addressConfirmation.status=ready`. Nếu token thiếu/ngắn hoặc không mở được SQLite, tính năng xác nhận không sẵn sàng; geocoding vẫn hoạt động. Fixture không cấp phiếu và không lưu điểm giả lập.
4. Trong demo nhập token, chọn nút **Xác nhận** bên cạnh ứng viên đã kiểm tra. Có thể dùng **Tra lựa chọn đã lưu** để tra lại mà không gọi Nominatim.

API:
- `POST /api/geocode` trả `candidates[].confirmationReceipt` cho ứng viên có tọa độ hợp lệ, không mâu thuẫn hành chính. Phiếu ký số có hạn 20 phút, gắn với địa chỉ đầu vào và đúng ứng viên đã trả về. Không chấp nhận lat/lon do client tự gửi. Nếu có Bearer token hợp lệ, response cũng trả `confirmedAddress` khi đã có lựa chọn.
- `POST /api/geocode/confirm`: header `Authorization: Bearer <token>`, body `{"address":"...","receipt":"..."}`. Trả `status=saved` và `confirmedAddress`. Lưu lại cùng địa chỉ sẽ thay lựa chọn trước đó.
- `POST /api/geocode/confirmed`: cùng header, body `{"address":"..."}`. Trả `status=found` hoặc `no_match`. **Không gọi provider/parser**; có thể tra ngay cả khi `GEOCODER_MODE=off`. Đây là đường tra cứu tiết kiệm chi phí cho địa chỉ lặp lại. Nếu no_match, phía gọi tiếp tục API geocode bình thường.
- Mã trạng thái 401 khi token không hợp lệ, 409 khi dịch vụ xác nhận chưa sẵn sàng, 400 khi phiếu không hợp lệ/hết hạn.

Ví dụ với curl và jq (kiểm tra ứng viên trước khi chọn index; không tự động xác nhận kết quả đầu):

```bash
ADDRESS='12 Đường Mẫu, Phường Mẫu, Tỉnh Mẫu'
# Nhập token đã cấu hình, không đưa token vào lịch sử lệnh.
read -rs TOKEN
echo
curl -fsS http://localhost:3000/api/geocode \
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
# Hoặc trong image demo đang chạy:
docker compose exec demo node --test src/confidence-scoring.test.mjs src/address-confirmations.test.mjs
```

