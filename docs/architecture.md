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
  gis --> goong{"Có đề xuất, hoặc GOONG_MODE=off?"}
  goong -->|không| ask["Hỏi Goong một lần, chấm điểm lại"]
  goong -->|có| save
  ask --> save["Ghi cache nếu tra cứu hoàn tất"]
  save --> response
```

| Bước | Việc làm | Mã nguồn |
|---|---|---|
| Nhận request | Kiểm tra API key, JSON, độ dài địa chỉ | [api.ts](../src/api.ts) |
| Hàng đợi | Gộp request cùng địa chỉ; mặc định 4 địa chỉ chạy cùng lúc, 16 chờ | [geocode-cache.ts](../src/modules/cache/geocode-cache.ts) |
| Phân tích | Tách số nhà, hẻm, đường, thôn, xã, huyện, tỉnh | [address/](../src/modules/address/) |
| Đổi địa giới | Tra catalog cũ–mới. Quan hệ chưa chắc chắn chỉ dùng để mở rộng truy vấn | [admin-resolver.ts](../src/modules/administrative/admin-resolver.ts) |
| Lập truy vấn | Từ chi tiết tới rộng, tối đa 12 biến thể | [query-planner.ts](../src/modules/geocoding/query-planner.ts) |
| Tìm kiếm | Tối đa 8 giây mỗi truy vấn, 22 giây mỗi địa chỉ | [geocode.ts](../src/modules/geocoding/geocode.ts), [provider.ts](../src/modules/geocoding/provider.ts) |
| Bổ sung tỉnh | Xử lý xã thiếu tỉnh trong OSM; tìm lại không kèm tỉnh khi mọi truy vấn đều không khớp | [missing-province.ts](../src/modules/geocoding/missing-province.ts) |
| Chấm điểm | So ứng viên với từng thành phần của địa chỉ, áp dụng ngưỡng | [candidate-validation.ts](../src/modules/geocoding/candidate-validation.ts), [confidence-scoring.ts](../src/modules/geocoding/confidence-scoring.ts) |
| Đối chiếu | Đề xuất nằm ngoài xã bị chuyển sang `needs_review`. GeoNames và WOF chỉ ghi thêm bằng chứng | [geodata/](../src/modules/geodata/) |
| Goong (tùy chọn) | Khi `GOONG_MODE=fallback` và OSM không có đề xuất | [goong/](../src/modules/goong/), [goong-candidates.ts](../src/modules/geocoding/goong-candidates.ts) |
| Trả kết quả | `/geocode` theo contract của 101; `/compact` rút gọn; `/raw` đầy đủ | [geocode-item.ts](../src/modules/geocoding/geocode-item.ts), [geocode-compact.ts](../src/modules/geocoding/geocode-compact.ts) |

Quy tắc chi tiết của từng bước: [geocoding.md](geocoding.md). Bổ sung tỉnh và loại đề xuất lệch xã cần `ADMIN_RESOLVER_MODE=apply` và `VN_POLYGON_MODE=apply`.

## Nguyên tắc

- **Tọa độ chỉ lấy từ Nominatim/OSM, và từ Goong khi `GOONG_MODE=fallback`.** Các nguồn khác chỉ giúp lập truy vấn, bổ sung tên tỉnh hoặc đối chiếu.
- **Không đoán khi mơ hồ.** Xã cũ bị chia hoặc điểm không đủ ngưỡng thì trả `needs_review`. `POST /api/geocode` không có trạng thái này nên trả tọa độ với `is_approximate_location=true`.
- **Nguồn phụ lỗi thì vẫn chạy.** Thiếu GeoNames, WOF, GIS hoặc Redis không làm hỏng tra cứu; xem trạng thái ở `/api/health`.
- **Tra cứu dở dang không được coi là không tìm thấy.** Kết quả này không được lưu cache.

## Quan hệ với 101-hds-drs-map

`POST /api/geocode` nhận và trả dữ liệu giống một phần tử `items` trong API batch của 101, thêm `geocode` để lưu vào bảng `address_geocodes`. 102 không giữ hợp đồng hay danh sách khách hàng. Đổi contract thì phải sửa cả hai service, xem [api.md](api.md#api-tra-một-địa-chỉ-cho-drs-map--post-apigeocode).

## Cấu trúc thư mục

| Đường dẫn | Nội dung |
|---|---|
| `src/api.ts` | File API duy nhất ở ngoài module: khai báo route, xác thực, khởi động HTTP server |
| `src/modules/address/` | Phân tích và chuẩn hóa địa chỉ Việt Nam, khóa địa chỉ |
| `src/modules/administrative/` | Chuyển đổi địa giới cũ và mới |
| `src/modules/geodata/` | Đọc GeoNames, WOF, GIS Việt Nam, điểm địa chỉ cục bộ, hình học ranh giới |
| `src/modules/goong/` | Gọi Goong Geocode V2: API key, giới hạn lượt gọi |
| `src/modules/geocoding/` | Lập truy vấn, gọi Nominatim, kiểm tra và chấm điểm ứng viên, dạng kết quả rút gọn |
| `src/modules/cache/` | Cache Redis, gộp yêu cầu trùng và hàng đợi |
| `src/modules/confirmations/` | Lưu lựa chọn của người vận hành |
| `src/modules/auth/` | API key |
| `src/modules/http/` | Đọc request, gửi response, header bảo mật |
| `src/modules/shared/` | Cấu hình và hàm dùng chung |
| `scripts/` | Lệnh import dữ liệu, batch, benchmark |
| `docs/` | Tài liệu chi tiết |
| `test/` | Toàn bộ test, chia thư mục theo module; `test/helpers/` chứa phần giả lập |

Mỗi module chỉ công khai những gì có trong `index.ts` của nó. `src/api.ts`, các script và module khác import qua `index.ts`, không import file bên trong. Riêng test được import trực tiếp file cần kiểm thử.
