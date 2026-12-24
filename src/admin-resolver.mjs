import { DatabaseSync } from 'node:sqlite';
import { normalizeAdminNumber, expandAdminPrefix } from './vietnam-address.mjs';
import { getAdministrativeMapping } from './admin-mapping.mjs';

const lower = (value) =>
  String(value ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLocaleLowerCase('vi');
const type = /^(thành phố|tỉnh|quận|huyện|thị xã|phường|xã|thị trấn|đặc khu)\s+/u;
const folded = (value) =>
  lower(value)
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replaceAll('đ', 'd');
function name(value) {
  const s = lower(value)
    .replace(/^tp\.?\s*/u, '')
    .replace(type, '');
  return ['hcm', 'tphcm', 'tp hcm', 'ho chi minh', 'hồ chí minh city'].includes(s)
    ? 'hồ chí minh'
    : s;
}
function sameName(input, expected, { relaxedWard = false, enhanced = false } = {}) {
  const a = lower(enhanced ? normalizeAdminNumber(input) : input),
    b = lower(enhanced ? normalizeAdminNumber(expected) : expected);
  const aType = a.match(type)?.[1],
    bType = b.match(type)?.[1];
  if (aType && bType && aType !== bType) {
    const wardTypes = ['phường', 'xã', 'thị trấn'];
    if (!relaxedWard || !wardTypes.includes(aType) || !wardTypes.includes(bType)) return false;
  }
  const x = name(a),
    y = name(b);
  // Unaccented text is only accepted against the entire chain, retaining all
  // homonyms as candidates. An explicitly accented mismatch is not repaired.
  return Boolean(x && y && (x === y || (x === folded(x) && x === folded(y))));
}
function matchChain(parts, chain, options) {
  return (
    parts.length >= chain.length &&
    chain.every((v, i) =>
      sameName(parts.at(i - chain.length), v, {
        ...options,
        relaxedWard: options?.relaxedWard && i === 0,
      }),
    )
  );
}
function legacyResult(parts, target) {
  const mapping = getAdministrativeMapping(parts);
  if (!mapping) return { status: 'unresolved', candidates: [] };
  return {
    status: 'exact',
    direction: 'old_to_new',
    candidates: [{ chain: mapping.current, scope: 'toàn bộ', source: mapping.source }],
    sourceChain: mapping.former,
    targetDate: target,
    mapping,
  };
}

function unique(items, key) {
  const map = new Map();
  for (const v of items) map.set(key(v), v);
  return [...map.values()];
}

export function createAdminResolver({
  mode = 'legacy',
  path = 'data/admin.sqlite',
  boundary,
  enhanced = true,
} = {}) {
  let db,
    snapshot,
    rows = [],
    wards = [];
  if (['observe', 'apply'].includes(mode)) {
    try {
      db = new DatabaseSync(path, { readOnly: true });
      snapshot = db.prepare('SELECT * FROM snapshot').get();
      wards = db.prepare('SELECT * FROM ward').all();
      rows = db.prepare('SELECT * FROM mapping').all();
      if (!snapshot || wards.length !== 3321 || rows.length !== 10618)
        throw new Error('Invalid catalog');
    } catch {
      db?.close();
      db = null;
      snapshot = null;
      rows = [];
      wards = [];
    }
  }
  const targetByCode = new Map(wards.map((w) => [w.code, w]));
  const oldByCode = new Map(),
    byTarget = new Map();
  const oldByProvince = new Map(),
    wardByProvince = new Map();
  function index(map, province, row) {
    const k = folded(name(province));
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  for (const w of wards) index(wardByProvince, w.province, w);
  for (const row of rows) {
    if (row.old_province) index(oldByProvince, row.old_province, row);
    if (row.old_code) {
      if (!oldByCode.has(row.old_code)) oldByCode.set(row.old_code, []);
      oldByCode.get(row.old_code).push(row);
    }
    if (!byTarget.has(row.new_code)) byTarget.set(row.new_code, []);
    byTarget.get(row.new_code).push(row);
  }
  const status = () => ({
    mode,
    status:
      mode === 'off' ? 'disabled' : mode === 'legacy' ? 'ready' : db ? 'ready' : 'unavailable',
    snapshot: snapshot ?? null,
    ...(db && { wards: wards.length, mappings: rows.length }),
    boundary: boundary?.status() ?? { mode: 'off', status: 'disabled' },
  });
  function lookup(parts) {
    const provinceKey = folded(name(parts.at(-1)));
    const oldRows = oldByProvince.get(provinceKey) ?? [];
    const modernRows = wardByProvince.get(provinceKey) ?? [];
    const provinceRows = oldRows.filter((r) => r.old_code && r.old_district && r.old_province);
    const matchesOld = (r, relaxedWard = false) =>
      matchChain(parts, [r.old_ward, r.old_district, r.old_province], { enhanced, relaxedWard }) ||
      (r.old_alias &&
        matchChain(parts, [r.old_alias, r.old_district, r.old_province], {
          enhanced,
          relaxedWard,
        }));
    const strictMatches = provinceRows.filter((r) => matchesOld(r));
    const relaxed =
      enhanced && !strictMatches.length ? provinceRows.filter((r) => matchesOld(r, true)) : [];
    const oldMatches = strictMatches.length ? strictMatches : relaxed;
    // Explicit old-district context must not be silently interpreted as detail.
    const currentMatches = modernRows.filter(
      (w) =>
        matchChain(parts, [w.name, w.province], { enhanced }) &&
        !/^(quận|huyện|thị xã|thành phố|phường|xã|thị trấn|đặc khu)\s+/iu.test(parts.at(-3) ?? ''),
    );
    return { oldRows, modernRows, strictMatches, relaxed, oldMatches, currentMatches };
  }
  function convert(parts, { direction = 'auto', sourceDate, targetDate, point } = {}, matches) {
    if (mode === 'off') return { status: 'disabled', candidates: [] };
    if (mode === 'legacy') {
      if (direction === 'new_to_old' || sourceDate || targetDate)
        return { status: 'unresolved', reason: 'legacy_snapshot_only', candidates: [] };
      return legacyResult(parts);
    }
    if (!db) return { status: 'unresolved', reason: 'catalog_unavailable', candidates: [] };
    const legacyDate = '2025-06-30',
      currentDate = snapshot.date;
    const { strictMatches, relaxed, oldMatches, currentMatches } = matches ?? lookup(parts);
    const oldCodes = [...new Set(oldMatches.map((r) => r.old_code))];
    const inferred =
      sourceDate === legacyDate
        ? 'old_to_new'
        : sourceDate === currentDate
          ? 'new_to_old'
          : oldCodes.length
            ? 'old_to_new'
            : currentMatches.length
              ? 'new_to_old'
              : null;
    const dir = direction === 'auto' ? inferred : direction;
    const dates = dir === 'old_to_new' ? [legacyDate, currentDate] : [currentDate, legacyDate];
    const base = {
      direction: dir,
      sourceDate: dates[0],
      targetDate: dates[1],
      snapshot,
      candidates: [],
    };
    if (!dir || (sourceDate && sourceDate !== dates[0]) || (targetDate && targetDate !== dates[1]))
      return { ...base, status: 'unresolved', reason: 'unsupported_or_unknown_source_snapshot' };
    if (dir === 'old_to_new') {
      if (!oldCodes.length)
        return { ...base, status: 'unresolved', reason: 'legacy_chain_not_found' };
      const relations = oldCodes.flatMap((code) => oldByCode.get(code));
      const candidates = unique(
        relations.map((r) => {
          const w = targetByCode.get(r.new_code);
          return {
            code: w.code,
            provinceCode: w.province_code,
            chain: [w.name, w.province],
            scope: r.scope,
            resolution: w.resolution,
          };
        }),
        (r) => r.code,
      );
      const sourceChain = parts.slice(-3);
      const result = { ...base, sourceCodes: oldCodes, sourceChain, candidates };
      if (relaxed.length)
        return {
          ...result,
          status: 'ambiguous',
          reason: 'historical_ward_type_mismatch',
          referenceSourceChains: unique(
            relaxed.map((r) => [r.old_ward, r.old_district, r.old_province]),
            (v) => v.join('|'),
          ),
        };
      if (
        oldCodes.length === 1 &&
        candidates.length === 1 &&
        relations.every((r) => r.scope === 'toàn bộ')
      ) {
        const sourceRow = strictMatches[0];
        const ward = matchChain(
          parts,
          [sourceRow.old_ward, sourceRow.old_district, sourceRow.old_province],
          { enhanced },
        )
          ? sourceRow.old_ward
          : sourceRow.old_alias;
        const former = enhanced
          ? [ward, sourceRow.old_district, sourceRow.old_province].map((v) =>
              normalizeAdminNumber(expandAdminPrefix(v)),
            )
          : sourceChain;
        return {
          ...result,
          status: 'exact',
          mapping: {
            former,
            current: candidates[0].chain,
            source: {
              resolution: candidates[0].resolution,
              catalog: snapshot.sha256,
              reference: true,
            },
          },
        };
      }
      return resolveBoundary(
        { ...result, status: 'ambiguous', reason: 'multiple_or_partial_relations' },
        point,
        boundary,
      );
    }
    if (!currentMatches.length)
      return { ...base, status: 'unresolved', reason: 'current_chain_not_found' };
    const relations = currentMatches
      .flatMap((w) => byTarget.get(w.code) ?? [])
      .filter((r) => !r.scope.startsWith('đến '));
    const candidates = unique(
      relations.map((r) => ({
        code: r.old_code,
        chain: [r.old_ward, r.old_district, r.old_province].filter(Boolean),
        scope: r.scope,
        resolution: targetByCode.get(r.new_code)?.resolution,
      })),
      (r) => r.code ?? r.chain.join('|'),
    );
    const result = {
      ...base,
      sourceCodes: currentMatches.map((w) => w.code),
      sourceChain: parts.slice(-2),
      candidates,
    };
    if (
      currentMatches.length === 1 &&
      candidates.length === 1 &&
      candidates[0].code &&
      candidates[0].chain.length === 3 &&
      relations.every((r) => r.scope === 'toàn bộ')
    )
      return { ...result, status: 'exact' };
    if (!candidates.length)
      return { ...result, status: 'unresolved', reason: 'legacy_relation_not_found' };
    return resolveBoundary(
      { ...result, status: 'ambiguous', reason: 'multiple_or_partial_relations' },
      point,
      boundary,
    );
  }
  function current(parts, found) {
    if (!db || parts.length < 2 || !/^(phường|xã|đặc khu)\s+/iu.test(parts.at(-2))) return null;
    const matches = (found ?? lookup(parts)).currentMatches;
    if (matches.length !== 1) return null;
    const w = matches[0],
      chain = [w.name, w.province];
    return {
      status: 'current',
      sourceDate: snapshot.date,
      snapshot,
      candidates: [
        { code: w.code, provinceCode: w.province_code, chain, resolution: w.resolution },
      ],
      mapping: {
        former: parts.slice(-2),
        current: chain,
        source: { catalog: snapshot.sha256, reference: true },
      },
    };
  }
  function recognizeContext(parts, found) {
    if (!db || !enhanced || parts.length < 2) return null;
    const province = parts.at(-1);
    const {
      oldRows,
      modernRows,
      strictMatches: matching,
      currentMatches: current,
    } = found ?? lookup(parts);
    // Exact full chain with a unique source code; splitting the target does not change the source.
    if (new Set(matching.map((r) => r.old_code)).size === 1)
      return {
        chain: [matching[0].old_ward, matching[0].old_district, matching[0].old_province],
        levels: ['ward', 'district', 'city'],
      };
    const old = oldRows.filter((r) => sameName(province, r.old_province, { enhanced }));
    const modern = modernRows.filter((w) => sameName(province, w.province, { enhanced }));
    const districts = unique(
      old.filter((r) => r.old_district && sameName(parts.at(-2), r.old_district, { enhanced })),
      (r) => lower(r.old_district),
    );
    if (districts.length === 1)
      return {
        chain: [districts[0].old_district, districts[0].old_province],
        levels: ['district', 'city'],
      };
    if (current.length === 1)
      return { chain: [current[0].name, current[0].province], levels: ['ward', 'city'] };
    const provinces = unique(
      [...old.map((r) => r.old_province), ...modern.map((w) => w.province)],
      (v) => folded(name(v)),
    );
    if (provinces.length === 1) return { chain: provinces, levels: ['city'] };
    return null;
  }
  // Keep matched rows local to this request. No cache of customer addresses.
  function resolve(parts, { includeContext = true } = {}) {
    const matches = db ? lookup(parts) : null;
    const context = mode === 'apply' && includeContext ? recognizeContext(parts, matches) : null;
    let conversion = convert(parts, { direction: 'old_to_new' }, matches);
    if (conversion.reason === 'legacy_chain_not_found')
      conversion = current(parts, matches) ?? conversion;
    return { context, conversion };
  }
  return { mode, status, convert, current, recognizeContext, resolve, close: () => db?.close() };
}
function resolveBoundary(result, point, boundary) {
  if (
    !boundary ||
    !point ||
    result.sourceCodes.length !== 1 ||
    result.candidates.some(
      (c) => !c.code || c.chain.length !== (result.direction === 'old_to_new' ? 2 : 3),
    )
  )
    return result;
  const evidence = boundary.check(result.candidates, result.targetDate, point);
  if (boundary.mode === 'apply' && evidence.status === 'unique') {
    const chosen = result.candidates.find((c) => c.code === evidence.code);
    return {
      ...result,
      status: 'exact',
      reason: 'verified_point_boundary',
      selected: chosen,
      boundary: evidence,
    };
  }
  return { ...result, boundary: evidence };
}
