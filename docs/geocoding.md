# Cách tra cứu và chấm điểm

Một địa chỉ đi qua các bước nào: xem [architecture.md](architecture.md#luồng-xử-lý-một-địa-chỉ). Trang này mô tả quy tắc của từng bước.

## Rules Parser tiếng Việt

Parser chạy trong Node.js, nhận diện số nhà, đường, hẻm và các cấp địa giới. Thành phần chưa đủ căn cứ được giữ trong `unclassified`. API trả `addressParser.mode=rules`; không cần sidecar.

Chạy benchmark có nhãn bằng `npm run benchmark:parser`. Có thể truyền file khác bằng `npm run benchmark:parser -- /path/to/labeled.json` với các phần tử `{address, expected}`. Kết quả gồm số trường khớp và P50/P95 thời gian parse.

## Nhận diện hẻm, truy vấn và đối chiếu

Ví dụ `53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh`: giữ nguyên số nhà `53/5A`; phân tích `hẻm 53` + số nhà còn lại `5A` là **giả thuyết**, không phải dữ liệu xác minh. Tên Phú Nhuận không có tiền tố vẫn mơ hồ giữa quận cũ và phường mới.

- Query planner giữ truy vấn gốc, thử địa giới mới khi đủ chuỗi hành chính, và tạo biến thể số nhà/hẻm/đường cùng ngữ cảnh; Structured Search dùng tham số riêng của Nominatim thay vì kết hợp với `q`. Khi gặp ứng viên có đường tương thích và địa bàn hợp lý, có thể thử thêm biến thể dùng tên phường từ ứng viên. Đây là giả thuyết, không tự đổi địa chỉ khách hàng.
- Ánh xạ cục bộ (chỉ dùng khi `ADMIN_RESOLVER_MODE=legacy`) theo Nghị quyết 1664 và 1685/NQ-UBTVQH15: giữ ba chuỗi cũ Bình Định → Gia Lai, thêm các phường cũ nguyên vẹn của Quận Phú Nhuận → Cầu Kiệu, Đức Nhuận, Phú Nhuận. Không chuyển toàn quận Phú Nhuận thành một phường; không ánh xạ phường cũ bị chia nếu thiếu dữ kiện. Chưa bao phủ cả nước.
- Mỗi lần tra thử tối đa 12 biến thể (cộng các truy vấn dự phòng không kèm tỉnh, xem [xã thiếu tỉnh trong OSM](data-sources.md#đối-chiếu-polygon-việt-nam)), tuần tự, giới hạn upstream khoảng 22 giây cho request geocode (bao gồm parser và thời gian trôi qua các bước local), mỗi HTTP Nominatim tối đa 8 giây. Nếu đã có phản hồi nhưng truy vấn sau lỗi/hết thời gian, JSON báo `searchStatus: partial`, không gợi ý tọa độ; lỗi upstream đầu tiên vẫn trả HTTP 503. Riêng API rút gọn trả 503 `search_incomplete` khi chưa có ứng viên nào.
- Xếp hạng theo bằng chứng số nhà, tên đường/hẻm, cấp đối tượng và hành chính. Các trường `houseMatches`, `streetMatches`, `alleyMatches`, `administrativeMatch`, `validation`, `objectLevel`, `matchLevel` giúp phân biệt số nhà với tòa nhà, hẻm, đường và địa bàn. Giữ raw response ở `attempts[].results`, tham số structured, lỗi từng lượt và trạng thái hoàn tất. Xem/copy toàn bộ JSON từ UI.
- Chỉ đề xuất ứng viên khi duy nhất có bằng chứng khớp yêu cầu và chuỗi hành chính; `routingEligible: false` vẫn bắt buộc. Ví dụ kết quả OSM "Chung cư Nhiêu Tứ 1, Hẻm 53 Nhiêu Tứ, Phường Cầu Kiệu" có thể hỗ trợ truy vấn hẻm/phường tiếp theo, nhưng không chứng minh tọa độ nhà 53/5A.

## Ba nâng cấp truy vấn (P1–P3)

- **P1:** chuẩn hóa `P.05` → `phường 5`, `Q.08` → `quận 8`, giữ nguyên số nhà/hẻm và bỏ dấu gạch đứng riêng. Catalog xác nhận tên cấp tỉnh, huyện và xã/phường nếu đủ chuỗi. Sai loại xã/phường/thị trấn nhưng trùng tên và cha hành chính là `ambiguous` với reason `historical_ward_type_mismatch`, không có convertedAddress. Không tự bịa mapping cho phường đã biến mất trước snapshot 2025-06-30; cần nguồn lịch sử bổ sung cho các trường hợp này.
- **P2:** `possible_admin_address` và `possible_admin_street` thử cả các đích chia tách khi có không quá 4 đích; `legacy_district_address/street` chỉ thử quận/huyện cũ đã được catalog nhận diện khi thiếu mapping phường. Mọi truy vấn mở rộng do quan hệ chưa chắc chắn đều gắn `reviewOnly: true`. Với catalog exact, dùng tên đường/alias do OSM trả (chỉ alias từ đối tượng đường và đủ chuỗi hành chính), hoặc `ward_biased_address/street` dùng viewbox mềm từ đối tượng boundary có tên phường và tỉnh khớp. Viewbox **không** phải kiểm tra polygon và không chứng minh vị trí nhà. GeoNames/WOF vẫn chỉ cung cấp quan sát, không chọn tọa độ.
- **P3:** `addressParser.localities` giữ tên và loại thôn/ấp/khóm/tổ/khu phố; thử `rural_locality`, `rural_locality_name`, `rural_street` và giả thuyết `rural_unlabeled_locality` có ngữ cảnh hành chính. Không suy diễn số tổ/khóm thành số nhà. Một điểm thôn phù hợp chỉ có thể là candidate cấp village nếu input thực sự chỉ yêu cầu thôn đó và đủ chuỗi hành chính; địa chỉ nhà, đường hoặc tổ nhỏ hơn vẫn cần review nếu chỉ tìm được điểm thôn.

Các mode độc lập: tắt P1 không tắt catalog gốc, tắt P2 không tắt các biến thể địa chỉ/hẻm/đường vốn có, tắt P3 không tắt parsing thôn/ấp cơ bản cũ. `ADMIN_RESOLVER_MODE=observe` không áp dụng mapping/giả thuyết catalog vào query; những cải thiện cú pháp và nông thôn độc lập vẫn có thể chạy nếu mode tương ứng bật. Ba mode mới xuất hiện trong `/api/health` và `queryFeatures` của geocode response. Giới hạn giữ nguyên tối đa 12 biến thể / 22 giây mỗi địa chỉ (8 giây mỗi search); ứng viên và các biến thể có thể bị bỏ qua do giới hạn hoặc sớm tìm đủ bằng chứng. `reviewOnly` và `routingEligible: false` bắt buộc giữ khi phía gọi xử lý kết quả.

## Dừng sớm và điểm số nhà nội bộ

Ứng viên được xếp theo bằng chứng khớp số nhà, địa danh, đường và địa bàn. Khi đã có đường khớp địa bàn, chế độ adaptive bỏ các truy vấn cấp rộng còn lại và vẫn thực hiện các truy vấn số nhà. Có thể tắt bằng `ADAPTIVE_SEARCH_MODE=off`. Kết quả API có `searchMetrics` ghi số lần thử và các biến thể đã bỏ. Việc dừng sớm có thể giảm số ứng viên fallback, nên hãy so sánh cả chất lượng lẫn số lượt gọi trên bộ chuẩn.

Tùy chọn đối chiếu điểm số nhà nội bộ dùng file JSONL UTF-8, mỗi dòng là một đối tượng. Ví dụ minh họa cấu trúc

```json
{"address":"12/5 Đường Mẫu, Phường 1, HCM","lat":10.7,"lon":106.7,"source":"survey-internal","verified":true,"verifiedAt":"2026-12-01"}
```

Đặt file ở `./data/address-points.jsonl` và bật `LOCAL_ADDRESS_POINTS_MODE=observe`, `LOCAL_ADDRESS_POINTS_FILE=/app/data/address-points.jsonl` trong .env, sau đó khởi động lại theo [bảng chọn lệnh theo mode](operations.md#chọn-lệnh-khởi-động-theo-mode) (macOS/Linux/WSL có thể dùng `bash scripts/start-stack.sh`). File được đọc khi khởi động demo. Giới hạn 100 MiB, phù hợp tập nhỏ. Bảo vệ file như dữ liệu cá nhân. Chỉ nhập tọa độ đã xác minh và có quyền sử dụng. Trường verified do đơn vị vận hành xác nhận. Tra cứu giữ nguyên dấu, số nhà, dấu gạch chéo và các thành phần địa bàn, chỉ chuẩn hóa chữ hoa và khoảng trắng. Các tọa độ xung đột được trả về với trạng thái ambiguous. `localAddressPoints` là bằng chứng độc lập để duyệt, luôn reviewOnly và routingEligible=false. Để sử dụng cho định tuyến cần quy trình xác minh riêng.

Đo lại cùng bộ địa chỉ với cache off và so sánh adaptive off/apply. Kiểm tra số truy vấn, latency, độ chính xác theo nhãn chuẩn và tỷ lệ tìm được số nhà. Không dùng số lượng candidate làm thước đo độ chính xác.

## Xếp hạng ứng viên theo Confidence Score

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

## Reverse validation (tùy chọn)

Thực hiện mục [bật Reverse Validation](configuration.md#bật-reverse-validation) để cấu hình và tạo lại demo.
Mặc định `off`. Nếu còn thời gian trong budget, backend gọi Nominatim /reverse cho ứng viên đứng đầu. JSON `reverseValidation` giữ phản hồi gốc và bằng chứng đối chiếu. Reverse chỉ trả đối tượng OSM phù hợp gần nhất, không khẳng định điểm đầu vào là số nhà; không đổi thứ hạng hoặc tự cấp quyền định tuyến. Không gọi reverse cho tọa độ fixture.
