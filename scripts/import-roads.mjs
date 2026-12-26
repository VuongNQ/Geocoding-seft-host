import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { readCsv } from './batch.mjs';

// IDs far above real OSM IDs, below 2^53. They only depend on the "ma" column, so
// loading the same CSV again updates the same objects.
export const WAY_BASE = 1_000_000_000_000;
export const NODE_BASE = 100_000_000_000_000;
const MAX_POINTS = 1000;
const MAX_MA = 9_999_999;

const COLUMNS = ['ma', 'ten', 'ten_khac', 'osm_way_id', 'toa_do', 'nguon', 'xoa'];
// Written only by this script. alt_name_* is a name key of the Nominatim import style and
// does not collide with an alt_name that OSM already has.
const MA_TAG = 'drs:ma';
const ADDED_TAG = 'drs:them_ten';
const ALT_TAG = 'alt_name_drs';

const cleanText = (value) =>
  String(value ?? '')
    .normalize('NFC')
    .replace(/\s+/gu, ' ')
    .trim();
const wayId = (ma) => WAY_BASE + ma;
const nodeId = (ma, index) => NODE_BASE + ma * MAX_POINTS + index;
const fixed = (value) => Math.round(value * 1e7);

function parsePoints(text) {
  const points = text
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const match = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/u.exec(part);
      if (!match) throw new Error(`tọa độ "${part}" không đúng dạng "vĩ độ,kinh độ"`);
      const lat = Number(match[1]);
      const lon = Number(match[2]);
      if (lat < 8 || lat > 24 || lon < 102 || lon > 110)
        throw new Error(`tọa độ "${part}" nằm ngoài Việt Nam (cần vĩ độ trước, kinh độ sau)`);
      return { lat: fixed(lat), lon: fixed(lon) };
    });
  const distinct = points.filter(
    (point, index) =>
      !index || point.lat !== points[index - 1].lat || point.lon !== points[index - 1].lon,
  );
  if (distinct.length < 2) throw new Error('toa_do cần ít nhất 2 điểm khác nhau');
  if (distinct.length > MAX_POINTS) throw new Error(`toa_do có quá ${MAX_POINTS} điểm`);
  return distinct;
}

function parseRow(cells) {
  const ma = Number(cells.ma);
  if (!/^\d+$/u.test(cells.ma) || ma < 1 || ma > MAX_MA)
    throw new Error(`ma phải là số nguyên từ 1 đến ${MAX_MA}`);
  if (!['', 'x'].includes(cells.xoa.toLowerCase())) throw new Error('xoa chỉ nhận "x" hoặc trống');
  const remove = cells.xoa !== '';
  if (!remove && !/\p{L}|\d/u.test(cells.ten)) throw new Error('thiếu ten');
  if (!remove && !cells.nguon) throw new Error('thiếu nguon');
  if (/[\p{Cc}\uFFFD]/u.test(cells.ten + cells.ten_khac)) throw new Error('tên có ký tự lỗi');
  if (Boolean(cells.osm_way_id) === Boolean(cells.toa_do))
    throw new Error('điền đúng một trong hai cột osm_way_id và toa_do');
  const ways = cells.osm_way_id ? cells.osm_way_id.split(/[\s;,]+/u).filter(Boolean) : [];
  for (const id of ways)
    if (!/^\d{1,12}$/u.test(id) || Number(id) < 1 || Number(id) >= WAY_BASE)
      throw new Error(`osm_way_id "${id}" không hợp lệ`);
  return {
    ma,
    remove,
    name: cells.ten,
    altNames: cells.ten_khac
      .split(';')
      .map((name) => name.trim())
      .filter(Boolean)
      .join(';'),
    ways: [...new Set(ways.map(Number))],
    points: cells.toa_do ? parsePoints(cells.toa_do) : null,
  };
}

export async function parseRoads(text) {
  const firstLine = text.split(/\r?\n/u, 1)[0];
  // Excel with Vietnamese regional settings saves CSV with semicolons.
  const delimiter = firstLine.includes(',') ? ',' : ';';
  const rows = readCsv([text], delimiter);
  const { value: header = [] } = await rows.next();
  const names = header.map((name) => name.trim().toLowerCase());
  const missing = COLUMNS.filter((column) => !names.includes(column));
  if (missing.length) return { roads: [], errors: ['CSV thiếu cột: ' + missing.join(', ')] };

  const roads = [];
  const errors = [];
  const seenMa = new Map();
  const seenWay = new Map();
  let record = 1;
  for await (const row of rows) {
    record++;
    if (row.every((cell) => !cell.trim())) continue;
    try {
      if (row.length > header.length)
        throw new Error('thừa cột; đặt toa_do trong dấu ngoặc kép nếu sửa bằng editor');
      const cells = Object.fromEntries(
        COLUMNS.map((column) => [column, cleanText(row[names.indexOf(column)])]),
      );
      const road = parseRow(cells);
      if (seenMa.has(road.ma)) throw new Error(`ma ${road.ma} trùng dòng ${seenMa.get(road.ma)}`);
      seenMa.set(road.ma, record);
      for (const id of road.remove ? [] : road.ways) {
        if (seenWay.has(id)) throw new Error(`osm_way_id ${id} trùng dòng ${seenWay.get(id)}`);
        seenWay.set(id, record);
      }
      roads.push({ ...road, record });
    } catch (error) {
      errors.push(`Dòng ${record}: ${error.message}`);
    }
  }
  if (!roads.length && !errors.length) errors.push('CSV chưa có dòng dữ liệu nào');
  return { roads, errors };
}

// The tags as OSM has them, without what an earlier run of this script added.
function originalTags(tags) {
  const result = { ...tags };
  if (result[ADDED_TAG]) delete result.name;
  for (const tag of [MA_TAG, ADDED_TAG, ALT_TAG]) delete result[tag];
  return result;
}
const sameTags = (a, b) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([name, value]) => b[name] === value);
const ownTags = (road) => ({
  [MA_TAG]: String(road.ma),
  ...(road.altNames && { [ALT_TAG]: road.altNames }),
});

// ways: rows of planet_osm_ways that the CSV names or that an earlier run changed.
// nodes: coordinates of the nodes that this script created earlier.
export function planChanges(roads, { ways, nodes = [] }) {
  const current = new Map(ways.map((way) => [way.id, way]));
  const coordinates = new Map(nodes.map((node) => [node.id, node]));
  const rowsByMa = new Map(roads.map((road) => [road.ma, road]));
  const plan = { create: [], modify: [], remove: [], errors: [], unchanged: 0, outside: 0 };
  const wanted = new Set();

  for (const road of roads) {
    if (road.remove) continue;
    if (road.points) {
      const id = wayId(road.ma);
      wanted.add(id);
      const way = {
        id,
        tags: { highway: 'residential', name: road.name, ...ownTags(road) },
        nodes: road.points.map((point, index) => ({ id: nodeId(road.ma, index), ...point })),
      };
      const old = current.get(id);
      const same =
        old &&
        sameTags(old.tags, way.tags) &&
        old.nodes.length === way.nodes.length &&
        way.nodes.every((node, index) => {
          const saved = coordinates.get(node.id);
          return old.nodes[index] === node.id && saved?.lat === node.lat && saved.lon === node.lon;
        });
      if (same) plan.unchanged++;
      else {
        const kept = new Set(way.nodes.map((node) => node.id));
        const staleNodes = old?.nodes.filter((node) => !kept.has(node)) ?? [];
        plan.create.push({ ...way, staleNodes, isNew: !old });
      }
      continue;
    }
    for (const id of road.ways) {
      wanted.add(id);
      const way = current.get(id);
      const fail = (message) => plan.errors.push(`Dòng ${road.record}: way ${id} ${message}`);
      if (!way) {
        fail('không có trong dữ liệu OSM đang chạy');
        continue;
      }
      const base = originalTags(way.tags);
      const owner = way.tags[MA_TAG];
      if (!base.highway) fail('không phải là đường');
      else if (base.name && cleanText(base.name) !== road.name)
        fail(`đã có tên "${base.name}" trong OSM; dùng đúng tên này và ghi tên kia vào ten_khac`);
      else if (owner && Number(owner) !== road.ma && !rowsByMa.has(Number(owner)))
        fail(`đã được bổ sung bởi ma ${owner}, không có trong CSV này`);
      else {
        const tags = {
          ...base,
          ...(!base.name && { name: road.name, [ADDED_TAG]: 'yes' }),
          ...ownTags(road),
        };
        if (sameTags(tags, way.tags)) plan.unchanged++;
        else plan.modify.push({ id, tags, nodes: way.nodes });
      }
    }
  }

  // Undo what a row added earlier and no longer asks for.
  for (const way of ways) {
    if (!way.tags[MA_TAG] || wanted.has(way.id)) continue;
    if (!rowsByMa.has(Number(way.tags[MA_TAG]))) plan.outside++;
    else if (way.id >= WAY_BASE) plan.remove.push({ id: way.id, nodes: way.nodes });
    else plan.modify.push({ id: way.id, tags: originalTags(way.tags), nodes: way.nodes });
  }
  return plan;
}

const xml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replace(/[\t\r\n]/gu, (char) => `&#${char.charCodeAt(0)};`);

export function toOsmChange({ create, modify, remove }) {
  const meta = 'version="1" timestamp="2000-01-01T00:00:00Z"';
  const wayXml = ({ id, nodes, tags }) =>
    [
      `    <way id="${id}" ${meta}>`,
      ...nodes.map((ref) => `      <nd ref="${ref}"/>`),
      ...Object.entries(tags).map(([k, v]) => `      <tag k="${xml(k)}" v="${xml(v)}"/>`),
      '    </way>',
    ].join('\n');
  const nodeXml = ({ id, lat, lon }) =>
    `    <node id="${id}" ${meta} lat="${(lat / 1e7).toFixed(7)}" lon="${(lon / 1e7).toFixed(7)}"/>`;
  const entry = (action, id, text) => ({ action, id, text });
  const byId = (a, b) => a.id - b.id;
  // osm2pgsql rejects a file whose nodes, then ways, are not in ascending ID order.
  const entries = [
    ...[
      ...create.flatMap((way) => way.nodes).map((node) => entry('modify', node.id, nodeXml(node))),
      ...[...create.flatMap((way) => way.staleNodes), ...remove.flatMap((way) => way.nodes)].map(
        (id) => entry('delete', id, `    <node id="${id}" ${meta}/>`),
      ),
    ].sort(byId),
    ...[
      ...modify.map((way) => entry('modify', way.id, wayXml(way))),
      ...create.map((way) =>
        entry('modify', way.id, wayXml({ ...way, nodes: way.nodes.map((node) => node.id) })),
      ),
      ...remove.map(({ id }) => entry('delete', id, `    <way id="${id}" ${meta}/>`)),
    ].sort(byId),
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<osmChange version="0.6" generator="drs-import-roads">',
    ...entries.map(({ action, text }) => `  <${action}>\n${text}\n  </${action}>`),
    '</osmChange>',
    '',
  ].join('\n');
}

export function stateSql(roads) {
  const ids = [...roads.flatMap((road) => road.ways), ...roads.map((road) => wayId(road.ma))];
  return `
SELECT json_build_object(
  'flatNodes', EXISTS (SELECT 1 FROM osm2pgsql_properties WHERE property = 'flat_node_file' AND value <> ''),
  'ways', (SELECT coalesce(json_agg(json_build_object('id', id, 'nodes', nodes, 'tags', coalesce(tags, '{}'))), '[]')
           FROM planet_osm_ways WHERE id IN (${ids.join(',')}) OR tags ? '${MA_TAG}'),
  'nodes', (SELECT coalesce(json_agg(json_build_object('id', id, 'lat', lat, 'lon', lon)), '[]')
            FROM planet_osm_nodes WHERE id >= ${NODE_BASE}));
`;
}

// Existing roads under a newly drawn line. Unnamed service roads and footways are not in
// Nominatim's place table, so this reads the raw OSM tables, which have no spatial index:
// nodes are matched through 0.001 degree cells to need only one scan.
export function overlapSql(ways) {
  const values = ways.map(({ id, nodes }) => {
    const line = nodes.map(({ lat, lon }) => `${lon / 1e7} ${lat / 1e7}`).join(',');
    return `(${id}, ST_GeomFromText('LINESTRING(${line})', 4326))`;
  });
  return `
WITH drawn(id, line) AS (VALUES ${values.join(',\n')}),
box AS (
  SELECT id, floor(ST_YMin(line) * 1e7)::int - 2000 AS lat1, ceil(ST_YMax(line) * 1e7)::int + 2000 AS lat2,
             floor(ST_XMin(line) * 1e7)::int - 2000 AS lon1, ceil(ST_XMax(line) * 1e7)::int + 2000 AS lon2
  FROM drawn),
cell AS (
  SELECT box.*, y, x FROM box, generate_series(lat1 / 10000, lat2 / 10000) y,
                               generate_series(lon1 / 10000, lon2 / 10000) x),
near AS MATERIALIZED (
  SELECT cell.id AS drawn_id, n.id FROM planet_osm_nodes n
  JOIN cell ON n.lat / 10000 = y AND n.lon / 10000 = x
  WHERE n.lat BETWEEN lat1 AND lat2 AND n.lon BETWEEN lon1 AND lon2 AND n.id < ${NODE_BASE}),
found AS (
  SELECT DISTINCT near.drawn_id, w.id FROM near JOIN planet_osm_ways w
    ON planet_osm_index_bucket(w.nodes) && planet_osm_index_bucket(ARRAY[near.id])
   AND w.nodes @> ARRAY[near.id]
  WHERE w.tags ? 'highway'),
line AS (
  SELECT found.drawn_id, w.id, w.tags->>'name' AS name,
         (SELECT ST_MakeLine(ST_SetSRID(ST_MakePoint(n.lon / 1e7, n.lat / 1e7), 4326) ORDER BY ref.i)
          FROM unnest(w.nodes) WITH ORDINALITY ref(id, i) JOIN planet_osm_nodes n ON n.id = ref.id) AS line
  FROM found JOIN planet_osm_ways w ON w.id = found.id),
shared AS (
  SELECT line.*, ST_Length(drawn.line) AS drawn_length,
         ST_Length(ST_Intersection(drawn.line, ST_Buffer(line.line, 0.0001))) AS covered
  FROM line JOIN drawn ON drawn.id = line.drawn_id)
SELECT coalesce(json_agg(json_build_object('drawnId', drawn_id, 'id', id, 'name', name) ORDER BY drawn_id, id), '[]')
FROM shared WHERE covered > 0.0003 AND covered > 0.6 * least(drawn_length, ST_Length(line));
`;
}

function inNominatim(command, input) {
  const args = ['compose', 'exec', '-T', '-u', 'nominatim', '-w', '/nominatim', 'nominatim'];
  const result = spawnSync('docker', [...args, ...command], {
    input,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  if (result.error) throw new Error('Không chạy được docker: ' + result.error.message);
  if (result.status !== 0)
    throw new Error(`Lệnh "${command[0]}" trong container nominatim lỗi (mã ${result.status})`);
  return result.stdout;
}
const query = (sql) =>
  JSON.parse(
    inNominatim(
      ['psql', '-d', 'nominatim', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
      sql,
    ),
  );

const USAGE = `Cách dùng: npm run sync:roads -- <file.csv> [--apply] [--output output/duong-hem.osc]
Mặc định chỉ kiểm tra và ghi file .osc. Thêm --apply để nạp vào Nominatim đang chạy.`;

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      apply: { type: 'boolean' },
      output: { type: 'string', default: 'output/duong-hem.osc' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  if (values.help) return console.log(USAGE);
  if (positionals.length !== 1) throw new Error(USAGE);

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(positionals[0]));
  } catch (error) {
    if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
    throw new Error('CSV không phải UTF-8. Trong Excel chọn "CSV UTF-8 (Comma delimited)".');
  }
  const { roads, errors } = await parseRoads(text);
  if (errors.length) throw new Error(errors.join('\n'));

  const state = query(stateSql(roads));
  // A flat node file is indexed by node ID: the IDs used here would make it hundreds of TB.
  if (state.flatNodes) throw new Error('Nominatim dùng flatnode file: script này không hỗ trợ.');
  const plan = planChanges(roads, state);
  if (plan.errors.length) throw new Error(plan.errors.join('\n'));

  const drawn = plan.create.filter((way) => way.isNew);
  for (const { drawnId, id, name } of drawn.length ? query(overlapSql(drawn)) : [])
    console.warn(
      `Cảnh báo: ma ${drawnId - WAY_BASE} vẽ trùng way ${id} ` +
        (name ? `đã có tên "${name}".` : 'chưa có tên; nên điền osm_way_id thay cho toa_do.') +
        ` https://www.openstreetmap.org/way/${id}`,
    );
  console.log(
    `Thêm/sửa đường tự vẽ: ${plan.create.length}. Sửa way OSM: ${plan.modify.length}. ` +
      `Xóa đường tự vẽ: ${plan.remove.length}. Không đổi: ${plan.unchanged}.`,
  );
  if (plan.outside)
    console.log(
      `Giữ nguyên ${plan.outside} way đã bổ sung trước đây với ma không có trong CSV này.`,
    );
  if (!plan.create.length && !plan.modify.length && !plan.remove.length) {
    // Finishes an earlier run that stopped between loading and indexing.
    if (values.apply) inNominatim(['nominatim', 'index']);
    return;
  }

  const osc = toOsmChange(plan);
  await mkdir(dirname(values.output), { recursive: true });
  await writeFile(values.output, osc);
  console.log('Đã ghi ' + values.output);
  if (!values.apply) return console.log('Chưa nạp. Chạy lại với --apply để nạp vào Nominatim.');

  const target = '/tmp/drs-duong-hem.osc';
  inNominatim(['sh', '-c', `cat > ${target}`], osc);
  inNominatim(['nominatim', 'add-data', '--file', target]);
  inNominatim(['nominatim', 'index']);
  console.log(
    'Đã nạp. Đổi GEOCODE_SOURCE_VERSION trong .env rồi chạy "docker compose up -d demo" để bỏ cache cũ.',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
