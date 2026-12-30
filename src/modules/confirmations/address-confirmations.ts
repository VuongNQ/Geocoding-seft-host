import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { inputKey } from '../address/index.ts';
import type { Database } from '../database/index.ts';
import type { Candidate } from '../geocoding/index.ts';
import type { Config } from '../shared/index.ts';

type ConfirmedCandidate = Pick<
  Candidate,
  'label' | 'lat' | 'lon' | 'matchLevel' | 'precision' | 'osmType' | 'osmId' | 'administrativeMatch'
> & { confidenceScore: number | null };

interface ConfirmedAddress extends ConfirmedCandidate {
  source: 'operator_confirmation';
  confirmedAt: string;
  reviewOnly: true;
  routingEligible: false;
}

type State = 'disabled' | 'missing_token' | 'ready' | 'unavailable' | 'synthetic_disabled';
type Lookup =
  | { status: State | 'no_match'; confirmedAddress?: undefined }
  | { status: 'found'; confirmedAddress: ConfirmedAddress };

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
const addressKey = (address: string): string => hash(inputKey(address));
const equal = (a: string, b: string): boolean =>
  timingSafeEqual(Buffer.from(hash(a), 'hex'), Buffer.from(hash(b), 'hex'));
const validCandidate = (c: Partial<Candidate> | null | undefined): boolean =>
  Boolean(
    c &&
    typeof c.label === 'string' &&
    c.label.length <= 1000 &&
    c.administrativeMatch !== false &&
    Number.isFinite(c.lat) &&
    Number.isFinite(c.lon) &&
    Math.abs(c.lat!) <= 90 &&
    Math.abs(c.lon!) <= 180 &&
    typeof c.matchLevel === 'string' &&
    typeof c.precision === 'string',
  );

// Unlike the schemas of the imported sources, this one cannot be rebuilt: never drop it.
function createTable(db: Database): Promise<unknown> {
  return db.transaction(async (sql) => {
    // Two servers that start together would both try to create it.
    await sql.query("SELECT pg_advisory_xact_lock(hashtext('geodata.confirmations'))");
    await sql.query('CREATE SCHEMA IF NOT EXISTS confirmations');
    await sql.query(`CREATE TABLE IF NOT EXISTS confirmations.address(
      address_key text PRIMARY KEY, record jsonb NOT NULL)`);
  });
}

const receiptLifetimeMs = 20 * 60 * 1000;

// Selection is operator feedback, not proof of rooftop accuracy. Persist the
// full input-address digest, never propagate a choice to a similar address.
export async function createAddressConfirmations({
  mode = 'off',
  providerMode = 'fixture',
  token = '',
  db = null,
  now = Date.now,
}: {
  mode?: Config['addressConfirmation'];
  providerMode?: Config['provider'];
  token?: string;
  db?: Database | null;
  now?: () => number;
} = {}) {
  let state: State = 'disabled';
  if (mode === 'apply' && ['nominatim', 'off'].includes(providerMode)) {
    if (typeof token !== 'string' || token.length < 24) state = 'missing_token';
    else if (!db) state = 'unavailable';
    else
      state = await createTable(db).then(
        () => 'ready' as const,
        () => 'unavailable' as const,
      );
  } else if (mode === 'apply' && providerMode === 'fixture') state = 'synthetic_disabled';

  const mac = (payload: string): string =>
    createHmac('sha256', token)
      .update('drs-confirmation-v1:' + payload)
      .digest('base64url');
  function receipt(address: string, c: Candidate): string | null {
    if (state !== 'ready' || !validCandidate(c)) return null;
    const candidate: ConfirmedCandidate = {
      label: c.label,
      lat: c.lat,
      lon: c.lon,
      matchLevel: c.matchLevel,
      precision: c.precision,
      osmType: c.osmType ?? null,
      osmId: c.osmId ?? null,
      administrativeMatch: c.administrativeMatch ?? null,
      confidenceScore: c.confidenceScore ?? null,
    };
    const payload = Buffer.from(
      JSON.stringify({ key: addressKey(address), expiresAt: now() + receiptLifetimeMs, candidate }),
    ).toString('base64url');
    return payload + '.' + mac(payload);
  }
  function verify(address: string, value: unknown): ConfirmedCandidate | null {
    if (state !== 'ready' || typeof value !== 'string' || value.length > 7500) return null;
    const parts = value.split('.');
    if (parts.length !== 2 || !equal(mac(parts[0]), parts[1])) return null;
    try {
      const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      if (
        data.key !== addressKey(address) ||
        !Number.isFinite(data.expiresAt) ||
        data.expiresAt <= now() ||
        !validCandidate(data.candidate)
      )
        return null;
      return data.candidate;
    } catch {
      return null;
    }
  }
  async function lookup(address: string): Promise<Lookup> {
    if (state !== 'ready') return { status: state };
    try {
      const [row] = await db!.query<{ record: ConfirmedAddress }>(
        'SELECT record FROM confirmations.address WHERE address_key = $1',
        [addressKey(address)],
      );
      return row ? { status: 'found', confirmedAddress: row.record } : { status: 'no_match' };
    } catch {
      return { status: 'unavailable' };
    }
  }
  return {
    status: () => ({ mode, status: state, receiptLifetimeSeconds: receiptLifetimeMs / 1000 }),
    authorized: (header: unknown): boolean =>
      state === 'ready' &&
      typeof header === 'string' &&
      header.startsWith('Bearer ') &&
      equal(header.slice(7), token),
    issue(address: string, candidate: Candidate): string | null {
      return receipt(address, candidate);
    },
    lookup,
    async confirm(
      address: string,
      value: unknown,
    ): Promise<
      | { status: 'invalid_receipt' | 'unavailable' }
      | { status: 'saved'; confirmedAddress: ConfirmedAddress }
    > {
      const candidate = verify(address, value);
      if (!candidate) return { status: 'invalid_receipt' };
      const record: ConfirmedAddress = {
        ...candidate,
        source: 'operator_confirmation',
        confirmedAt: new Date(now()).toISOString(),
        reviewOnly: true,
        routingEligible: false,
      };
      try {
        await db!.query(
          `INSERT INTO confirmations.address(address_key, record) VALUES ($1, $2)
          ON CONFLICT (address_key) DO UPDATE SET record = excluded.record`,
          [addressKey(address), JSON.stringify(record)],
        );
      } catch {
        return { status: 'unavailable' };
      }
      return { status: 'saved', confirmedAddress: record };
    },
  };
}
