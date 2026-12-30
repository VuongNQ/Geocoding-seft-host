import type { Database } from '../database/index.ts';
import type { GeonamesObservation, ObservedPlan, SourceStatus } from './types.ts';

interface PlaceRow {
  id: number;
  name: string;
  code: string;
  // JSON array of names.
  parents: string;
  exactMatch: boolean;
}

export function key(value: string): { exact: string; folded: string } {
  const exact = value
    .normalize('NFC')
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(
      /^(thành phố|thị xã|thị trấn|đặc khu|khu phố|phường|huyện|quận|tỉnh|xã|thôn|ấp|làng|bản|xóm)\s+/u,
      '',
    );
  const folded = exact
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replaceAll('đ', 'd')
    .replace(
      /^(thanh pho|thi xa|thi tran|dac khu|khu pho|phuong|huyen|quan|tinh|xa|thon|ap|lang|ban|xom)\s+/u,
      '',
    );
  return { exact, folded };
}

// Compare parent names across sources, which spell Hồ Chí Minh City differently.
export function contextKey(name: string): string {
  const { folded } = key(name);
  return ['ho chi minh city', 'ho chi minh city (hcmc)', 'hcm', 'tphcm', 'tp hcm'].includes(folded)
    ? 'ho chi minh'
    : folded;
}

// The data must not change for the lifetime of the server; restart after an import.
export async function createObserver(db: Database | null, enabled = true) {
  let snapshot: GeonamesObservation['snapshot'] | undefined;
  if (enabled && db) {
    try {
      [snapshot] = await db.query<NonNullable<GeonamesObservation['snapshot']>>(
        'SELECT date, sha256 FROM geonames.snapshot',
      );
    } catch {
      /* reported as unavailable */
    }
  }
  const lookup = (exact: string, folded: string) =>
    db!.query<PlaceRow>(
      `SELECT p.id::float8 AS id, p.name, p.code, p.parents, bool_or(a.exact = $1) AS "exactMatch"
      FROM geonames.alias a JOIN geonames.place p ON p.id = a.place_id
      WHERE a.folded = $2 GROUP BY p.id`,
      [exact, folded],
    );

  async function observe(plan: ObservedPlan): Promise<GeonamesObservation> {
    const empty: GeonamesObservation = {
      mode: 'observe',
      status: 'no_match',
      snapshot: snapshot ?? null,
      candidates: [],
      total: 0,
    };
    if (!enabled) return { ...empty, mode: 'off', status: 'disabled' };
    if (!snapshot) return { ...empty, status: 'unavailable' };
    try {
      const parts = plan.parts ?? plan.normalized.split(', ').filter(Boolean);
      for (const [index, term] of parts.entries()) {
        if (plan.parsed?.detailIndexes.includes(index)) continue;
        const search = key(term);
        const rows = await lookup(search.exact, search.folded);
        if (!rows.length) continue;
        const contexts = parts.slice(index + 1);
        if (plan.areas) contexts.push(...plan.areas.current);
        const expected = new Set(contexts.map(contextKey));
        const candidates = rows.map((row): GeonamesObservation['candidates'][number] => {
          const parents: string[] = JSON.parse(row.parents);
          const matchedParents = parents.filter((name) => expected.has(contextKey(name)));
          return {
            id: row.id,
            name: row.name,
            featureCode: row.code,
            parents,
            matchedParents,
            nameMatch: row.exactMatch ? 'name_or_alias' : 'accent_folded',
          };
        });
        candidates.sort(
          (a, b) =>
            b.matchedParents.length - a.matchedParents.length ||
            Number(b.nameMatch === 'name_or_alias') - Number(a.nameMatch === 'name_or_alias') ||
            a.id - b.id,
        );
        return {
          ...empty,
          status: rows.length > 1 ? 'ambiguous' : 'found',
          term,
          parentFallback: index > 0,
          total: rows.length,
          candidates: candidates.slice(0, 5),
        };
      }
      return empty;
    } catch {
      return { ...empty, status: 'unavailable' };
    }
  }

  return {
    observe,
    status: (): Pick<GeonamesObservation, 'mode' | 'snapshot'> & { status: SourceStatus } => ({
      mode: enabled ? 'observe' : 'off',
      status: !enabled ? 'disabled' : snapshot ? 'ready' : 'unavailable',
      snapshot: snapshot ?? null,
    }),
  };
}
