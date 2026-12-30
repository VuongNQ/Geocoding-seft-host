import type { Database } from '../database/index.ts';
import type { Provider } from '../geocoding/index.ts';

const LABEL = 'osm_version';
const DATA_UPDATED = 'osm_data_updated';

export type OsmVersion = Awaited<ReturnType<typeof createOsmVersion>>;

// Which OSM data the cached results come from: a label that operators change in the database,
// and the date that Nominatim reports. Both are read again while the server runs.
export async function createOsmVersion({
  provider,
  db,
  initialLabel,
  intervalMs = 60_000,
  retryMs = 5000,
}: {
  provider: Pick<Provider, 'mode' | 'status'>;
  // Null without a database: the label is then always initialLabel.
  db: Database | null;
  initialLabel: string;
  intervalMs?: number;
  retryMs?: number;
}) {
  let label = db ? undefined : initialLabel;
  let dataUpdated: string | undefined;
  let stored: string | undefined;
  let tableReady = false;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  // Operator data, like the confirmations: never drop this schema.
  async function createTable(): Promise<void> {
    await db!.transaction(async (sql) => {
      await sql.query("SELECT pg_advisory_xact_lock(hashtext('geodata.settings'))");
      await sql.query('CREATE SCHEMA IF NOT EXISTS settings');
      await sql.query(`CREATE TABLE IF NOT EXISTS settings.app(
        key text PRIMARY KEY, value text NOT NULL)`);
      await sql.query('INSERT INTO settings.app VALUES ($1, $2) ON CONFLICT DO NOTHING', [
        LABEL,
        initialLabel,
      ]);
    });
    tableReady = true;
  }

  async function readSettings(): Promise<void> {
    if (!db) return;
    if (!tableReady) await createTable();
    const rows = await db.query<{ key: string; value: string }>(
      'SELECT key, value FROM settings.app WHERE key IN ($1, $2)',
      [LABEL, DATA_UPDATED],
    );
    const values = new Map(rows.map((row) => [row.key, row.value]));
    label = values.get(LABEL)?.trim() ?? label ?? initialLabel;
    stored = values.get(DATA_UPDATED);
    // The last known date serves the cache while Nominatim is off or not answering yet.
    if (provider.mode === 'off') dataUpdated = stored;
    else dataUpdated ??= stored;
  }

  async function readNominatim(): Promise<void> {
    if (provider.mode === 'off') return;
    // Empty when Nominatim does not know the date.
    dataUpdated = (await provider.status()).dataUpdated ?? '';
    if (!db || !tableReady || dataUpdated === stored) return;
    await db.query(
      `INSERT INTO settings.app VALUES ($1, $2)
      ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      [DATA_UPDATED, dataUpdated],
    );
    stored = dataUpdated;
  }

  const known = () => label !== undefined && dataUpdated !== undefined;
  // A failure keeps the last known values.
  const ignore = () => {};

  async function poll(): Promise<void> {
    await readNominatim().catch(ignore);
    if (stopped) return;
    timer = setTimeout(
      async () => {
        await readSettings().catch(ignore);
        await poll();
      },
      known() ? intervalMs : retryMs,
    );
    // Does not keep the process alive.
    timer.unref();
  }

  await readSettings().catch((error) => {
    console.error('Cannot read the OSM version from the database:', error.message);
  });
  // In the background: the server starts without Nominatim.
  void poll();

  return {
    // Null until both parts are known: results of unknown data must not be reused.
    current: () => (known() ? { label: label!, dataUpdated: dataUpdated || null } : null),
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
