# Cấu hình

Bảng đầy đủ các biến trong `.env`, cấu hình khuyến nghị và cách cache hoạt động.

## Danh sách biến

Các biến dưới đây nằm trong `.env.example`. Tạo hoặc bổ sung vào `.env`, không ghi đè mật khẩu và cấu hình DB hiện tại. Cột Mặc định là giá trị khi không đặt biến; `.env.example` có thể đặt khác. Chạy `bash scripts/start-stack.sh` trên macOS/Linux/WSL sau mỗi lần đổi cấu hình; Windows PowerShell dùng [bảng chọn lệnh theo mode](operations.md#chọn-lệnh-khởi-động-theo-mode). Script chọn đúng container Nominatim, dừng container không dùng (không xóa volume), và để các job init bỏ qua nguồn đã tắt. Không dùng lệnh Compose up toàn stack không chỉ định service khi muốn tắt Nominatim. Khi chỉ cần chuyển đổi địa chỉ, có thể chạy demo với geocoder off và parser rules.

| Biến | Mặc định | Giá trị / tác dụng |
|---|---|---|
| `GEOCODER_MODE` | nominatim (Docker), fixture (host) | nominatim = OSM thật; off = không gọi Nominatim; fixture = test giả lập |
| `GEONAMES_MODE` | observe | off / observe |
| `WOF_MODE` | observe | off / observe |
| `WOF_INCLUDE_BOUNDARIES` | true | true / false, điều khiển import geometry WOF |
| `WOF_POINT_CHECK_MODE` | observe | off / observe, điều khiển kiểm tra điểm với boundary WOF; cần WOF đang bật |
| `VN_POLYGON_MODE` | apply | off / observe / apply, kiểm tra polygon sau khi chọn ứng viên, độc lập với WOF; apply chuyển đề xuất lệch xã sang needs_review khi `ADMIN_RESOLVER_MODE=apply` |
| `VN_POLYGON_ZIP` | trống | Đường dẫn ZIP gốc trong container khi chạy offline, ví dụ `/app/data/vn_provinces_wards_geojson.zip` |
| `REVERSE_VALIDATION_MODE` | off | off / observe, cần Nominatim để reverse thật |
| `ADMIN_RESOLVER_MODE` | legacy | off = bỏ mapping; legacy = mapping hardcode cũ; observe = trả đối chiếu catalog nhưng giữ query cũ; apply = dùng mapping chính xác và mở rộng truy vấn có kiểm soát cho quan hệ chưa chắc chắn (không tự chọn mapping) |
| `ADMIN_BOUNDARY_MODE` | off | off / observe / apply, chỉ áp dụng kết quả GIS khi resolver apply |
| `ADMIN_BOUNDARY_FILE` | /app/data/admin-boundaries.geojson | file boundary tùy chọn do đơn vị vận hành cung cấp |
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
| `GEOCODE_API_KEY` | trống | Khóa dùng chung, tối thiểu 24 ký tự. Khi đặt, `/api/geocode`, `/api/geocode/raw`, `/api/geocode/compact` và `/api/address/convert` yêu cầu header `X-API-Key`, sai hoặc thiếu trả 401. `npm run batch` và `benchmark:geocode` đọc cùng biến này từ shell. Bắt buộc đặt trước khi cho máy khác truy cập API |
| `GEOCODE_MAX_CONCURRENT` | 4 | Số địa chỉ xử lý cùng lúc, 1–32. Tăng thì phải đo lại tải Nominatim |
| `GEOCODE_MAX_QUEUE` | 16 | Số request được chờ khi đã đủ lượt xử lý, 0–256; 0 = không cho chờ. Khi vượt quá, `/api/geocode/raw` và `/api/geocode/compact` trả 429 kèm `Retry-After`, còn `/api/geocode` trả 200 với `GEOCODING_UNAVAILABLE` và `error_message` là `busy` |
| `GEOCODE_QUEUE_TIMEOUT_MS` | 5000 | Thời gian chờ tối đa trong hàng đợi, 1–30000 ms; quá hạn thì trả lỗi như khi vượt `GEOCODE_MAX_QUEUE` |
| `POSTGRES_SHARED_BUFFERS`, `POSTGRES_MAINTENANCE_WORK_MEM`, `POSTGRES_EFFECTIVE_CACHE_SIZE` | 2GB, 1GB, 8GB | Bộ nhớ của `nominatim-db`, xem [phần chuẩn bị](installation.md#chuẩn-bị-môi-trường) |
| `ADDRESS_DEDUP_MODE` | exact (Docker), off (host) | off / exact, gộp request đồng thời trùng chính xác và hỗ trợ batch |
| `GEOCODE_CACHE_MODE` | off (`.env.example`: read_write) | off / read_only / read_write; chỉ hoạt động khi đã biết phiên bản dữ liệu OSM |
| `GEOCODE_CACHE_TTL_SECONDS` | 86400 | TTL kết quả dương, 1–31536000 giây |
| `GEOCODE_CACHE_NEGATIVE_TTL_SECONDS` | 900 | TTL no-match/kết quả chưa xác định, 1–86400 giây |
| `GEOCODE_CACHE_MAX_MEMORY` | 256mb | `maxmemory` của Redis trong Compose, gồm cả response và search; khi đầy, Redis loại bản ghi lâu không dùng nhất |
| `REDIS_URL` | redis://redis:6379 (Docker), redis://127.0.0.1:6379 (host) | `redis://` hoặc `rediss://`; chỉ đổi khi dùng Redis khác. Khi đó `GEOCODE_CACHE_MAX_MEMORY` không có tác dụng, tự cấu hình `maxmemory` và policy bên Redis đó |
| `REDIS_IMAGE` | redis:7-alpine | image Redis |
| `GEOCODE_SOURCE_VERSION` | vietnam-v1 | Nhãn **ban đầu** của dữ liệu OSM, một phần của khóa cache. Chỉ dùng khi database `geodata` chưa có nhãn; sau đó [đổi trong database](operations.md#đổi-nhãn-dữ-liệu-osm), sửa biến này không có tác dụng |
| `NOMINATIM_DB_PASSWORD` | trống | mật khẩu của `NOMINATIM_DB_USER`; bắt buộc, trừ khi không chạy Nominatim và `geodata` nằm ở server riêng. `nominatim-db` chỉ đọc biến này lúc tạo volume, đổi sau đó phải `ALTER ROLE` trong database. Tên cũ `NOMINATIM_PASSWORD` vẫn được nhận khi biến này trống |
| `NOMINATIM_DB_HOST`, `NOMINATIM_DB_PORT` | nominatim-db, 5432 | PostgreSQL chứa database `nominatim`; đổi khi dùng [server riêng](operations.md#dùng-server-postgresql-khác) |
| `NOMINATIM_DB_USER` | nominatim | User của database; cần [quyền tạo database và extension, hoặc database đã chuẩn bị sẵn](operations.md#dùng-server-postgresql-khác) |
| `NOMINATIM_DB_SSLMODE` | prefer | `sslmode` của libpq; server ngoài nên dùng `require` trở lên. Với `prefer`, Nominatim thử TLS trước |
| `GEODATA_DB_HOST`, `GEODATA_DB_PORT` | theo `NOMINATIM_DB_HOST`, `NOMINATIM_DB_PORT` | PostgreSQL chứa database của Geocoding API; đổi khi dùng [server riêng cho geodata](operations.md#dùng-server-riêng-cho-geodata) |
| `GEODATA_DB_USER`, `GEODATA_DB_PASSWORD` | theo `NOMINATIM_DB_USER`, `NOMINATIM_DB_PASSWORD` | Chỉ cần quyền trên database `geodata`, không cần extension |
| `GEODATA_DB_PUBLISHED_PORT` | 5433 | Cổng loopback trên host của container `geodata-db`; các container vẫn dùng `GEODATA_DB_PORT` |
| `GEODATA_DB_IMAGE` | postgres:19-bookworm | Image của container `geodata-db`, phải là PostgreSQL 19 (volume gắn theo major version); chỉ dùng khi [`GEODATA_DB_HOST=geodata-db`](operations.md#container-riêng-cho-geodata) |
| `GEODATA_DB_SSLMODE` | theo `NOMINATIM_DB_SSLMODE` | Với `prefer`, `demo` và job init kết nối **không** TLS; server ngoài nên dùng `require` trở lên |
| `GEODATA_DB_NAME` | geodata | Database của GeoNames, WOF, GIS, catalog hành chính và lựa chọn xác nhận; tự tạo khi chưa có |
| `NOMINATIM_IMAGE` | mediagis/nominatim:5.3 | image provider |
| `PBF_URL` | Vietnam latest Geofabrik | URL hoặc [file](#nguồn-tải-dữ-liệu) OSM cho lần import đầu |
| `REPLICATION_URL` | Vietnam updates Geofabrik | URL cập nhật OSM, phải cùng vùng với `PBF_URL` |
| `GEONAMES_URL` | `VN.zip` của GeoNames | URL hoặc [file](#nguồn-tải-dữ-liệu) ZIP của `geonames-init` |
| `WOF_REPO_URL` | ZIP nhánh `master` của whosonfirst-data-admin-vn trên GitHub | URL hoặc [file](#nguồn-tải-dữ-liệu) ZIP của `wof-init` (kết thúc bằng `.zip`). URL khác được xem là Git repo và clone bằng Git; đường dẫn khác là thư mục chứa `data/` |
| `VN_POLYGON_URL` | ZIP GIS v5.2.0 trên GitHub | URL hoặc [file](#nguồn-tải-dữ-liệu) ZIP của `vn-polygon-init`; bị bỏ qua khi có `VN_POLYGON_ZIP`. File phải đúng SHA-256 đã pin |
| `UPDATE_MODE` | none | chế độ replication Nominatim |
| `DEMO_PORT` | 3000 | cổng loopback host |

Các biến URL tải dữ liệu dùng để trỏ sang mirror nội bộ; để trống thì Compose dùng địa chỉ mặc định trong `compose.yaml`. Script không chứa URL nào: khi chạy `npm run sync:*` trên host mà không dùng file offline, phải tự export biến tương ứng, giá trị lấy trong `.env.example`. Không đặt user hoặc mật khẩu trong URL vì có thể lộ trong log. Đổi URL không tự import lại dữ liệu đã có: với ba nguồn GeoNames, WOF và GIS, chạy lại job kèm `--force`.

### Nguồn tải dữ liệu

`PBF_URL`, `GEONAMES_URL`, `WOF_REPO_URL` và `VN_POLYGON_URL` nhận một trong hai dạng:

- URL tuyệt đối: `https://mirror.example/VN.zip`.
- Đường dẫn file: tuyệt đối, hoặc tương đối so với thư mục dự án (`./data/VN.zip`), không phụ thuộc thư mục đang đứng. Với Docker, thư mục dự án là `/app` và chỉ `./data` được mount, nên đặt file trong `./data`; đường dẫn tuyệt đối là đường dẫn trong container (`/app/data/VN.zip`).

Địa chỉ thiếu `https://` (`mirror.example/VN.zip`) được hiểu là đường dẫn file. Khi cần tải mà không kết nối hoặc không đọc được, job dừng với exit code 1 và log nêu tên biến cùng lý do. `demo` chờ các job init nên cũng không khởi động, kể cả với `VN_POLYGON_URL`; nếu chưa cần GIS, đặt `VN_POLYGON_MODE=off`. Dữ liệu đã import trước đó được dùng lại, không tải lại.

Biến runtime được Compose đặt sẵn: `NOMINATIM_URL=http://nominatim:8080`, `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `PGDATABASE` (lấy từ `GEODATA_DB_*`, biến nào trống thì lấy từ `NOMINATIM_*` tương ứng). Khi chạy Node trực tiếp trên host, tự export các biến tương ứng (không có `PGHOST` thì bốn nguồn trên báo unavailable; cache Redis tại `REDIS_URL`; PORT và HOST mặc định 3000 và 127.0.0.1).

## Cấu hình PoC khuyến nghị

Giai đoạn đo chất lượng đối chứng, tắt [ba nâng cấp P1–P3](geocoding.md#ba-nâng-cấp-truy-vấn-p1p3) và chưa thay đổi query theo catalog:

```dotenv
ADMIN_RESOLVER_MODE=observe
ADMIN_BOUNDARY_MODE=off
VN_NORMALIZATION_MODE=off
CONTEXT_SEARCH_MODE=off
RURAL_SEARCH_MODE=off
ADDRESS_DEDUP_MODE=exact
GEOCODE_CACHE_MODE=off
```

Giai đoạn tối ưu sau khi nghiệm thu:

```dotenv
ADMIN_RESOLVER_MODE=apply
ADMIN_BOUNDARY_MODE=off
VN_NORMALIZATION_MODE=apply
CONTEXT_SEARCH_MODE=apply
RURAL_SEARCH_MODE=apply
ADDRESS_DEDUP_MODE=exact
GEOCODE_CACHE_MODE=read_write
GEOCODE_CACHE_TTL_SECONDS=86400
GEOCODE_CACHE_NEGATIVE_TTL_SECONDS=900
GEOCODE_CACHE_MAX_MEMORY=256mb
```

## Cache Redis

Cache nằm trong Redis, tách riêng khỏi DB nguồn, dùng chung được giữa nhiều instance demo. Redis lưu snapshot vào volume `redis-cache` khi dừng bình thường và mỗi 300 giây nếu có thay đổi; nếu bị kill đột ngột có thể mất phần ghi gần nhất. Redis lỗi không làm hỏng geocoding: request bỏ qua cache, `cache.status` trong health là `unavailable` và tự kết nối lại. Redis treo làm mỗi lượt đọc chờ tối đa 500 ms, sau đó cache tạm bỏ qua 5 giây. Cache có hai tầng: response địa chỉ đầy đủ (tránh parser và geocoder) và search query (tái sử dụng truy vấn giống nhau giữa các biến thể, kể cả cũ/mới). Không merge số nhà, hẻm, tên đường hay địa bàn khác nhau bằng fuzzy matching. Không cache lỗi kết nối hoặc toàn bộ response chưa hoàn chỉnh. Namespace phụ thuộc provider/snapshot/parser, modes (bao gồm ba mode nâng cấp), phiên bản thuật toán và metadata nguồn; namespace bao gồm phiên bản Rules Parser. Phiên bản dữ liệu OSM trong khóa cache gồm nhãn trong bảng `settings.app` và `dataUpdated` của Nominatim; API đọc lại cả hai mỗi 60 giây, nên import hoặc cập nhật OSM tự làm mới cache. Chưa biết đủ cả hai thì `cache.status` là `version_missing`. Khi Nominatim tắt hoặc chưa trả lời, API dùng ngày gần nhất đã lưu trong database. Cache off không kết nối Redis; read_only chỉ đọc; cache miss ở geocoder off trả HTTP 503, API chuyển địa chỉ vẫn hoạt động.

Cache có địa chỉ dân sự và kết quả địa lý: chỉ dùng nội bộ, phân quyền volume, TTL phù hợp, backup được kiểm soát và không đưa cache vào Git. Redis của Compose không đặt mật khẩu và chỉ mở trong mạng Compose, không publish port 6379. Khi cần xóa cache, chạy `docker compose exec redis redis-cli FLUSHDB`; không xóa volume `nominatim-db`. Redis tự xóa bản ghi hết TTL.

Nâng cấp từ bản dùng cache SQLite: cache cũ không được chuyển sang, Redis bắt đầu trống. `GEOCODE_CACHE_DB` và `GEOCODE_CACHE_MAX_ENTRIES` không còn tác dụng, có thể bỏ khỏi `.env`. Volume `geocode-cache` không còn được dùng. Nếu từng bật `ADDRESS_CONFIRMATION_MODE=apply`, file `address-confirmations.sqlite` trong đó chứa lựa chọn đã lưu và **không** được tự chuyển sang PostgreSQL: giữ volume cho tới khi đã chuyển hoặc xác nhận lại.

## Bật Reverse Validation

Đặt `REVERSE_VALIDATION_MODE=observe` trong `.env`. Nominatim vẫn đang chạy:

```sh
docker compose up -d --no-deps demo
```

Không cần build image nếu chỉ đổi biến môi trường. Reverse chỉ cung cấp bằng chứng tham khảo và có thể tăng latency. Tắt lại bằng `off` rồi tạo lại demo tương tự.
