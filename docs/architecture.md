# Kiến trúc

Sơ đồ các container nằm ở [README](../README.md#kiến-trúc). Trang này mô tả một request đi qua những gì và mã nguồn nằm ở đâu.

## Luồng xử lý một địa chỉ

```mermaid
flowchart TD
  request["POST /api/geocode, /compact hoặc /raw"] --> check["Kiểm tra API key, JSON, địa chỉ"]
  check --> queue["Gộp request trùng, hàng đợi"]
  queue --> hit{"Có trong cache?"}
  hit -->|có| response["Response theo từng endpoint"]
  hit -->|không| parse["Chuẩn hóa, phân tích địa chỉ"]
  parse --> admin["Đổi địa giới cũ sang mới"]
  admin --> plan["Lập danh sách truy vấn"]
  plan --> search["Tìm trên Nominatim, lần lượt từng truy vấn"]
  search --> score["Chấm điểm, chọn đề xuất"]
  score --> gis["Đối chiếu ranh giới xã"]
  gis --> save["Ghi cache nếu tra cứu hoàn tất"]
  save --> response
```

| Bước | Việc làm | Mã nguồn |
|---|---|---|
| Nhận request | Kiểm tra API key, JSON, độ dài địa chỉ | [api.ts](../src/api.ts), [json-route.ts](../src/modules/http/json-route.ts), [handlers.ts](../src/handlers.ts) |
| Hàng đợi | Gộp request cùng địa chỉ; mặc định 4 địa chỉ chạy cùng lúc, 16 chờ | [geocode-cache.ts](../src/modules/cache/geocode-cache.ts) |
| Phân tích | Tách số nhà, hẻm, đường, thôn, xã, huyện, tỉnh | [address/](../src/modules/address/) |
| Đổi địa giới | Tra catalog cũ–mới. Quan hệ chưa chắc chắn chỉ dùng để mở rộng truy vấn | [admin-resolver.ts](../src/modules/administrative/admin-resolver.ts) |
| Lập truy vấn | Từ chi tiết tới rộng, tối đa 12 biến thể | [query-planner.ts](../src/modules/geocoding/query-planner.ts) |
| Tìm kiếm | Tối đa 8 giây mỗi truy vấn, 22 giây mỗi địa chỉ | [geocode.ts](../src/modules/geocoding/geocode.ts), [provider.ts](../src/modules/geocoding/provider.ts) |
| Bổ sung tỉnh | Xử lý xã thiếu tỉnh trong OSM; tìm lại không kèm tỉnh khi mọi truy vấn đều không khớp | [missing-province.ts](../src/modules/geocoding/missing-province.ts) |
| Chấm điểm | So ứng viên với từng thành phần của địa chỉ, áp dụng ngưỡng | [candidate-validation.ts](../src/modules/geocoding/candidate-validation.ts), [confidence-scoring.ts](../src/modules/geocoding/confidence-scoring.ts) |
| Đối chiếu | Đề xuất nằm ngoài xã bị chuyển sang `needs_review`. GeoNames và WOF chỉ ghi thêm bằng chứng | [geodata/](../src/modules/geodata/) |
| Trả kết quả | `/geocode` theo contract của 101; `/compact` rút gọn; `/raw` đầy đủ | [geocode-item.ts](../src/modules/geocoding/geocode-item.ts), [geocode-compact.ts](../src/modules/geocoding/geocode-compact.ts) |

Quy tắc chi tiết của từng bước: [geocoding.md](geocoding.md). Bổ sung tỉnh và loại đề xuất lệch xã cần `ADMIN_RESOLVER_MODE=apply` và `VN_POLYGON_MODE=apply`.

## Các nhánh kết quả của POST /api/geocode

Sơ đồ trên áp dụng chung cho ba endpoint. Sơ đồ dưới đây chỉ nói về `POST /api/geocode`: mỗi bước có thể dừng ở đâu và trả về gì.

```mermaid
flowchart TD
  subgraph http["1. Kiểm tra HTTP"]
    start["POST /api/geocode"] --> key{"API key đúng?"}
    key -->|có| json{"Content-Type là JSON?"}
    json -->|có| slot{"Đang xử lý dưới 36 request JSON?"}
    slot -->|có| body{"Body tối đa 8 KB, đúng JSON?"}
    body -->|có| fields{"Các trường hợp lệ?"}
  end
  key -->|sai| e401["HTTP 401"]
  json -->|không| e415["HTTP 415"]
  slot -->|không| e429["HTTP 429, Retry-After: 2"]
  body -->|không| e413["HTTP 413 hoặc 422"]
  fields -->|không| e422["HTTP 422 kèm errors"]

  subgraph flow["2. Điều phối"]
    text{"address có chữ hoặc số?"} -->|có| queue["Gộp địa chỉ trùng, chờ tới lượt"]
    queue --> hit{"Có trong cache?"}
  end
  fields -->|có| text
  text -->|không| blank["NO_GEOCODE<br/>geocode = null"]
  queue -->|"hàng đợi đầy hoặc chờ quá 5 giây"| busy["GEOCODING_UNAVAILABLE<br/>error_message = busy"]

  subgraph find["3. Tìm tọa độ"]
    parse["Chuẩn hóa, tách địa chỉ"] --> plan["Đổi địa danh cũ sang mới, lập truy vấn"]
    plan --> search["Gọi Nominatim /search"]
    search --> match["Đối chiếu kết quả, thêm truy vấn vừa phát hiện"]
    match --> more{"Còn truy vấn cần chạy?"}
    more -->|còn| search
    more -->|không| score["Chấm điểm, chọn đề xuất"]
    score --> gis["Đối chiếu ranh giới xã, lệch thì rút đề xuất"]
    gis --> save["Ghi cache nếu tra cứu hoàn tất"]
  end
  hit -->|không| parse
  search -->|"lỗi ngay lần gọi đầu"| down["GEOCODING_UNAVAILABLE<br/>error_message = mã lỗi Nominatim"]

  subgraph decide["4. Quyết định kết quả"]
    complete{"Tra cứu hoàn tất?"} -->|có| verified{"Có đề xuất đã xác minh?"}
    verified -->|không| usable{"Có ứng viên tham khảo dùng được?"}
  end
  hit -->|có| complete
  save --> complete
  complete -->|không| partial["GEOCODING_UNAVAILABLE<br/>error_message = lý do dừng"]
  verified -->|có| exact["LOCATED<br/>gần đúng = false nếu khớp số nhà, true nếu thôn"]
  usable -->|có| approx["LOCATED<br/>gần đúng = true, có review_reason"]
  usable -->|không| none["NO_GEOCODE<br/>geocode.status = not_found"]

  classDef error stroke-dasharray: 5 4
  classDef located fill:#ffe600,stroke:#111,color:#111
  class e401,e415,e429,e413,e422 error
  class exact,approx located
```

Khung viền đứt là lỗi HTTP. `LOCATED`, `NO_GEOCODE` và `GEOCODING_UNAVAILABLE` đều trả HTTP 200, nên bên gọi phải đọc `data.status`. "Gần đúng" là trường `is_approximate_location`.

Các nhánh có thể xảy ra ở nhiều bước:

- **Quá 30 giây** kể từ khi bắt đầu điều phối: `GEOCODING_UNAVAILABLE`, `error_message` là `timeout`.
- **Client ngắt kết nối:** không trả response. Việc tra cứu chỉ bị hủy khi không còn request nào khác chờ cùng địa chỉ.
- **Lỗi ngoài dự kiến:** HTTP 500.

Các con số là mặc định. Giới hạn 36 gồm `GEOCODE_MAX_CONCURRENT` (4), `GEOCODE_MAX_QUEUE` (16) và 16 request dự phòng. Bước kiểm tra API key bị bỏ qua khi chưa đặt `GEOCODE_API_KEY`. Cache và gộp địa chỉ trùng tùy cấu hình, xem [configuration.md](configuration.md).

## Nguyên tắc

- **Tọa độ chỉ lấy từ Nominatim/OSM.** Các nguồn khác chỉ giúp lập truy vấn, bổ sung tên tỉnh hoặc đối chiếu.
- **Không đoán khi mơ hồ.** Xã cũ bị chia hoặc điểm không đủ ngưỡng thì trả `needs_review`. `POST /api/geocode` không có trạng thái này nên trả tọa độ với `is_approximate_location=true`.
- **Nguồn phụ lỗi thì vẫn chạy.** Thiếu GeoNames, WOF, GIS hoặc Redis không làm hỏng tra cứu; xem trạng thái ở `/api/health`. Riêng khi GIS đã nạp mà mất kết nối PostgreSQL, địa chỉ cần ranh giới để ra kết quả được coi là tra cứu dở dang.
- **Tra cứu dở dang không được coi là không tìm thấy.** Kết quả này không được lưu cache.

## Quan hệ với 101-hds-drs-map

`POST /api/geocode` nhận và trả dữ liệu giống một phần tử `items` trong API batch của 101, thêm `geocode` để lưu vào bảng `address_geocodes`. 102 không giữ hợp đồng hay danh sách khách hàng. Đổi contract thì phải sửa cả hai service, xem [api.md](api.md#api-tra-một-địa-chỉ-cho-drs-map--post-apigeocode).

## Cấu trúc thư mục

| Đường dẫn | Nội dung |
|---|---|
| `src/api.ts` | Khai báo route, khởi động HTTP server |
| `src/handlers.ts` | Việc của từng route: kiểm tra dữ liệu, gọi module, tạo response |
| `src/modules/address/` | Phân tích và chuẩn hóa địa chỉ Việt Nam, khóa địa chỉ |
| `src/modules/administrative/` | Chuyển đổi địa giới cũ và mới |
| `src/modules/database/` | Kết nối PostgreSQL tới database `geodata` |
| `src/modules/geodata/` | Đọc GeoNames, WOF, GIS Việt Nam, điểm địa chỉ cục bộ, hình học ranh giới |
| `src/modules/geocoding/` | Lập truy vấn, gọi Nominatim, kiểm tra và chấm điểm ứng viên, dạng kết quả rút gọn |
| `src/modules/cache/` | Cache Redis, gộp yêu cầu trùng và hàng đợi |
| `src/modules/confirmations/` | Lưu lựa chọn của người vận hành vào database `geodata` |
| `src/modules/auth/` | API key |
| `src/modules/http/` | Các bước chung của route JSON, gửi response và lỗi, header bảo mật, file của trang web |
| `src/modules/shared/` | Cấu hình và hàm dùng chung |
| `scripts/` | Lệnh import dữ liệu, batch, benchmark |
| `docs/` | Tài liệu chi tiết |
| `test/` | Toàn bộ test, chia thư mục theo module; `test/helpers/` chứa phần giả lập |

Mỗi module chỉ công khai những gì có trong `index.ts` của nó. `src/api.ts`, `src/handlers.ts`, các script và module khác import qua `index.ts`, không import file bên trong. Riêng test được import trực tiếp file cần kiểm thử.
