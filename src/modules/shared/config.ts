export type Env = Record<string, string | undefined>;

// Giá trị phải nằm trong danh sách cho phép. Chuỗi rỗng bị coi là sai: muốn dùng mặc định thì
// bỏ hẳn biến đó đi.
export function mode<const T extends string>(
  env: Env,
  name: string,
  values: readonly T[],
  fallback: NoInfer<T>,
): T {
  const value = env[name] ?? fallback;
  const known = values.find((item) => item === value);
  if (known === undefined) throw new Error('Invalid ' + name + ': ' + value);
  return known;
}
// Số nguyên từ 1 đến max.
export function positiveInt(env: Env, name: string, fallback: number, max: number): number {
  const value = Number(env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new Error('Invalid ' + name);
  return value;
}
// Số nguyên từ 0 đến max. Không nhận chuỗi rỗng, vì Number('') sẽ thành 0.
export function nonNegativeInt(env: Env, name: string, fallback: number, max: number): number {
  const raw = env[name] ?? fallback;
  const value = raw === '' ? NaN : Number(raw);
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error('Invalid ' + name);
  return value;
}
// Để trống hoặc không đặt thì dùng Redis trên chính máy này.
function redisUrl(env: Env): string {
  const value = env.REDIS_URL?.trim() || 'redis://127.0.0.1:6379';
  // Không in giá trị ra thông báo lỗi, vì có thể chứa mật khẩu.
  if (!URL.canParse(value) || !['redis:', 'rediss:'].includes(new URL(value).protocol))
    throw new Error('Invalid REDIS_URL');
  return value;
}
// Cấu hình của API, chỉ đọc một lần lúc khởi động: có giá trị sai thì dừng luôn.
// Quy ước chung cho các biến *_MODE:
//   off      không dùng tính năng
//   observe  chỉ thêm thông tin đối chiếu, không làm đổi câu truy vấn hay gợi ý
//   apply    được phép làm đổi câu truy vấn hoặc kết quả
// Mặc định ở đây dành cho khi chạy trực tiếp trên máy. compose.yaml có mặc định riêng, xem
// .env.example.
// Mật khẩu, API key, NOMINATIM_URL và đường dẫn file dữ liệu được đọc ở src/api.ts và
// src/modules/geocoding/geocode-service.ts.
export function readConfig(env: Env = process.env) {
  return {
    // --- Nguồn dữ liệu ---
    // Nơi tìm tọa độ.
    //   fixture    dữ liệu giả lập để test, tọa độ không có thật
    //   nominatim  tìm trên dữ liệu OSM thật, cần NOMINATIM_URL
    //   off        không gọi Nominatim: chỉ trả các response đã có trong cache, còn lại báo lỗi
    provider: mode(env, 'GEOCODER_MODE', ['fixture', 'nominatim', 'off'], 'fixture'),
    // Đối chiếu địa danh với GeoNames (schema geonames).
    //   off      không đối chiếu
    //   observe  thêm kết quả đối chiếu vào response, không làm đổi gợi ý
    geonames: mode(env, 'GEONAMES_MODE', ['off', 'observe'], 'observe'),
    // Đối chiếu địa danh với Who's On First (schema wof).
    //   off      không đối chiếu, WOF_POINT_CHECK_MODE cũng mất tác dụng
    //   observe  thêm kết quả đối chiếu vào response, không làm đổi gợi ý
    wof: mode(env, 'WOF_MODE', ['off', 'observe'], 'observe'),
    // Đối chiếu tọa độ ứng viên với ranh giới phường/xã Việt Nam (schema vn_polygon).
    //   off      không đối chiếu
    //   observe  thêm kết quả đối chiếu vào response, không làm đổi gợi ý
    //   apply    như observe, thêm: gợi ý nằm ngoài phường/xã dự kiến bị chuyển sang diện cần duyệt,
    //            và ứng viên OSM thiếu tên tỉnh được điền tỉnh theo tọa độ. Chỉ có tác dụng khi
    //            ADMIN_RESOLVER_MODE=apply, nếu không thì chạy như observe
    vnPolygon: mode(env, 'VN_POLYGON_MODE', ['off', 'observe', 'apply'], 'apply'),
    // Kiểm tra 3 ứng viên đầu có nằm trong ranh giới WOF không. Cần WOF_MODE=observe và dữ liệu WOF
    // đã import kèm ranh giới.
    //   off      không kiểm tra. Là mặc định khi WOF_INCLUDE_BOUNDARIES=false
    //   observe  thêm kết quả kiểm tra vào response, không làm đổi gợi ý. Là mặc định khi
    //            WOF_INCLUDE_BOUNDARIES khác false
    wofPoint: mode(
      env,
      'WOF_POINT_CHECK_MODE',
      ['off', 'observe'],
      env.WOF_INCLUDE_BOUNDARIES === 'false' ? 'off' : 'observe',
    ),
    // Tra ngược tọa độ của ứng viên tốt nhất ra địa chỉ để đối chiếu.
    //   off      không tra ngược
    //   observe  thêm kết quả tra ngược vào response, không làm đổi gợi ý. Mỗi địa chỉ có ứng viên
    //            tốn thêm một lần gọi Nominatim
    reverse: mode(env, 'REVERSE_VALIDATION_MODE', ['off', 'observe'], 'off'),

    // --- Đơn vị hành chính ---
    // Chuyển phường/xã, quận/huyện, tỉnh cũ sang đơn vị hiện hành.
    //   off      không chuyển đổi, tìm bằng địa danh gốc
    //   legacy   tạo câu truy vấn bằng bảng ghi sẵn trong admin-mapping.ts, không cần database. Bảng
    //            chỉ có một số địa danh, và không hỗ trợ chuyển mới sang cũ hay chuyển theo ngày.
    //            "legacy" là cách chuyển đổi đời đầu, không phải địa chỉ cũ
    //   observe  câu truy vấn giống legacy, response có thêm kết quả tra danh mục (schema admin)
    //   apply    tạo câu truy vấn bằng danh mục (schema admin), không dùng bảng ghi sẵn. Nếu không đọc
    //            được danh mục thì không chuyển đổi, cũng không quay về legacy
    admin: mode(env, 'ADMIN_RESOLVER_MODE', ['off', 'legacy', 'observe', 'apply'], 'legacy'),
    // Khi /api/address/convert ra nhiều phường/xã khả dĩ, so điểm tọa độ đã xác minh do bên gọi gửi
    // lên với ranh giới trong ADMIN_BOUNDARY_FILE. Không vượt quá ADMIN_RESOLVER_MODE: resolver là
    // off hoặc legacy thì tắt, là observe thì tối đa cũng chỉ observe.
    //   off      không so với ranh giới
    //   observe  thêm kết quả so vào response, không tự chọn
    //   apply    chọn phường/xã chứa điểm đó nếu chỉ có đúng một
    boundary: mode(env, 'ADMIN_BOUNDARY_MODE', ['off', 'observe', 'apply'], 'off'),

    // --- Chọn kết quả gợi ý ---
    // Cách chọn gợi ý trong số các ứng viên đã đối chiếu khớp.
    //   off    không chấm điểm, chỉ gợi ý khi có đúng một ứng viên khớp
    //   apply  chấm điểm, gợi ý ứng viên điểm cao nhất nếu đạt cả hai ngưỡng bên dưới
    confidenceScoring: mode(env, 'CONFIDENCE_SCORING_MODE', ['off', 'apply'], 'apply'),
    // Điểm tối thiểu (1-100) để được gợi ý, thấp hơn thì cần người duyệt. Chỉ dùng khi bật chấm
    // điểm. Điểm thể hiện mức độ khớp thông tin, không phải xác suất đúng.
    confidenceMinScore: positiveInt(env, 'CONFIDENCE_MIN_SCORE', 80, 100),
    // Khoảng cách điểm tối thiểu (1-100) so với ứng viên khớp thứ hai, thấp hơn thì cần
    // người duyệt. Chỉ dùng khi bật chấm điểm và có từ hai ứng viên khớp.
    confidenceMinMargin: positiveInt(env, 'CONFIDENCE_MIN_MARGIN', 10, 100),
    // Lưu ứng viên do người vận hành chọn cho từng địa chỉ.
    //   off    không lưu, các API xác nhận trả HTTP 409
    //   apply  lưu và trả lại ứng viên đã chọn. Cần ADDRESS_CONFIRMATION_TOKEN (ít nhất 24 ký tự),
    //          không dùng được với GEOCODER_MODE=fixture
    addressConfirmation: mode(env, 'ADDRESS_CONFIRMATION_MODE', ['off', 'apply'], 'off'),
    // Tra địa chỉ trong danh sách điểm số nhà nội bộ (LOCAL_ADDRESS_POINTS_FILE).
    //   off      không tra
    //   observe  thêm điểm tìm được vào response. Khác quy ước chung: khi bật chấm điểm, ứng viên
    //            cách điểm nội bộ không quá 50 m được cộng điểm, nên gợi ý có thể đổi
    localPoints: mode(env, 'LOCAL_ADDRESS_POINTS_MODE', ['off', 'observe'], 'off'),

    // --- Tìm kiếm ---
    // Bớt số lần gọi Nominatim khi đã tìm được đường.
    //   off    không bỏ qua truy vấn vì đã tìm được đường
    //   apply  đã có đường khớp địa bàn thì bỏ qua các truy vấn cấp đường, hẻm và khu vực còn lại
    adaptiveSearch: mode(env, 'ADAPTIVE_SEARCH_MODE', ['off', 'apply'], 'apply'),
    // Làm sạch địa chỉ trước khi tìm.
    //   off    chỉ làm sạch cơ bản: khoảng trắng, dấu phân cách, tiền tố viết tắt như P., Q., TP.
    //   apply  thêm: bỏ ký tự thừa từ bảng tính, sửa tên tỉnh/huyện viết tắt, phường/quận đánh số
    //          (Phường 05 thành Phường 5), tách phần hành chính viết liền sau tên đường. Khi
    //          ADMIN_RESOLVER_MODE=apply thì nhận diện thêm tên đơn vị hành chính theo danh mục
    vnNormalization: mode(env, 'VN_NORMALIZATION_MODE', ['off', 'apply'], 'apply'),
    // Thêm truy vấn dựa trên ngữ cảnh hành chính và các kết quả vừa tìm được.
    //   off    không thêm
    //   apply  thêm truy vấn theo phường/xã và tên đường thấy trong kết quả OSM. Khi
    //          ADMIN_RESOLVER_MODE=apply thì có thêm: các phường/xã có thể có sau khi chia tách,
    //          quận/huyện cũ, tên khác của đường trong OSM, và ưu tiên vùng quanh phường/xã
    contextSearch: mode(env, 'CONTEXT_SEARCH_MODE', ['off', 'apply'], 'apply'),
    // Nhận diện thôn, ấp, khóm, tổ, khu phố...
    //   off    không nhận diện riêng, không thêm truy vấn
    //   apply  nhận diện và thêm truy vấn riêng cho các địa danh này
    ruralSearch: mode(env, 'RURAL_SEARCH_MODE', ['off', 'apply'], 'apply'),

    // --- Tải và cache ---
    // Gộp các request đồng thời có cùng địa chỉ.
    //   off    không gộp, mỗi request tự tìm
    //   exact  các request có cùng địa chỉ dùng chung một lần tìm
    dedup: mode(env, 'ADDRESS_DEDUP_MODE', ['off', 'exact'], 'off'),
    // Cache Redis cho response và kết quả tìm kiếm. Thiếu GEOCODE_SOURCE_VERSION thì cache không
    // hoạt động, trừ khi GEOCODER_MODE=fixture.
    //   off         không đọc, không ghi, không kết nối Redis
    //   read_only   chỉ đọc dữ liệu đã có, không ghi thêm
    //   read_write  đọc và ghi
    cache: mode(env, 'GEOCODE_CACHE_MODE', ['off', 'read_only', 'read_write'], 'off'),
    // Số giây giữ response có gợi ý hoặc lần tìm có kết quả. Mặc định 1 ngày.
    ttl: positiveInt(env, 'GEOCODE_CACHE_TTL_SECONDS', 86400, 31536000),
    // Số giây giữ response không có gợi ý hoặc lần tìm không ra kết quả. Mặc định 15 phút.
    negativeTtl: positiveInt(env, 'GEOCODE_CACHE_NEGATIVE_TTL_SECONDS', 900, 86400),
    // redis:// hoặc rediss://. Redis bị lỗi thì API vẫn chạy, chỉ là không có cache.
    redisUrl: redisUrl(env),
    // Số địa chỉ xử lý cùng lúc. Đo tải của Nominatim trước khi tăng.
    maxConcurrent: positiveInt(env, 'GEOCODE_MAX_CONCURRENT', 4, 32),
    // Số request được chờ đến lượt. 0: không cho chờ. Vượt quá thì /api/geocode/raw và
    // /api/geocode/compact trả HTTP 429, còn /api/geocode trả HTTP 200 với trạng thái
    // GEOCODING_UNAVAILABLE và error_message là busy.
    maxQueued: nonNegativeInt(env, 'GEOCODE_MAX_QUEUE', 16, 256),
    // Thời gian chờ tối đa trong hàng đợi (mili giây), quá hạn thì trả lỗi như khi hàng đợi đầy.
    queueTimeoutMs: positiveInt(env, 'GEOCODE_QUEUE_TIMEOUT_MS', 5000, 30000),
    // Tên bản dữ liệu OSM trong Nominatim, ví dụ vietnam-<dataUpdated trong /api/health>. Là một
    // phần của khóa cache: phải đổi mỗi khi dữ liệu OSM đổi, nếu không sẽ trả kết quả cũ.
    osmVersion: env.GEOCODE_SOURCE_VERSION?.trim() || '',
  };
}

export type Config = ReturnType<typeof readConfig>;
