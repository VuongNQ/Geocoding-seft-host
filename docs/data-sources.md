# Nguồn dữ liệu

| Nguồn | Vai trò | Nơi lưu |
|---|---|---|
| OSM / Nominatim | Nguồn duy nhất của tọa độ trả về | Database `nominatim` |
| [Catalog hành chính](#nguồn-chuyển-đổi-hành-chính-việt-nam) | Đổi tỉnh, huyện, xã cũ ↔ mới | Database `geodata`, schema `admin` |
| [GIS Việt Nam](#đối-chiếu-polygon-việt-nam) | Kiểm tra tọa độ có nằm trong xã; bổ sung tỉnh cho xã thiếu tỉnh trong OSM | Database `geodata`, schema `vn_polygon` |
| [GeoNames](#đối-chiếu-địa-danh-với-geonames) | Đối chiếu địa danh, không đổi kết quả | Database `geodata`, schema `geonames` |
| [Who’s On First](#whos-on-first-wof--việt-nam) | Đối chiếu địa danh và ranh giới, không đổi kết quả | Database `geodata`, schema `wof` |

Hai database nằm trên cùng server PostgreSQL. Mỗi lần import chạy trong một transaction: dữ liệu mới chỉ thay bản cũ sau khi kiểm tra xong, lỗi giữa chừng thì bản cũ giữ nguyên. API chỉ mở các nguồn lúc khởi động, nên restart `demo` sau mỗi lần import.

Lệnh cập nhật từng nguồn: [operations.md](operations.md#cập-nhật-dữ-liệu).

Cách đọc file nguồn và ghi vào từng bảng: [Cách đọc và ghi vào database `geodata`](#cách-đọc-và-ghi-vào-database-geodata).

Các lệnh `npm run sync:*` chạy trên host cần `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, và `PGDATABASE` nếu không dùng `geodata`. `nominatim-db` không publish port ra host, nên với nó hãy dùng các job Docker.

## Nguồn chuyển đổi hành chính Việt Nam

Catalog tham khảo được pin tại [HuyChuong/vietnam-administrative-units, revision 17bc7dd](https://github.com/HuyChuong/vietnam-administrative-units/tree/17bc7dd44aa71b1aff671664c6ccb2bd21ed5e32), attribution Địa Chỉ Việt ([dữ liệu mở](https://diachiviet.com/du-lieu-mo/), CC BY 4.0). Hai CSV có 3.321 xã/phường/đặc khu hiện tại, 34 tỉnh/thành và 10.618 quan hệ cũ–mới. Đếm quan hệ không phải đếm số đơn vị cũ riêng biệt; có dòng thiếu mã cũ, chia tách và quan hệ trung gian. Đây là nguồn cộng đồng, cần đối chiếu với Nghị quyết 202/2025/QH15, các nghị quyết sắp xếp cấp xã và Quyết định 19/2025/QĐ-TTg trước khi dùng như dữ liệu pháp lý. Không tuyên bố bao phủ lịch sử mọi năm.

`admin-init` đọc hai CSV có sẵn trong repo ở [sources/admin/](../sources/admin/), không tải từ mạng, và kiểm tra checksum, số dòng và quan hệ trước khi thay dữ liệu. Lần sau reuse snapshot. Import thủ công:

```sh
docker compose run --rm --build --no-deps admin-init --force
docker compose restart demo
# Hoặc dùng Node 24 trên host
npm run sync:admin
```

## Đối chiếu polygon Việt Nam

DRS dùng [Vietnamese Provinces Database GIS v5.2.0](https://github.com/thanglequoc/vietnamese-provinces-database/releases/tag/v5.2.0) để kiểm tra tọa độ có nằm trong xã theo địa chỉ hay không. Nguồn này bổ sung cho WOF, GeoNames và Admin Resolver. Chỉ mục hiện hành có 34 tỉnh/thành và 3.321 đơn vị cấp xã. Mốc danh mục là 20/09/2026. Mốc này không xác nhận ngày đo thực địa của từng đường biên.

### Bật trên máy đang chạy

Giữ nguyên mật khẩu, cấu hình Nominatim, parser, WOF và các volume. Docker mặc định bật `VN_POLYGON_MODE=apply`. File `.env` đang có `VN_POLYGON_MODE=observe` vẫn giữ `observe`, cần tự đổi. Để so sánh mã cấp xã, dùng `ADMIN_RESOLVER_MODE=observe` hoặc giữ `apply` nếu đang dùng. Với `legacy` hoặc `off`, GIS vẫn tìm được vùng chứa điểm nhưng thiếu mã kỳ vọng để kết luận khớp. Để tắt riêng GIS, đặt `VN_POLYGON_MODE=off`.

| Chế độ | Tác dụng |
|---|---|
| `off` | Không đối chiếu |
| `observe` | Chỉ ghi `vnPolygon` vào response |
| `apply` | Như `observe`, thêm: ứng viên đề xuất có trạng thái `mismatch` chuyển sang `needs_review` với `reason=polygon_mismatch`. Chỉ có tác dụng khi `ADMIN_RESOLVER_MODE=apply`; với chế độ khác, GIS chạy như `observe` và health báo `vnPolygon.mode=observe` |

**Xã thiếu tỉnh trong OSM:** ở một số tỉnh (Khánh Hòa, Hưng Yên), xã trong Nominatim không gắn với tỉnh, nên câu tìm "xã, tỉnh" trả 0 kết quả; ở Tuyên Quang, tên tỉnh nằm sai trường. Khi `VN_POLYGON_MODE=apply` và `ADMIN_RESOLVER_MODE=apply`, service lấy tỉnh từ polygon chứa tọa độ. Nếu mọi câu tìm có tên tỉnh đều không khớp, service tìm lại không kèm tỉnh (`hypothesis=province_missing_in_osm`) và chỉ nhận kết quả đúng xã, đúng tỉnh. Test riêng: `node --test test/geocoding/missing-province.test.mjs`.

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

- Job `vn-polygon-init` dùng bản [ZIP gốc cố định](https://raw.githubusercontent.com/thanglequoc/vietnamese-provinces-database/62b1abdfe39625289c37a58ef6678e9db3d37f84/json/vn_provinces_wards_geojson.zip) khoảng 50 MB. Cần cho phép HTTPS đến `raw.githubusercontent.com`. Server cần chỗ trống cho cả bản cũ và bản mới khi đồng bộ lại.
- Job kiểm tra SHA-256 của ZIP, đọc từng GeoJSON, kiểm tra vòng khép kín, tọa độ, diện tích khác 0 và danh sách cặp mã tỉnh/xã đối chiếu với `xa.csv` ở revision `17bc7dd`. Sau khi kiểm tra xong, job mới thay dữ liệu cũ.
- Khởi động tự động dùng lại chỉ mục hợp lệ. Khi cần tải mà [nguồn](configuration.md#nguồn-tải-dữ-liệu) không kết nối hoặc không đọc được, job dừng với mã lỗi và demo không khởi động; các lỗi khác (ví dụ sai SHA-256) chỉ được ghi log và demo vẫn chạy. Xem `docker compose logs vn-polygon-init` và health, vì `ready` của geocoder và trạng thái GIS độc lập. Cập nhật thủ công bằng `--force` trả mã lỗi khi thất bại và giữ bản cũ.
- Offline trên Docker, đặt ZIP nguyên bản vào `./data/vn_provinces_wards_geojson.zip` rồi đặt `VN_POLYGON_ZIP=/app/data/vn_provinces_wards_geojson.zip`. Có thể dùng `docker compose run --rm --build --no-deps vn-polygon-init --zip /app/data/vn_provinces_wards_geojson.zip`.
- Trên host có Node.js 24, chạy `npm ci`, export `VN_POLYGON_URL` (giá trị trong `.env.example`) rồi chạy `npm run sync:vn-polygon`. Có thể thêm `-- --force` hoặc `-- --zip data/vn_provinces_wards_geojson.zip`. Để kiểm thử thêm với ZIP thật, đặt `VN_POLYGON_TEST_ZIP` trỏ tới file ZIP trước khi chạy `npm test`. Bài kiểm thử dùng PostgreSQL chạy trong tiến trình test (PGlite).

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

## Đối chiếu địa danh với GeoNames

Job `geonames-init` lưu chỉ mục trong schema `geonames`; API chỉ đọc.

### Môi trường riêng cho đồng bộ GeoNames ngoài Docker (tùy chọn)

| Thành phần | Cấu hình |
|---|---|
| Host | macOS/Linux/Windows (PowerShell hoặc WSL), Git; Docker tùy chọn cho import trực tiếp bằng Node |
| Runtime trên host | Node.js >= 24, npm |
| Thư viện import | `adm-zip`, `pg` từ package-lock.json |
| API/UI trong Docker | Node.js 24 |
| Nominatim | `mediagis/nominatim:5.3` (image độc lập, đóng gói sẵn runtime nội bộ) |
| Batch CSV tùy chọn | `npm run batch` hoặc gọi REST API |
| Outbound HTTPS cho GeoNames | download.geonames.org, registry.npmjs.org khi npm ci |

Chạy tất cả các lệnh từ thư mục gốc của repo. Cấu hình file `.env` từ `.env.example` và đặt mật khẩu Nominatim riêng trước khi chạy Docker Compose lần đầu.

### Import GeoNames trên host (tùy chọn)

Thông thường Docker job `geonames-init` tự xử lý. Các lệnh dưới dành cho dev/benchmark ngoài Docker.

```sh
npm ci
export GEONAMES_URL=https://download.geonames.org/export/dump/VN.zip
npm run sync:geonames
```

Lệnh tải bản Việt Nam mới nhất từ GeoNames, giải nén VN.txt và thay dữ liệu trong schema `geonames`. Nếu đã có bản tải sẵn:

```sh
npm run sync:geonames -- --zip /path/to/VN.zip
```

Để giữ một snapshot thử nghiệm riêng, đặt `PGDATABASE` là tên khác; database đó được tạo tự động.

### Tích hợp Docker với chỉ mục đã tạo

Lần đầu cài bằng Docker, job geonames-init tự tạo index theo [quy trình cài mới](installation.md#cài-mới). Nếu tự nhập trên host hoặc refresh job Docker trong khi demo đang chạy, restart sau khi import:

```sh
docker compose restart demo
```

Kiểm tra `geonames.status` và `snapshot` trong health; `POST /api/geocode/raw` trả kết quả đối chiếu của từng địa chỉ. `unavailable` cho biết chưa đọc được chỉ mục; `disabled` cho biết đã tắt quan sát. Không cần dừng hay import lại Nominatim để cập nhật GeoNames.

Script đọc VN.txt, chọn lớp A (hành chính) và P (điểm dân cư), lưu ID, tên, bí danh, chuỗi địa bàn cha khi có, ngày trích xuất và SHA-256 của ZIP. Chỉ mục mới thay bản cũ sau khi import thành công. Có thể chạy lại theo lịch của host; repo chưa tự cài đặt lịch đồng bộ. Giữ bản ZIP/checksum để tái hiện benchmark. Nếu chạy fixture tại host sau import, GeoNames dùng dữ liệu thật nhưng tọa độ fixture vẫn giả lập.

**Luồng quan sát.** Sau khi chuẩn hóa, API tra lần lượt các thành phần phân cách bằng dấu phẩy, từ chi tiết tới địa bàn rộng hơn. Ở thành phần đầu tiên có kết quả, ứng dụng tìm cả tên và bí danh, xếp các gợi ý theo số tên đơn vị cha khớp ngữ cảnh rồi ưu tiên khớp có dấu. Giao diện cho xem tối đa 5 ứng viên cùng tổng số trùng tên. Trường matchedParents cho biết chính xác cấp cha nào khớp. Một tên duy nhất hoặc một tỉnh trùng tên chỉ là gợi ý. Các mã địa bàn cũ và mới đôi khi thiếu liên kết trong nguồn, khi đó giao diện hiển thị phần thông tin xác định được.

POST /api/geocode/raw bổ sung trường `geonames` gồm trạng thái, snapshot, từ khóa đã khớp, cờ `parentFallback`, tổng số và danh sách ứng viên. Các trạng thái gồm `found`, `ambiguous`, `no_match`, `unavailable` và `disabled`. Chỉ mục thiếu hoặc lỗi vẫn cho phép tra Nominatim. Để tắt quan sát, đặt biến môi trường `GEONAMES_MODE=off` cho Node hoặc đặt trong .env rồi tạo lại service demo bằng Compose.

**Đánh giá theo lô.** Chạy script batch trên cùng một CSV có nhãn xã/thôn. Các cột `geonames_term`, `geonames_status`, `geonames_total`, `geonames_parent_fallback`, `geonames_ids` và `geonames_snapshot` cho phép đếm tỷ lệ tìm được, tỷ lệ mơ hồ và đối chiếu thủ công top 5. Ghi riêng các dòng chỉ tìm được thành phần địa chỉ rộng hơn. Chế độ này thu thập bằng chứng để chọn quy tắc thử tiếp theo. Việc thay đổi thứ tự truy vấn hoặc đưa gợi ý vào viewbox cần một lượt đánh giá riêng trên tập có nhãn.

Nguồn tên, bí danh và mã địa danh: [GeoNames](https://www.geonames.org/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Chỉ mục được lọc theo quốc gia, loại đối tượng và chuẩn hóa tên từ [bản trích xuất chính thức](https://download.geonames.org/export/dump/).

## Who’s On First (WOF) — Việt Nam

Nguồn thứ ba của PoC là [Who’s On First administrative Vietnam](https://github.com/whosonfirst-data/whosonfirst-data-admin-vn), một gazetteer hành chính (không phải tile map hay cơ sở dữ liệu số nhà). Luồng Node.js: chuẩn hóa địa chỉ → Address Parser → GeoNames + WOF (đối chiếu địa danh) → Nominatim/OSM → ứng viên và JSON. WOF chỉ cung cấp bằng chứng, không lọc cứng, không chọn tọa độ thay Nominatim hoặc thay đổi routingEligible.

### Cài và cập nhật dữ liệu

Docker job `wof-init` tự đồng bộ với cấu hình `WOF_INCLUDE_BOUNDARIES`. Xem [lệnh cập nhật bằng Docker](operations.md#cập-nhật-dữ-liệu). Các lệnh bên dưới là tùy chọn ngoài Docker, cần Node.js >=24, outbound HTTPS tới github.com và codeload.github.com (thêm Git nếu `WOF_REPO_URL` là địa chỉ `.git`). Từ thư mục repo:

```sh
export WOF_REPO_URL=https://github.com/whosonfirst-data/whosonfirst-data-admin-vn/archive/refs/heads/master.zip
npm run sync:wof
# Nếu demo đang chạy:
docker compose restart demo
```

Lệnh tải ZIP dữ liệu Việt Nam từ repo chính thức (hoặc clone shallow nếu `WOF_REPO_URL` không kết thúc bằng `.zip`), đọc bản GeoJSON chính (bỏ file hình học alternate), import vào schema `wof` và thay bản cũ sau khi thành công. Với `WOF_INCLUDE_BOUNDARIES=false`, không lưu hình học; chỉ lưu ID, tên/bí danh, placetype, lifecycle, chuỗi cha, tọa độ đại diện, nguồn geometry, snapshot ngày import, Git revision (nếu biết) và SHA-256 dữ liệu đầu vào. ZIP được đọc trong bộ nhớ, không giải nén ra đĩa; bản clone nằm trong thư mục tạm và được xóa sau import. Có thể clone trước hoặc dùng bản export đã tải sẵn (thư mục chứa `data/`):

```sh
npm run sync:wof -- --source /path/to/whosonfirst-data-admin-vn
```

Lặp lại lệnh sync để cập nhật. Sau khi import thành công, chạy `docker compose restart demo` để dùng dữ liệu mới. `WOF_MODE=observe` mặc định; đặt `WOF_MODE=off` trong .env rồi tạo lại demo để tắt. Chỉ mục chưa có hoặc không đọc được trả unavailable, không ngăn Nominatim xử lý. Không xóa volume hay import lại OSM.

### Đánh giá

- API health có trường whosonfirst với status ready/unavailable/disabled và snapshot.
- JSON geocode có `whosonfirst`: term, parentFallback, total, candidates (tối đa 5), snapshot, license. Tìm từ địa danh chi tiết tới rộng hơn theo tên/bí danh, so khớp theo dấu và không dấu; xét từng hierarchy riêng biệt. UI hiển thị mã WOF, placetype, tên cha, độ khớp, lifecycle và tọa độ đại diện. Kết quả gốc vẫn trong JSON copy.
- Không sử dụng bản ghi deprecated/funky; giữ lịch sử/superseded ở dạng historical để đánh giá địa chỉ cũ, unknown nếu trạng thái không rõ. Cờ current chỉ phản ánh dữ liệu nguồn, không chứng minh địa giới hiện hành tại Việt Nam. Placetype WOF không đồng nghĩa cấp xã/huyện/phường trong hệ thống hành chính Việt Nam. Không tự gán tọa độ số nhà từ centroid.
- CSV batch có thêm wof_status, wof_total, wof_ids, wof_term, wof_parent_fallback, wof_snapshot. Đối chiếu top 5 với bộ nhãn địa chỉ DRS ẩn danh; GeoNames và WOF có thể dùng chung nguồn gốc dữ liệu nên không xem hai kết quả khớp là hai chứng cứ độc lập.
- Nguồn và giấy phép: [Who’s On First / LICENSE](https://github.com/whosonfirst-data/whosonfirst-data-admin-vn/blob/master/LICENSE.md), [nguồn thành phần](https://github.com/whosonfirst/whosonfirst-sources/blob/master/sources/README.md). Dữ liệu tổng hợp từ nhiều nguồn, có yêu cầu attribution khác nhau; giữ các attribution khi sử dụng/phân phối, bao gồm GeoNames và Yahoo! GeoPlanet khi áp dụng.

Vẫn cần đo thời gian import, dung lượng thực tế và độ phủ địa giới sau sáp nhập trên máy UAT; WOF không yêu cầu tăng RAM/SSD cố định cho tới khi đo.

### Kiểm tra ranh giới WOF (tùy chọn)

Mặc định Docker init bật boundary. Nếu cần refresh:

```sh
docker compose run --rm --no-deps -e WOF_INCLUDE_BOUNDARIES=true wof-init --force
docker compose restart demo
curl -sS http://127.0.0.1:3000/api/health
```

Import hình học Polygon/MultiPolygon làm tăng dung lượng và thời gian đồng bộ. Kiểm tra `whosonfirst.boundaries` trong health; index cũ không chứa geometry vẫn chạy bình thường. JSON `whosonfirst.pointChecks` ghi kết quả point-in-polygon của tối đa 3 ứng viên Nominatim đối với các địa danh WOF cùng ngữ cảnh. Ranh giới cũ, thiếu hoặc bất nhất chỉ là bằng chứng tham khảo; không xác minh ranh giới chính thức 2025 hoặc số nhà.

## Cách đọc và ghi vào database `geodata`

Phần này mô tả cách GeoNames, WOF và GIS Việt Nam đi từ file nguồn vào các bảng PostgreSQL.

### Khung ghi chung

Nếu dữ liệu đã có và hợp lệ, job init dùng lại, không tải. `--force` buộc nạp lại. Khi cần nạp, `publish()` trong [geodata-db.mjs](../scripts/geodata-db.mjs) chạy các bước sau trong một transaction:

1. Lấy advisory lock theo nguồn, để hai lần import cùng nguồn không chạy chồng nhau.
2. Tạo schema tạm `<tên>_next`, tạo bảng và insert dữ liệu.
3. Kiểm tra các khóa ngoại đang hoãn, rồi chạy `ANALYZE`.
4. Xóa schema cũ và đổi tên schema tạm thành schema chính.

Bảng `place` và `alias` được insert theo lô bằng `INSERT ... SELECT * FROM unnest(...)`, tối đa 1.000 dòng mỗi lô. Ranh giới được insert từng dòng.

Mỗi schema có bảng `snapshot` ghi ngày và SHA-256 của dữ liệu. API đọc bảng này lúc khởi động để biết nguồn đã sẵn sàng chưa.

**Bảng `alias`** (GeoNames và WOF) dùng để tra tên. Mỗi tên được lưu thành hai dạng, đều viết thường và bỏ tiền tố như "phường", "quận": `exact` giữ dấu, `folded` bỏ dấu. Ví dụ "Phường Bến Nghé" thành `bến nghé` và `ben nghe`.

**Hình học** (WOF và GIS) lưu dạng JSON text kèm bbox, không dùng kiểu PostGIS. Khi geocode, bbox lọc trước, sau đó code TypeScript tính điểm nằm trong hay ngoài.

### GeoNames → schema `geonames`

Code: [import-geonames.mjs](../scripts/import-geonames.mjs). Script mở ZIP trong RAM, đọc `VN.txt` và tách cột theo tab. Một dòng không đủ 19 cột làm dừng import. Chỉ giữ bản ghi có mã quốc gia `VN` (cột 8) thuộc nhóm hành chính `A` hoặc khu dân cư `P` (cột 6).

| Cột nguồn (tính từ 0) | Ghi vào |
|---|---|
| 0: ID | `place.id` |
| 1: tên | `place.name`, `alias` |
| 2, 3: tên ASCII, các tên khác | `alias` |
| 7: feature code (`ADM1`, `PPL`...) | `place.code` |
| 10–13: mã ADM1–4 | Đổi thành tên đơn vị cha, ghi vào `place.parents` (JSON) |

Nếu một mã ADM ứng với nhiều tên, script bỏ qua cấp cha đó. Tọa độ GeoNames không được lưu.

### WOF → schema `wof`

Code: [import-whosonfirst.mjs](../scripts/import-whosonfirst.mjs). Script duyệt thư mục `data/`, chỉ lấy file `<số>.geojson` và parse từng file. Ranh giới được insert ngay khi đọc. Tên và cây cha giữ trong RAM đến khi đọc hết, vì phải có đủ ID mới tra được tên đơn vị cha.

| Thuộc tính nguồn | Ghi vào |
|---|---|
| `wof:id`, `wof:name`, `wof:placetype` | `place.id`, `name`, `placetype` |
| `mz:is_current`, `edtf:cessation`, `wof:superseded_by`... | `place.lifecycle`: `current`, `historical` hoặc `unknown` |
| `wof:hierarchy`, nếu không có thì `wof:parent_id` | `place.hierarchies` (JSON) |
| `lbl:*`, rồi `geom:*`, rồi geometry dạng Point | `place.lat`, `lon`, `coordinate_kind` (lấy cặp hợp lệ đầu tiên) |
| `src:geom` | `place.geometry_source` |
| `wof:name`, `wof:shortname`, `wof:alias`, `name:*` | `alias` |
| `geometry` (Polygon/MultiPolygon) của địa danh hành chính | `boundary`: bbox và hình học |

Ranh giới không hợp lệ bị bỏ qua và đếm vào `boundarySkipped`; địa danh vẫn được giữ. Bảng `boundary` để trống khi `WOF_INCLUDE_BOUNDARIES=false`.

### GIS Việt Nam → schema `vn_polygon`

Code: [import-vn-polygon.mjs](../scripts/import-vn-polygon.mjs). Script kiểm tra SHA-256 của ZIP trước, rồi giải nén từng file trong RAM. Đường dẫn trong ZIP cho biết mã tỉnh và mã xã:

```text
geojson/<mã tỉnh>_<tên>/<mã tỉnh>_<tên>.geojson        tỉnh
geojson/<mã tỉnh>_<tên>/wards/<mã xã>_<tên>.geojson    xã
```

| Nguồn | Ghi vào `area` |
|---|---|
| Mã trong tên file, phải khớp `feature.id` và `properties.code` | `code` |
| `properties.fullName` | `name` |
| Mã tỉnh trong đường dẫn | `province_code` (khóa ngoại trỏ về `area.code`) |
| `geometry` | `min_lon`, `min_lat`, `max_lon`, `max_lat`, `geometry` |

Khác với WOF, một file sai làm hủy toàn bộ import. Sau khi insert, script đối chiếu số tỉnh, số xã và mã băm danh sách mã với danh mục hành chính của DRS.

Vì SHA-256 được pin, `VN_POLYGON_URL` chỉ có thể trỏ tới bản sao của đúng file v5.2.0. Để lên phiên bản mới, sửa hằng số `GIS` trong [vn-polygon.ts](../src/modules/geodata/vn-polygon.ts), và `catalogDigest` trong script import nếu danh sách mã xã thay đổi.
