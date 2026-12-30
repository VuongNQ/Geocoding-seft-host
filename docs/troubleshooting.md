# Khắc phục lỗi

Bắt đầu bằng `docker compose ps -a` và `GET /api/health`.

## Chẩn đoán nhanh

| Hiện tượng | Kiểm tra |
|---|---|
| HTTP 503 / ready false | `docker compose ps -a`, `docker compose logs --tail=100 nominatim nominatim-db`, API /status trong container |
| GeoNames unavailable | Kiểm tra log geonames-init và demo, `nominatim-db` có healthy không; chạy job init/refresh rồi restart demo |
| WOF unavailable | Kiểm tra log wof-init và demo, `nominatim-db` có healthy không; chạy job init/refresh rồi restart demo |
| WOF boundary unavailable | Đặt `WOF_INCLUDE_BOUNDARIES=true`, chạy wof-init với `--force` và restart demo |
| GIS Việt Nam unavailable | Xem `docker compose logs vn-polygon-init` và [hướng dẫn đồng bộ](data-sources.md#đối-chiếu-polygon-việt-nam) |
| Init Exited (1) | Xem `docker compose logs geonames-init wof-init`; kiểm tra network, dung lượng, mật khẩu và quyền tạo database trên PostgreSQL. Sau khi sửa, chạy lại job rồi up demo. |
| `database.status` là `unavailable` | API không đọc được database `geodata`; log có dòng `Database unreachable`. Kiểm tra container ở `GEODATA_DB_HOST` (`geodata-db` hoặc `nominatim-db`). Mất kết nối khi đang chạy thì API tự nối lại sau vài giây; không kết nối được lúc khởi động thì phải restart demo. Trường `ready` chỉ nói về Nominatim |
| Search partial | Kiểm tra `searchStopReason`, `attempts[].error`, tải Nominatim và log; không sử dụng suggested khi tra chưa hoàn tất |
| Port 3000 đã dùng | Đổi `DEMO_PORT` rồi chạy `docker compose up -d --no-deps demo` và cập nhật URL truy cập |
| Thiếu RAM / ổ đĩa | Kiểm tra `docker stats --no-stream`, `docker system df`, disk host và tài nguyên Docker Desktop; không xóa volume Nominatim |

**Log và JSON chứa địa chỉ/secret tiềm tàng:** dùng dữ liệu mẫu hoặc đã ẩn danh, che thông tin nhạy cảm trước khi gửi log/JSON.

## Khắc phục lỗi theo nền tảng

| Triệu chứng | Kiểm tra / xử lý |
|---|---|
| `Cannot connect to the Docker daemon` | Mở Docker Desktop, chờ Engine sẵn sàng; Linux kiểm tra service và quyền socket; kiểm tra `docker context show` |
| Windows báo image/OS không tương thích | Chuyển Docker Desktop sang Linux containers; kiểm tra WSL 2/virtualization và kiến trúc image |
| `bash` không được nhận diện trong PowerShell | Dùng lệnh Compose theo [bảng chọn lệnh theo mode](operations.md#chọn-lệnh-khởi-động-theo-mode); hoặc mở Ubuntu WSL và chạy script trong checkout WSL |
| `bad interpreter`, `$'\r'`, lỗi shell trên WSL | Lưu `scripts/start-stack.sh` với line ending LF, gọi `bash scripts/start-stack.sh`; không dùng CRLF cho script Linux |
| Windows chặn `npm.ps1` | Dùng `npm.cmd ci`, `npm.cmd start`, `npm.cmd test`, `npm.cmd run ...` |
| Bind mount bị từ chối | Kiểm tra Docker Desktop file sharing và quyền đọc thư mục `data`; không chmod 777 |
| `Exited (0)` ở các job init | Bình thường. Với GIS, kiểm tra thêm `vnPolygon.status` trong health |
| API chưa ready, import lâu hoặc OOM | Theo dõi log Nominatim, dung lượng SSD và RAM VM Docker/WSL; giảm bộ nhớ Postgres theo [phần chuẩn bị](installation.md#chuẩn-bị-môi-trường) |
| Cổng 3000 đã dùng | Đổi `DEMO_PORT` trong `.env`, chạy lại Compose up và đổi URL API/batch; Node host dùng `PORT` |
| Sửa `.env` nhưng API vẫn mode cũ | Kiểm tra override shell; dùng Compose up tạo lại demo thay vì restart |
| HTTPS/certificate hoặc tải dữ liệu lỗi | Cấu hình proxy/CA theo tổ chức cho host và Docker build/runtime; không tắt xác minh TLS |

## Sửa lỗi Bash `set: pipefail: invalid option name` trên Windows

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

Cách khác trên mọi OS: trong VS Code đổi **CRLF → LF** ở thanh trạng thái và lưu **UTF-8 không BOM**. Không bỏ `pipefail` để che lỗi xuống dòng. Nếu chưa cần Bash, giữ mode trong `.env` và dùng các lệnh Compose một dòng theo [bảng chọn lệnh theo mode](operations.md#chọn-lệnh-khởi-động-theo-mode) bằng PowerShell.
