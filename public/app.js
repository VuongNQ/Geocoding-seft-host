const $ = (id) => document.getElementById(id);
const examples = [
  'Định Bình Nam, Hoài Đức, TX. Hoài Nhơn, Bình Định',
  'Lộc Giang, X. Ân Tường Đông, H. Hoài Ân, Bình Định',
  'Thôn Tân Phú, X. Mỹ Đức, H. Phù Mỹ, Bình Định',
];
const queryLabels = { normalized: 'Chuẩn hóa', updated_admin: 'Địa giới mới', area_only: 'Tra theo vùng' };
const levelLabels = { village: 'Thôn / khu dân cư', area: 'Khu vực hành chính', locality: 'Đơn vị địa phương', address: 'Số nhà', street: 'Đường', unknown: 'Chưa xác định' };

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

async function status() {
  try {
    const response = await fetch('/api/health');
    const result = await response.json();
    $('mode').textContent = result.mode === 'fixture' ? 'Dữ liệu giả lập'
      : result.ready ? 'Nominatim nội bộ' : 'Nominatim đang khởi tạo hoặc chưa sẵn sàng';
  } catch {
    $('mode').textContent = 'Chưa kết nối được dịch vụ';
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
  $('geonames-status').textContent = scope + ' “' + observation.term + '” · '
    + observation.total + ' địa danh, hiển thị ' + observation.candidates.length + ' · ' + observation.snapshot.date;
  for (const item of observation.candidates) {
    const li = document.createElement('li');
    const match = item.nameMatch === 'accent_folded' ? 'khớp sau khi bỏ dấu' : 'khớp tên hoặc bí danh';
    li.textContent = item.name + ' (' + item.featureCode + ', #' + item.id + ') · ' + match
      + ' · Địa bàn cha: ' + (item.parents.join(', ') || 'thiếu dữ liệu')
      + ' · Khớp ngữ cảnh: ' + (item.matchedParents.join(', ') || 'chưa xác định');
    list.append(li);
  }
}

function render(result) {
  renderGeoNames(result.geonames);
  const synthetic = result.mode === 'fixture' ? ' Kết quả giả lập.' : '';
  if (result.status === 'candidate') notice('Có ứng viên khớp tên thôn và chuỗi hành chính.' + synthetic);
  if (result.status === 'needs_review') notice('Cần duyệt địa bàn hoặc cấp khớp trước khi sử dụng.' + synthetic, 'review');
  if (result.status === 'unresolved') notice('Chưa tìm được ứng viên.' + synthetic, 'review');
  $('normalized').textContent = result.normalizedAddress;
  $('attempts').replaceChildren();
  for (const attempt of result.attempts) {
    const item = document.createElement('li');
    item.textContent = queryLabels[attempt.kind] + ' · ' + attempt.query + ' (' + attempt.resultCount + ' ứng viên)';
    $('attempts').append(item);
  }

  $('candidates').replaceChildren();
  for (const candidate of result.candidates) {
    const row = $('candidates').insertRow();
    row.insertCell().textContent = candidate.label + ' · ' + levelLabels[candidate.matchLevel];
    row.insertCell().textContent = candidate.administrativeMatch === null ? 'Chưa đối chiếu'
      : candidate.administrativeMatch ? 'Khớp chuỗi địa bàn' : 'Chưa khớp chuỗi địa bàn';
    const coordinates = row.insertCell();
    coordinates.className = 'coordinates';
    coordinates.textContent = candidate.lat.toFixed(5) + ', ' + candidate.lon.toFixed(5);
  }
  if (!result.candidates.length) {
    const cell = $('candidates').insertRow().insertCell();
    cell.colSpan = 3;
    cell.textContent = 'Không có ứng viên.';
  }
  $('details').hidden = false;
}

$('query').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('submit').disabled = true;
  $('details').hidden = true;
  notice('Đang tra cứu…');
  try {
    const response = await fetch('/api/geocode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: $('address').value }),
    });
    if (response.status === 400) notice('Nhập địa chỉ có nội dung, tối đa 500 ký tự.', 'error');
    else if (response.status === 429) notice('Dịch vụ đang bận. Hãy thử lại sau.', 'error');
    else if (!response.ok) notice('Dịch vụ chưa sẵn sàng. Kiểm tra trạng thái import Nominatim.', 'error');
    else render(await response.json());
  } catch {
    notice('Không kết nối được với dịch vụ.', 'error');
  } finally {
    $('submit').disabled = false;
    status();
  }
});
