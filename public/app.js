const $ = (id) => document.getElementById(id);
const examples = [
  '53/5a Đường Nhiêu Tứ, Phú Nhuận, Hồ Chí Minh',
  'Định Bình Nam, Hoài Đức, TX. Hoài Nhơn, Bình Định',
  'Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định',
  'Thôn Tân Phú, X. Mỹ Đức, H. Phù Mỹ, Bình Định',
];
const queryLabels = {
  normalized: 'Chuẩn hóa',
  updated_admin: 'Địa giới mới',
  area_only: 'Tra theo vùng',
  street_only: 'Tra theo đường',
  alley_only: 'Tra theo hẻm',
  alley_address: 'Số nhà trong hẻm',
  alley_address_full: 'Số nhà đầy đủ + hẻm',
  structured_address: 'Truy vấn cấu trúc',
  updated_admin_street: 'Đường + địa giới mới',
  observed_admin_address: 'Số nhà + địa bàn ứng viên',
  observed_alley_address: 'Số nhà trong hẻm + địa bàn ứng viên',
  observed_alley_only: 'Hẻm + địa bàn ứng viên',
};
const levelLabels = {
  village: 'Thôn / khu dân cư',
  area: 'Khu vực hành chính',
  locality: 'Đơn vị địa phương',
  address: 'Số nhà',
  alley: 'Hẻm / ngõ',
  building: 'Tòa nhà',
  ward: 'Phường / xã',
  district: 'Quận / huyện',
  street: 'Đường',
  unknown: 'Chưa xác định',
};

for (const address of examples) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'sample';
  button.textContent = address;
  button.addEventListener('click', () => {
    $('address').value = address;
    $('address').focus();
  });
  $('samples').append(button);
}

function notice(message, tone = '') {
  $('status').textContent = message;
  $('status').dataset.tone = tone;
}

function failureText(result, httpStatus) {
  switch (result?.reason) {
    case 'upstream_connection':
      return 'Backend chưa kết nối được với Nominatim. Kiểm tra container và nhật ký nominatim.';
    case 'database_not_ready':
      return 'Nominatim báo cơ sở dữ liệu chưa sẵn sàng (mã ' + result.statusCode + ').';
    case 'upstream_timeout':
      return 'Nominatim chưa phản hồi trong 8 giây. Kiểm tra tải máy và thử lại.';
    case 'upstream_http':
      return 'Nominatim trả HTTP ' + result.upstreamStatus + '. Kiểm tra nhật ký nominatim.';
    case 'invalid_response':
      return 'Nominatim trả dữ liệu không hợp lệ. Kiểm tra URL và phiên bản dịch vụ.';
    default:
      return 'API DRS trả HTTP ' + httpStatus + '. Kiểm tra nhật ký backend.';
  }
}

let healthTimer;
let healthRequest = 0;
async function status() {
  clearTimeout(healthTimer);
  const id = ++healthRequest;
  try {
    const response = await fetch('/api/health');
    const result = await response.json();
    if (id !== healthRequest) return;
    $('mode').textContent =
      result.mode === 'fixture'
        ? 'Dữ liệu giả lập'
        : result.ready
          ? 'Nominatim nội bộ'
          : failureText(result, response.status);
    $('api-key-controls').hidden = !result.apiKeyRequired;
    $('confirmation-controls').hidden = result.addressConfirmation?.status !== 'ready';
    if (!result.ready) healthTimer = setTimeout(status, 10000);
  } catch {
    if (id !== healthRequest) return;
    $('mode').textContent = 'Chưa kết nối được API DRS';
    healthTimer = setTimeout(status, 10000);
  }
}
status();

function renderGeoNames(observation) {
  const messages = {
    no_match: 'Chưa tìm thấy địa danh.',
    disabled: 'Đã tắt đối chiếu.',
    unavailable: 'Chưa đọc được chỉ mục. Import VN.zip rồi khởi động lại demo.',
  };
  const list = $('geonames-list');
  list.replaceChildren();
  if (!observation || messages[observation.status]) {
    $('geonames-status').textContent = messages[observation?.status] ?? 'Chưa có dữ liệu.';
    return;
  }
  const scope = observation.parentFallback ? 'Thành phần địa chỉ rộng hơn' : 'Thành phần địa chỉ';
  $('geonames-status').textContent =
    scope +
    ' “' +
    observation.term +
    '” · ' +
    observation.total +
    ' địa danh, hiển thị ' +
    observation.candidates.length +
    ' · ' +
    observation.snapshot.date;
  for (const item of observation.candidates) {
    const li = document.createElement('li');
    const match =
      item.nameMatch === 'accent_folded' ? 'khớp sau khi bỏ dấu' : 'khớp tên hoặc bí danh';
    li.textContent =
      item.name +
      ' (' +
      item.featureCode +
      ', #' +
      item.id +
      ') · ' +
      match +
      ' · Địa bàn cha: ' +
      (item.parents.join(', ') || 'thiếu dữ liệu') +
      ' · Khớp ngữ cảnh: ' +
      (item.matchedParents.join(', ') || 'chưa xác định');
    list.append(li);
  }
}

function renderParser(parser) {
  const fields = {
    house_number: 'Số nhà',
    road: 'Đường',
    hamlet: 'Thôn / ấp',
    ward: 'Phường / xã',
    district: 'Quận / huyện',
    city: 'Tỉnh / thành phố',
    country: 'Quốc gia',
  };
  $('parser-status').textContent = parser ? 'Quy tắc địa chỉ Việt Nam' : 'Chưa có dữ liệu';
  $('parser-fields').replaceChildren();
  for (const [field, label] of Object.entries(fields)) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = parser?.components[field] ?? 'Chưa xác định';
    $('parser-fields').append(dt, dd);
  }
  if (parser?.alley) {
    const dt = document.createElement('dt'),
      dd = document.createElement('dd');
    const alley = parser.alley;
    dt.textContent = 'Phân tích hẻm';
    dd.textContent =
      [alley.prefix, alley.number, alley.road].join(' ') +
      ' · ' +
      (alley.evidence === 'hypothesis'
        ? 'Giả thuyết từ số nhà, chưa xác minh'
        : 'Có tên hẻm trong địa chỉ');
    $('parser-fields').append(dt, dd);
  }
  if (parser?.unclassified.length) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = 'Thành phần chưa xác định cấp';
    dd.textContent = parser.unclassified.map((item) => item.value).join(', ');
    $('parser-fields').append(dt, dd);
  }
}

function renderWof(observation) {
  const list = $('wof-list');
  list.replaceChildren();
  const messages = {
    no_match: 'Chưa tìm thấy địa danh.',
    disabled: 'Đã tắt đối chiếu.',
    unavailable: 'Chưa đọc được chỉ mục. Chạy npm run sync:wof rồi restart demo.',
  };
  if (!observation || messages[observation.status]) {
    $('wof-status').textContent = messages[observation?.status] ?? 'Chưa có dữ liệu.';
    return;
  }
  $('wof-status').textContent =
    (observation.parentFallback ? 'Địa bàn rộng hơn' : 'Thành phần địa chỉ') +
    ' “' +
    observation.term +
    '” · ' +
    observation.total +
    ' ứng viên · ' +
    observation.snapshot.date;
  const states = {
    current: 'Nguồn đánh dấu hiện hành',
    unknown: 'Chưa xác minh hiện hành',
    historical: 'Địa danh lịch sử',
  };
  for (const item of observation.candidates) {
    const li = document.createElement('li');
    li.textContent =
      item.name +
      ' (' +
      item.placetype +
      ', #' +
      item.id +
      ') · ' +
      states[item.lifecycle] +
      ' · Địa bàn cha: ' +
      (item.parents.join(', ') || 'thiếu dữ liệu') +
      ' · Khớp ngữ cảnh: ' +
      (item.matchedParents.join(', ') || 'chưa xác định') +
      (item.lat !== null && item.lon !== null
        ? ' · Tọa độ đại diện: ' + item.lat.toFixed(5) + ', ' + item.lon.toFixed(5)
        : '');
    list.append(li);
  }
}

function confirmedMessage(saved) {
  return (
    saved.label +
    ' · ' +
    (levelLabels[saved.matchLevel] ?? saved.matchLevel) +
    ' · ' +
    saved.lat.toFixed(5) +
    ', ' +
    saved.lon.toFixed(5) +
    ' · Chưa duyệt định tuyến.'
  );
}
async function confirmationRequest(path, body) {
  const token = $('confirmation-token').value.trim();
  if (!token) throw new Error('Nhập token xác nhận.');
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      response.status === 401
        ? 'Token không hợp lệ.'
        : data.status === 'invalid_receipt'
          ? 'Phiếu đã hết hạn hoặc không hợp lệ. Tra cứu lại địa chỉ.'
          : 'Không thể truy cập lựa chọn đã lưu.',
    );
  return data;
}
$('lookup-confirmation').addEventListener('click', async () => {
  const address = $('address').value;
  const button = $('lookup-confirmation');
  button.disabled = true;
  try {
    const data = await confirmationRequest('/api/geocode/confirmed', { address });
    $('confirmation-status').textContent = data.confirmedAddress
      ? 'Đã lưu: ' + confirmedMessage(data.confirmedAddress)
      : 'Chưa có lựa chọn cho địa chỉ này.';
  } catch (error) {
    $('confirmation-status').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
function renderVnPolygon(gis) {
  const panel = $('vn-polygon');
  panel.hidden = !gis || gis.status === 'disabled';
  const list = $('vn-polygon-list');
  list.replaceChildren();
  if (panel.hidden) return;
  const labels = {
    synthetic: 'Bỏ qua tọa độ giả lập.',
    unavailable: 'Chưa thể đọc chỉ mục GIS Việt Nam.',
    no_candidate: 'Chưa có tọa độ để đối chiếu.',
    no_context: 'Chưa xác định được mã xã kỳ vọng',
    ambiguous: 'Nhiều địa bàn hoặc quan hệ chuyển đổi chưa rõ',
    boundary: 'Trên ranh giới',
    no_coverage: 'Thiếu vùng bao phủ',
    inconsistent: 'Tỉnh và xã không nhất quán',
    invalid_coordinate: 'Tọa độ không hợp lệ',
    match: 'Khớp địa bàn',
    mismatch: 'Lệch địa bàn',
  };
  const expected = gis.expected;
  const codes = expected?.wardCode || expected?.wardCodes?.join(', ');
  $('vn-polygon-status').textContent =
    labels[gis.status] ?? (codes ? 'Mã cấp xã theo địa chỉ đầu vào · ' + codes : labels.no_context);
  for (const check of gis.pointChecks) {
    const areas = [...check.wards, ...check.provinces].map((a) => a.name + ' (' + a.code + ')');
    const item = document.createElement('li');
    item.textContent = [
      'Ứng viên ' + (check.candidateIndex + 1),
      labels[check.status],
      ...areas,
    ].join(' · ');
    list.append(item);
  }
}

function render(result, requestAddress) {
  renderVnPolygon(result.vnPolygon);
  renderParser(result.addressParser);
  renderGeoNames(result.geonames);
  renderWof(result.whosonfirst);
  const synthetic = result.mode === 'fixture' ? ' Kết quả giả lập.' : '';
  if (result.status === 'candidate')
    notice(
      (result.suggested?.matchLevel === 'address'
        ? 'Có ứng viên khớp số nhà, đường và chuỗi hành chính.'
        : 'Có ứng viên khớp tên thôn và chuỗi hành chính.') +
        ' Chưa được duyệt định tuyến.' +
        synthetic,
    );
  if (result.status === 'needs_review')
    notice('Cần duyệt địa bàn hoặc cấp khớp trước khi sử dụng.' + synthetic, 'review');
  if (result.status === 'unresolved') notice('Chưa tìm được ứng viên.' + synthetic, 'review');
  if (result.searchStatus === 'partial')
    notice(
      'Tra cứu chưa hoàn tất (' +
        (result.searchStopReason ?? 'lỗi upstream') +
        '). Không sử dụng kết quả để định tuyến.' +
        synthetic,
      'review',
    );
  $('normalized').textContent = result.normalizedAddress;
  $('admin-mapping').textContent = result.administrativeMapping
    ? 'Đối chiếu địa giới: ' +
      result.administrativeMapping.former.join(', ') +
      ' → ' +
      result.administrativeMapping.current.join(', ') +
      ' · ' +
      result.administrativeMapping.source.resolution
    : '';
  const reverse = result.reverseValidation;
  const reverseLabels = {
    disabled: 'Đã tắt',
    observed: 'Đã đối chiếu đối tượng OSM gần nhất; không xác nhận số nhà',
    unavailable: 'Không thực hiện được',
    synthetic: 'Không áp dụng với dữ liệu giả lập',
    no_candidate: 'Không có ứng viên',
    no_match: 'Không có kết quả',
  };
  $('reverse-status').textContent =
    'Reverse: ' + (reverseLabels[reverse?.status] ?? 'Chưa có dữ liệu');
  const boundaryLabels = {
    inside: 'Trong ranh giới nguồn',
    outside: 'Ngoài ranh giới nguồn',
    boundary: 'Trên ranh giới nguồn',
    ambiguous: 'Các ranh giới không thống nhất',
    partial: 'Thiếu ranh giới để đối chiếu đầy đủ',
    no_geometry: 'Không có hình học',
    no_context: 'Thiếu ngữ cảnh',
    disabled: 'Đã tắt',
    unavailable: 'Chưa có chỉ mục ranh giới',
  };
  $('boundary-status').textContent =
    'Ranh giới WOF: ' +
    (result.whosonfirst?.pointChecks?.length
      ? result.whosonfirst.pointChecks
          .map(
            (check, index) =>
              'Ứng viên ' + (index + 1) + ' — ' + (boundaryLabels[check.status] ?? check.status),
          )
          .join('; ')
      : 'Chưa đối chiếu tọa độ');
  $('attempts').replaceChildren();
  for (const attempt of result.attempts) {
    const item = document.createElement('li');
    item.textContent =
      (queryLabels[attempt.kind] ?? attempt.kind) +
      (attempt.structured ? ' (structured)' : '') +
      ' · ' +
      attempt.query +
      (attempt.error
        ? ' · Lỗi: ' + attempt.error.reason
        : ' (' + attempt.resultCount + ' ứng viên)');
    $('attempts').append(item);
  }

  const selection = result.selection;
  const selectionLabels = {
    single_verified_candidate: 'Một ứng viên đạt điều kiện',
    score_margin_passed: 'Ứng viên tốt nhất có đủ chênh lệch điểm',
    ambiguous_score_margin: 'Các ứng viên còn cạnh tranh, cần xác nhận',
    below_min_score: 'Điểm chưa đạt ngưỡng',
    polygon_mismatch: 'Tọa độ nằm ngoài xã theo địa chỉ, cần xác nhận',
    no_verified_detail: 'Chưa có chi tiết được xác minh',
    search_incomplete: 'Tra cứu chưa hoàn tất',
    no_candidate: 'Không có ứng viên',
  };
  $('selection-status').textContent = selection
    ? (selectionLabels[selection.reason] ?? selection.reason) +
      (selection.top ? ' · Điểm đầu: ' + selection.top.score + '/100' : '') +
      (selection.margin !== null ? ' · Chênh lệch: ' + selection.margin + ' điểm' : '')
    : '';
  $('candidates').replaceChildren();
  for (const candidate of result.candidates) {
    const row = $('candidates').insertRow();
    row.insertCell().textContent =
      candidate.label +
      ' · ' +
      (levelLabels[candidate.matchLevel] ?? candidate.matchLevel) +
      (candidate.provider === 'goong' ? ' · Nguồn: Goong' : '');
    row.insertCell().textContent =
      candidate.administrativeMatch === null
        ? 'Chưa đối chiếu'
        : candidate.administrativeMatch
          ? 'Khớp chuỗi địa bàn'
          : 'Chưa khớp chuỗi địa bàn';
    const comparison = row.cells[1];
    if (typeof candidate.houseMatches === 'boolean') {
      comparison.textContent += ' · Số nhà: ' + (candidate.houseMatches ? 'khớp' : 'chưa khớp');
      comparison.textContent += ' · Đường: ' + (candidate.streetMatches ? 'khớp' : 'chưa khớp');
      if (candidate.alleyMatches) comparison.textContent += ' · Có bằng chứng khớp hẻm';
    }
    if (typeof candidate.confidenceScore === 'number') {
      comparison.textContent += ' · Điểm: ' + candidate.confidenceScore + '/100';
      comparison.title = candidate.confidenceBreakdown.components
        .map((p) => p.field + ': ' + p.earned + '/' + p.weight + ' (' + p.status + ')')
        .join('\n');
    }
    if (
      result.suggested &&
      candidate.osmType === result.suggested.osmType &&
      candidate.osmId === result.suggested.osmId &&
      candidate.lat === result.suggested.lat &&
      candidate.lon === result.suggested.lon &&
      candidate.label === result.suggested.label
    )
      row.cells[0].textContent += ' · Đề xuất';
    const coordinates = row.insertCell();
    coordinates.className = 'coordinates';
    coordinates.textContent = candidate.lat.toFixed(5) + ', ' + candidate.lon.toFixed(5);
    if (candidate.confirmationReceipt) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = 'Xác nhận';
      const feedback = document.createElement('p');
      feedback.setAttribute('role', 'status');
      button.addEventListener('click', async () => {
        if (
          !window.confirm(
            'Lưu lựa chọn ' +
              (levelLabels[candidate.matchLevel] ?? candidate.matchLevel) +
              ' cho địa chỉ này? Không xác minh số nhà hay cho phép định tuyến.',
          )
        )
          return;
        button.disabled = true;
        try {
          const data = await confirmationRequest('/api/geocode/confirm', {
            address: requestAddress,
            receipt: candidate.confirmationReceipt,
          });
          feedback.textContent = 'Đã lưu: ' + confirmedMessage(data.confirmedAddress);
          button.textContent = 'Đã lưu';
        } catch (error) {
          feedback.textContent = error.message;
        } finally {
          button.disabled = false;
        }
      });
      coordinates.append(document.createElement('br'), button, feedback);
    }
  }
  if (!result.candidates.length) {
    const cell = $('candidates').insertRow().insertCell();
    cell.colSpan = 3;
    cell.textContent = 'Không có ứng viên.';
  }
  $('details').hidden = false;
}

function showJson(value) {
  $('json-content').value = JSON.stringify(value, null, 2);
  $('json-content').scrollTop = 0;
  $('json-content').scrollLeft = 0;
  $('copy-feedback').textContent = '';
  $('json-panel').hidden = false;
}

$('copy-json').addEventListener('click', async () => {
  const content = $('json-content');
  try {
    await navigator.clipboard.writeText(content.value);
    $('copy-feedback').textContent = 'Đã sao chép JSON.';
  } catch {
    content.focus();
    content.select();
    $('copy-feedback').textContent = 'JSON đã được chọn. Nhấn Cmd+C hoặc Ctrl+C để sao chép.';
  }
});

$('query').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('submit').disabled = true;
  $('details').hidden = true;
  $('json-panel').hidden = true;
  $('json-content').value = '';
  $('copy-feedback').textContent = '';
  const request = { address: $('address').value };
  const apiKey = $('api-key').value.trim();
  notice('Đang tra cứu…');
  try {
    const response = await fetch('/api/geocode/raw', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(apiKey && { 'X-API-Key': apiKey }) },
      body: JSON.stringify(request),
    });
    const body = await response.text();
    let result;
    try {
      result = JSON.parse(body);
    } catch {
      showJson({ request, httpStatus: response.status, response: null, rawBody: body });
      notice('API trả nội dung không phải JSON.', 'error');
      return;
    }
    showJson({ request, httpStatus: response.status, response: result });
    if (response.status === 400) notice('Nhập địa chỉ có nội dung, tối đa 500 ký tự.', 'error');
    else if (response.status === 401)
      notice('API key chưa đúng. Nhập API key rồi thử lại.', 'error');
    else if (response.status === 429) notice('Dịch vụ đang bận. Hãy thử lại sau.', 'error');
    else if (!response.ok) notice(failureText(result, response.status), 'error');
    else render(result, request.address);
  } catch {
    if ($('json-panel').hidden) {
      showJson({ request, httpStatus: null, response: null, error: 'network_error' });
      notice('Không kết nối được với dịch vụ.', 'error');
    } else {
      notice('Không hiển thị được kết quả. Xem JSON tra cứu để kiểm tra dữ liệu.', 'error');
    }
  } finally {
    $('submit').disabled = false;
    status();
  }
});
