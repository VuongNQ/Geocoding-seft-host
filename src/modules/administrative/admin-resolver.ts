import { normalizeAdminNumber, expandAdminPrefix } from '../address/index.ts';
import { getAdministrativeMapping } from './admin-mapping.ts';
import { foldText, normalizeText, toneKey } from '../shared/index.ts';
import type { Database } from '../database/index.ts';
import type {
  AdminBoundary,
  AdminMode,
  CatalogContext,
  CatalogSnapshot,
  Conversion,
  ConvertOptions,
  MappingRow,
  Resolution,
  VerifiedPoint,
  WardRow,
} from './types.ts';

interface MatchOptions {
  relaxedWard?: boolean;
  enhanced?: boolean;
}
// A mapping row that names a former ward with its whole chain.
type FormerWardRow = MappingRow & Record<'old_code' | 'old_district' | 'old_province', string>;
interface Matches {
  oldRows: MappingRow[];
  modernRows: WardRow[];
  strictMatches: FormerWardRow[];
  relaxed: FormerWardRow[];
  oldMatches: FormerWardRow[];
  currentMatches: WardRow[];
}

const type = /^(thành phố|tỉnh|quận|huyện|thị xã|phường|xã|thị trấn|đặc khu)\s+/u;
function name(value: unknown): string {
  const s = normalizeText(value)
    .replace(/^tp\.?\s*/u, '')
    .replace(type, '');
  return ['hcm', 'tphcm', 'tp hcm', 'ho chi minh', 'hồ chí minh city'].includes(s)
    ? 'hồ chí minh'
    : s;
}
function sameName(
  input: unknown,
  expected: unknown,
  { relaxedWard = false, enhanced = false }: MatchOptions = {},
): boolean {
  const a = normalizeText(enhanced ? normalizeAdminNumber(input) : input),
    b = normalizeText(enhanced ? normalizeAdminNumber(expected) : expected);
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
  if (!x || !y) return false;
  if (x === y || (x === foldText(x) && x === foldText(y))) return true;
  return enhanced && x.length === y.length && toneKey(x) === toneKey(y);
}
function matchChain(parts: string[], chain: string[], options?: MatchOptions): boolean {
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
function legacyResult(parts: string[], target?: string): Conversion {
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

function unique<T>(items: T[], key: (item: T) => string): T[] {
  const map = new Map<string, T>();
  for (const v of items) map.set(key(v), v);
  return [...map.values()];
}

export async function createAdminResolver({
  mode = 'legacy',
  db = null,
  boundary,
  enhanced = true,
}: { mode?: AdminMode; db?: Database | null; boundary?: AdminBoundary; enhanced?: boolean } = {}) {
  // The whole catalog is held in memory. Without a snapshot it is unavailable.
  let snapshot: CatalogSnapshot | null = null,
    rows: MappingRow[] = [],
    wards: WardRow[] = [];
  if (['observe', 'apply'].includes(mode) && db) {
    try {
      const [found] = await db.query<CatalogSnapshot>(
        'SELECT revision, date, sha256, source FROM admin.snapshot',
      );
      wards = await db.query<WardRow>(
        'SELECT code, name, province_code, province, resolution FROM admin.ward ORDER BY id',
      );
      rows = await db.query<MappingRow>(
        `SELECT old_code, old_ward, old_district, old_province, new_code, scope, old_alias
        FROM admin.mapping ORDER BY id`,
      );
      if (!found || wards.length !== 3321 || rows.length !== 10618)
        throw new Error('Invalid catalog');
      snapshot = found;
    } catch {
      rows = [];
      wards = [];
    }
  }
  const targetByCode = new Map(wards.map((w) => [w.code, w]));
  const oldByCode = new Map<string, MappingRow[]>(),
    byTarget = new Map<string, MappingRow[]>();
  const oldByProvince = new Map<string, MappingRow[]>(),
    wardByProvince = new Map<string, WardRow[]>();
  function index<T>(map: Map<string, T[]>, province: string, row: T) {
    const k = foldText(name(province));
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(row);
  }
  for (const w of wards) index(wardByProvince, w.province, w);
  for (const row of rows) {
    if (row.old_province) index(oldByProvince, row.old_province, row);
    if (row.old_code) {
      if (!oldByCode.has(row.old_code)) oldByCode.set(row.old_code, []);
      oldByCode.get(row.old_code)!.push(row);
    }
    if (!byTarget.has(row.new_code)) byTarget.set(row.new_code, []);
    byTarget.get(row.new_code)!.push(row);
  }
  const status = () => ({
    mode,
    status:
      mode === 'off'
        ? 'disabled'
        : mode === 'legacy'
          ? 'ready'
          : snapshot
            ? 'ready'
            : 'unavailable',
    snapshot,
    ...(snapshot && { wards: wards.length, mappings: rows.length }),
    boundary: boundary?.status() ?? { mode: 'off', status: 'disabled' },
  });
  function lookup(parts: string[]): Matches {
    const provinceKey = foldText(name(parts.at(-1)));
    const oldRows = oldByProvince.get(provinceKey) ?? [];
    const modernRows = wardByProvince.get(provinceKey) ?? [];
    const provinceRows = oldRows.filter((r): r is FormerWardRow =>
      Boolean(r.old_code && r.old_district && r.old_province),
    );
    const matchesOld = (r: FormerWardRow, relaxedWard = false) =>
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
  function convert(
    parts: string[],
    { direction = 'auto', sourceDate, targetDate, point }: ConvertOptions = {},
    matches?: Matches | null,
  ): Conversion {
    if (mode === 'off') return { status: 'disabled', candidates: [] };
    if (mode === 'legacy') {
      if (direction === 'new_to_old' || sourceDate || targetDate)
        return { status: 'unresolved', reason: 'legacy_snapshot_only', candidates: [] };
      return legacyResult(parts);
    }
    if (!snapshot) return { status: 'unresolved', reason: 'catalog_unavailable', candidates: [] };
    const legacyDate = '2025-06-30',
      currentDate = snapshot!.date;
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
      snapshot: snapshot!,
      candidates: [],
    };
    if (!dir || (sourceDate && sourceDate !== dates[0]) || (targetDate && targetDate !== dates[1]))
      return { ...base, status: 'unresolved', reason: 'unsupported_or_unknown_source_snapshot' };
    if (dir === 'old_to_new') {
      if (!oldCodes.length)
        return { ...base, status: 'unresolved', reason: 'legacy_chain_not_found' };
      const relations = oldCodes.flatMap((code) => oldByCode.get(code)!);
      const candidates = unique(
        relations.map((r) => {
          const w = targetByCode.get(r.new_code)!;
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
          : sourceRow.old_alias!;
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
              catalog: snapshot!.sha256,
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
        chain: [r.old_ward, r.old_district, r.old_province].filter(Boolean) as string[],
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
  function current(parts: string[], found?: Matches | null): Conversion | null {
    if (!snapshot || parts.length < 2 || !/^(phường|xã|đặc khu)\s+/iu.test(parts.at(-2)!))
      return null;
    const matches = (found ?? lookup(parts)).currentMatches;
    if (matches.length !== 1) return null;
    const w = matches[0],
      chain = [w.name, w.province];
    return {
      status: 'current',
      sourceDate: snapshot!.date,
      snapshot: snapshot!,
      candidates: [
        { code: w.code, provinceCode: w.province_code, chain, resolution: w.resolution },
      ],
      mapping: {
        former: parts.slice(-2),
        current: chain,
        source: { catalog: snapshot!.sha256, reference: true },
      },
    };
  }
  function recognizeContext(parts: string[], found?: Matches | null): CatalogContext | null {
    if (!snapshot || !enhanced || parts.length < 2) return null;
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
      (r) => normalizeText(r.old_district),
    );
    if (districts.length === 1)
      return {
        chain: [districts[0].old_district!, districts[0].old_province!],
        levels: ['district', 'city'],
      };
    if (current.length === 1)
      return { chain: [current[0].name, current[0].province], levels: ['ward', 'city'] };
    const provinces = unique(
      [...old.map((r) => r.old_province!), ...modern.map((w) => w.province)],
      (v) => foldText(name(v)),
    );
    if (provinces.length === 1) return { chain: provinces, levels: ['city'] };
    return null;
  }
  // Keep matched rows local to this request. No cache of customer addresses.
  function resolve(
    parts: string[],
    { includeContext = true }: { includeContext?: boolean } = {},
  ): Resolution {
    const matches = snapshot ? lookup(parts) : null;
    const context = mode === 'apply' && includeContext ? recognizeContext(parts, matches) : null;
    let conversion = convert(parts, { direction: 'old_to_new' }, matches);
    if (conversion.reason === 'legacy_chain_not_found')
      conversion = current(parts, matches) ?? conversion;
    return { context, conversion };
  }
  return { mode, status, convert, current, recognizeContext, resolve };
}
function resolveBoundary(
  result: Conversion & { sourceCodes: string[] },
  point: VerifiedPoint | null | undefined,
  boundary: AdminBoundary | undefined,
): Conversion {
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
