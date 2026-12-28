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
// Nếu không ghi chú khác thì:
//   off      không dùng tính năng
//   observe  chỉ thêm thông tin đối chiếu vào response, không làm đổi kết quả
//   apply    được phép làm đổi câu truy vấn hoặc kết quả
// Mặc định ở đây dành cho khi chạy trực tiếp trên máy. compose.yaml có mặc định riêng, xem
// .env.example.
// Mật khẩu, API key, NOMINATIM_URL và đường dẫn file dữ liệu được đọc ở src/api.ts và
// geocode-service.mjs.
export function readConfig(env: Env = process.env) {
  return {
    // --- Nguồn dữ liệu ---
    // nominatim: tìm trên dữ liệu OSM thật, cần NOMINATIM_URL. fixture: dữ liệu giả lập để test.
    // off: không gọi Nominatim, chỉ trả các kết quả đã có trong cache.
    provider: mode(env, 'GEOCODER_MODE', ['fixture', 'nominatim', 'off'], 'fixture'),
    // fallback: khi OSM không có gợi ý cho địa chỉ thì hỏi thêm Goong một lần. Mỗi lần gọi có tính
    // phí và gửi địa chỉ ra ngoài. Cần GOONG_API_KEY, chỉ có tác dụng khi GEOCODER_MODE=nominatim.
    goong: mode(env, 'GOONG_MODE', ['off', 'fallback'], 'off'),
    // Số lần gọi Goong tối đa mỗi ngày (giờ Việt Nam), hết lượt thì chỉ dùng OSM. Đếm trong bộ nhớ
    // của từng instance, khởi động lại thì đếm lại từ đầu.
    goongDailyLimit: positiveInt(env, 'GOONG_DAILY_LIMIT', 1000, 1_000_000),
    // Đối chiếu địa danh với GeoNames (GEONAMES_DB).
    geonames: mode(env, 'GEONAMES_MODE', ['off', 'observe'], 'observe'),
    // Đối chiếu địa danh với Who's On First (WOF_DB).
    wof: mode(env, 'WOF_MODE', ['off', 'observe'], 'observe'),
    // Đối chiếu tọa độ ứng viên với ranh giới phường/xã Việt Nam (VN_POLYGON_DB).
    // apply: gợi ý nằm ngoài phường/xã dự kiến bị chuyển sang diện cần duyệt. Chỉ có tác dụng khi
    // ADMIN_RESOLVER_MODE=apply, nếu không thì chạy như observe.
    vnPolygon: mode(env, 'VN_POLYGON_MODE', ['off', 'observe', 'apply'], 'apply'),
    // Kiểm tra các ứng viên đầu có nằm trong ranh giới WOF không. Cần WOF_MODE=observe và dữ liệu
    // WOF đã import kèm ranh giới: mặc định tắt khi WOF_INCLUDE_BOUNDARIES=false.
    wofPoint: mode(
      env,
      'WOF_POINT_CHECK_MODE',
      ['off', 'observe'],
      env.WOF_INCLUDE_BOUNDARIES === 'false' ? 'off' : 'observe',
    ),
    // Tra ngược tọa độ của ứng viên tốt nhất ra địa chỉ để đối chiếu: mỗi địa chỉ tốn thêm một lần
    // gọi Nominatim.
    reverse: mode(env, 'REVERSE_VALIDATION_MODE', ['off', 'observe'], 'off'),

    // --- Đơn vị hành chính ---
    // Chuyển phường/xã, quận/huyện, tỉnh cũ sang đơn vị hiện hành.
    // legacy: dùng bảng ghi sẵn trong admin-mapping.mjs. observe: trả thêm kết quả đối chiếu với
    // danh mục (ADMIN_DB), câu truy vấn giữ nguyên. apply: dùng danh mục để tạo câu truy vấn.
    admin: mode(env, 'ADMIN_RESOLVER_MODE', ['off', 'legacy', 'observe', 'apply'], 'legacy'),
    // Khi có nhiều phường/xã khả dĩ, dùng ADMIN_BOUNDARY_FILE và điểm tọa độ đã xác minh do bên gọi
    // gửi lên để chọn. Không vượt quá ADMIN_RESOLVER_MODE: resolver là off hoặc legacy thì tắt,
    // là observe thì tối đa cũng chỉ observe.
    boundary: mode(env, 'ADMIN_BOUNDARY_MODE', ['off', 'observe', 'apply'], 'off'),

    // --- Chọn kết quả gợi ý ---
    // apply: chấm điểm các ứng viên, gợi ý ứng viên tốt nhất nếu đạt cả hai ngưỡng bên dưới.
    // off: chỉ gợi ý khi có đúng một ứng viên đã đối chiếu khớp.
    confidenceScoring: mode(env, 'CONFIDENCE_SCORING_MODE', ['off', 'apply'], 'apply'),
    // Điểm tối thiểu (1-100) để được gợi ý, thấp hơn thì cần người duyệt.
    // Điểm thể hiện mức độ khớp thông tin, không phải xác suất đúng.
    confidenceMinScore: positiveInt(env, 'CONFIDENCE_MIN_SCORE', 80, 100),
    // Khoảng cách điểm tối thiểu (1-100) so với ứng viên khớp thứ hai, thấp hơn thì cần
    // người duyệt.
    confidenceMinMargin: positiveInt(env, 'CONFIDENCE_MIN_MARGIN', 10, 100),
    // apply: lưu và trả lại ứng viên do người vận hành đã chọn. Cần ADDRESS_CONFIRMATION_TOKEN (ít
    // nhất 24 ký tự), không dùng được với GEOCODER_MODE=fixture.
    addressConfirmation: mode(env, 'ADDRESS_CONFIRMATION_MODE', ['off', 'apply'], 'off'),
    // Tra địa chỉ trong danh sách điểm số nhà nội bộ (LOCAL_ADDRESS_POINTS_FILE). Khi bật chấm
    // điểm, ứng viên cách điểm nội bộ không quá 50 m được cộng điểm.
    localPoints: mode(env, 'LOCAL_ADDRESS_POINTS_MODE', ['off', 'observe'], 'off'),

    // --- Tìm kiếm ---
    // apply: đã có đường khớp địa bàn thì bỏ qua các truy vấn cấp đường và khu vực còn lại.
    adaptiveSearch: mode(env, 'ADAPTIVE_SEARCH_MODE', ['off', 'apply'], 'apply'),
    // Làm sạch địa chỉ: ký tự thừa từ bảng tính, tên tỉnh/huyện viết tắt, phường/quận đánh số.
    // Khi ADMIN_RESOLVER_MODE=apply thì nhận diện thêm tên đơn vị hành chính theo danh mục.
    vnNormalization: mode(env, 'VN_NORMALIZATION_MODE', ['off', 'apply'], 'apply'),
    // Thêm truy vấn theo ngữ cảnh: các phường/xã có thể có sau khi chia tách, quận/huyện cũ, tên
    // khác của đường trong OSM, và ưu tiên vùng quanh phường/xã.
    contextSearch: mode(env, 'CONTEXT_SEARCH_MODE', ['off', 'apply'], 'apply'),
    // Nhận diện thôn, ấp, khóm, tổ, khu phố... và thêm truy vấn riêng cho các địa danh này.
    ruralSearch: mode(env, 'RURAL_SEARCH_MODE', ['off', 'apply'], 'apply'),

    // --- Tải và cache ---
    // exact: các request đồng thời có cùng địa chỉ dùng chung một lần tìm.
    dedup: mode(env, 'ADDRESS_DEDUP_MODE', ['off', 'exact'], 'off'),
    // Cache Redis cho response và kết quả tìm kiếm. read_only: chỉ đọc, không ghi. Thiếu
    // GEOCODE_SOURCE_VERSION thì cache không hoạt động, trừ khi GEOCODER_MODE=fixture.
    cache: mode(env, 'GEOCODE_CACHE_MODE', ['off', 'read_only', 'read_write'], 'off'),
    // Số giây giữ response có gợi ý hoặc lần tìm có kết quả. Mặc định 1 ngày.
    ttl: positiveInt(env, 'GEOCODE_CACHE_TTL_SECONDS', 86400, 31536000),
    // Số giây giữ response không có gợi ý hoặc lần tìm không ra kết quả. Mặc định 15 phút.
    negativeTtl: positiveInt(env, 'GEOCODE_CACHE_NEGATIVE_TTL_SECONDS', 900, 86400),
    // redis:// hoặc rediss://. Redis bị lỗi thì API vẫn chạy, chỉ là không có cache.
    redisUrl: redisUrl(env),
    // Số địa chỉ xử lý cùng lúc. Đo tải của Nominatim trước khi tăng.
    maxConcurrent: positiveInt(env, 'GEOCODE_MAX_CONCURRENT', 4, 32),
    // Số request được chờ đến lượt, vượt quá thì trả HTTP 429. 0: không cho chờ.
    maxQueued: nonNegativeInt(env, 'GEOCODE_MAX_QUEUE', 16, 256),
    // Thời gian chờ tối đa trong hàng đợi (mili giây), quá hạn thì trả HTTP 429.
    queueTimeoutMs: positiveInt(env, 'GEOCODE_QUEUE_TIMEOUT_MS', 5000, 30000),
    // Tên bản dữ liệu OSM trong Nominatim, ví dụ vietnam-<dataUpdated trong /api/health>. Là một
    // phần của khóa cache: phải đổi mỗi khi dữ liệu OSM đổi, nếu không sẽ trả kết quả cũ.
    osmVersion: env.GEOCODE_SOURCE_VERSION?.trim() || '',
  };
}

export type Config = ReturnType<typeof readConfig>;
