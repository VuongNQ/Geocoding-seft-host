# API

Địa chỉ mặc định: `http://127.0.0.1:3000`. Trên macOS, dùng `127.0.0.1` thay cho `localhost` nếu máy có ứng dụng khác nghe cổng 3000 trên IPv6.

| Endpoint | Dùng cho | Xác thực |
|---|---|---|
| `GET /api/health` | Trạng thái geocoder, nguồn dữ liệu, cache, hàng đợi | Không |
| [`POST /api/geocode`](#api-tra-một-địa-chỉ-cho-drs-map--post-apigeocode) | 101-hds-drs-map gọi, mỗi request một địa chỉ | `X-API-Key` |
| [`POST /api/geocode/compact`](#api-rút-gọn-cho-drs-map--post-apigeocodecompact) | Kết quả rút gọn kèm địa chỉ đã cập nhật | `X-API-Key` |
| [`POST /api/geocode/raw`](#json-tra-cứu) | Toàn bộ bằng chứng; UI, batch và benchmark dùng | `X-API-Key` |
| [`POST /api/address/convert`](#chuyển-đổi-địa-chỉ-cũmới--post-apiaddressconvert) | Đổi địa chỉ cũ ↔ mới, không cần Nominatim | `X-API-Key` |
| [`POST /api/geocode/confirm`, `/confirmed`](#lưu-lựa-chọn-địa-chỉ-của-người-vận-hành-tùy-chọn) | Lưu và tra lại lựa chọn của người vận hành | `Authorization: Bearer` |

Chỉ cần `X-API-Key` khi đã đặt `GEOCODE_API_KEY`. Mọi API `POST` yêu cầu `Content-Type: application/json`. Khi hết lượt xử lý và hàng đợi, service trả 429 kèm `Retry-After`; riêng `POST /api/geocode` có thể trả 200 với `GEOCODING_UNAVAILABLE`.

## Cách đọc kết quả

| Trạng thái | Ý nghĩa |
|---|---|
| `candidate` | Có duy nhất một ứng viên cấp địa chỉ khớp số nhà/đường và chuỗi hành chính, hoặc nếu không có địa chỉ khớp thì có duy nhất một ứng viên cấp thôn khớp tên và chuỗi hành chính; search hoàn tất |
| `needs_review` | Có ứng viên để xem, còn thiếu căn cứ để chọn tọa độ |
| `unresolved` | Không có ứng viên hợp lệ; kiểm tra `searchStatus` để phân biệt hết truy vấn và tra cứu chưa hoàn tất |

Với `ADMIN_RESOLVER_MODE=apply`, địa giới cũ được đổi theo [catalog toàn quốc](data-sources.md#nguồn-chuyển-đổi-hành-chính-việt-nam); với `legacy`, chỉ có vài ánh xạ Bình Định và Phú Nhuận ghi sẵn trong code. `searchStatus: partial` không có `suggested` dù có ứng viên để xem. Khi gặp địa chỉ khác, API vẫn trả ứng viên từ Nominatim để người dùng xem. Tất cả kết quả mang `routingEligible: false`. Tọa độ OSM đại diện cho đối tượng tìm được, cần xác minh độc lập để dùng làm điểm dừng. Service chưa có lưu job, phân quyền người duyệt hoặc bộ đo sai số trên pin thực địa. Chạy trong môi trường nội bộ với dữ liệu thử.

## API tra một địa chỉ cho DRS Map — POST /api/geocode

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
- `location_storable_until` luôn `null`: tọa độ OSM không có hạn lưu, còn Goong không công bố hạn.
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
| `provider` | Nguồn của tọa độ đã chọn: `nominatim`, `goong` khi bật `GOONG_MODE=fallback`, hoặc `fixture` khi chạy dữ liệu giả lập. Không có tọa độ thì là `nominatim` |
| `geocoded_at` | Thời điểm 102 trả lời (UTC); kết quả lấy từ cache có thể được tra trước đó |

- 101 tự đặt `address_key` (từ `address`), `expires_at` (theo cấu hình TTL), `id`, `created_at` và `updated_at`.
- Lỗi cũng dùng `{code, message, data}`: 401, 413, 415, 422 (`data.errors`), 429, 500. API này không lưu hợp đồng như bên 101.

**Thay đổi không tương thích:** response đầy đủ trước đây của `POST /api/geocode` (`candidates`, `attempts`, `suggested`, `confirmationReceipt`...) nay ở `POST /api/geocode/raw`, giữ nguyên request, response và mã lỗi. UI, `npm run batch` và `benchmark:geocode` dùng `/raw`.

## API rút gọn cho DRS Map — POST /api/geocode/compact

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
- `coordinateSource` cho biết `lat`, `lon` bên cạnh nó lấy từ đâu; `null` khi không có tọa độ. Dữ liệu thật trả `{"provider":"nominatim","dataset":"openstreetmap","osmType":"way","osmId":123}`, trong đó `osmType`/`osmId` là đối tượng OSM đã cho tọa độ. Tọa độ từ Goong trả `{"provider":"goong","dataset":"goong","placeId":"..."}` và `coordinateKind=goong_representative`. Fixture trả `{"provider":"fixture","dataset":"synthetic"}`. GeoNames, WOF, polygon GIS và điểm nội bộ chỉ dùng để đối chiếu, không bao giờ là nguồn của `lat`, `lon`.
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

## JSON tra cứu

Sau mỗi lần tra cứu, khối **JSON tra cứu đầy đủ** hiển thị địa chỉ gốc (request), mã HTTP và toàn bộ response API DRS. Nút **Sao chép JSON** lấy đúng nội dung đang hiển thị. Mỗi phần tử attempts chứa results với nguyên dữ liệu ứng viên mà Nominatim trả về cho truy vấn đó (tối đa 5), bao gồm các trường gốc như address, place_rank, importance, boundingbox và osm_id khi có. Ứng viên bị lọc khỏi kết quả DRS vẫn xuất hiện trong results. GeoNames hiển thị toàn bộ dữ liệu quan sát mà API trả về. Lỗi HTTP và lỗi kết nối cũng có JSON chẩn đoán.

Khi `GOONG_MODE=fallback`, response có thêm `fallback` và ứng viên từ Goong có `provider: "goong"`, `placeId`:

| `fallback.status` | Ý nghĩa |
|---|---|
| `not_needed` | OSM đã có đề xuất, không gọi Goong |
| `found`, `no_match` | Đã hỏi Goong, có hoặc không có ứng viên dùng được |
| `rejected` | Kết quả của Goong nằm ngoài xã ghi trong địa chỉ, giữ kết quả OSM |
| `unavailable` | Goong lỗi hoặc hết lượt trong ngày, xem `fallback.error.reason`; giữ kết quả OSM |
| `skipped_incomplete` | Tra cứu Nominatim dở dang nên không gọi Goong |

## Link mở Google Maps — `includeGoogleMapsUrl`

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
- Link ghim đúng tọa độ trong response (OSM hoặc Goong), không phải kết quả geocoding của Google và không làm tăng độ chính xác.

## Chuyển đổi địa chỉ cũ–mới — POST /api/address/convert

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

## Lưu lựa chọn địa chỉ của người vận hành (tùy chọn)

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

## API bằng PowerShell (UTF-8)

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
