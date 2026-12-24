import { DatabaseSync } from 'node:sqlite';

export function key(value) {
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

// The database is immutable for the lifetime of the server; restart after an import.
export function createObserver(path, enabled = true) {
  let db;
  let snapshot;
  let lookup;
  if (enabled) {
    try {
      db = new DatabaseSync(path, { readOnly: true });
      snapshot = db.prepare('SELECT date, sha256 FROM snapshot').get();
      if (!snapshot) throw new Error('Empty snapshot');
      lookup = db.prepare(`SELECT p.id, p.name, p.code, p.parents, max(a.exact = ?) AS exactMatch
        FROM alias a JOIN place p ON p.id = a.place_id
        WHERE a.folded = ? GROUP BY p.id`);
    } catch {
      db?.close();
      db = null;
    }
  }

  function observe(plan) {
    const empty = {
      mode: 'observe',
      status: 'no_match',
      snapshot: snapshot ?? null,
      candidates: [],
      total: 0,
    };
    if (!enabled) return { ...empty, mode: 'off', status: 'disabled' };
    if (!db) return { ...empty, status: 'unavailable' };
    try {
      const parts = plan.parts ?? plan.normalized.split(', ').filter(Boolean);
      for (const [index, term] of parts.entries()) {
        if (plan.parsed?.detailIndexes.includes(index)) continue;
        const search = key(term);
        const rows = lookup.all(search.exact, search.folded);
        if (!rows.length) continue;
        const contexts = parts.slice(index + 1);
        if (plan.areas) contexts.push(...plan.areas.current);
        const contextKey = (name) => {
          const folded = key(name).folded;
          return [
            'ho chi minh',
            'ho chi minh city',
            'ho chi minh city (hcmc)',
            'hcm',
            'tphcm',
            'tp hcm',
          ].includes(folded)
            ? 'ho chi minh'
            : folded;
        };
        const expected = new Set(contexts.map(contextKey));
        const candidates = rows.map((row) => {
          const parents = JSON.parse(row.parents);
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
    status: () => ({
      mode: enabled ? 'observe' : 'off',
      status: !enabled ? 'disabled' : db ? 'ready' : 'unavailable',
      snapshot: snapshot ?? null,
    }),
    close: () => db?.close(),
  };
}
