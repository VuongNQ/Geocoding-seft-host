import type { IncomingMessage, ServerResponse } from 'node:http';
import { NominatimError } from '../geocoding/index.ts';

const MAX_BODY_BYTES = 8192;
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  // form-action does not fall back to default-src.
  'Content-Security-Policy':
    "default-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export function setSecurityHeaders(response: ServerResponse): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
}

export function send(response: ServerResponse, status: number, data: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

// The envelope of 101-hds-drs-map, used by /api/geocode.
export function sendEnvelope(
  response: ServerResponse,
  code: number,
  message: string,
  data: unknown = null,
): void {
  send(response, code, { code, message, data });
}

export function sendBusy(response: ServerResponse): void {
  response.setHeader('Retry-After', '2');
  send(response, 429, { error: 'busy' });
}

// The geocoder failed or ran out of time part-way and nothing was found so far.
export function sendIncomplete(response: ServerResponse, reason: string): void {
  response.setHeader('Retry-After', '2');
  send(response, 503, { error: 'search_incomplete', reason });
}

// Without the message, which may hold a customer address.
export function logInternalError(error: unknown): void {
  const { name, code, stack } = error instanceof Error ? (error as NodeJS.ErrnoException) : {};
  const frames = stack?.split('\n').filter((line) => /^\s+at /.test(line)) ?? [];
  console.error(['Internal error: ' + (code ?? name ?? typeof error), ...frames].join('\n'));
}

export function sendFailure(response: ServerResponse, error: unknown, extra: object = {}): void {
  if (!(error instanceof NominatimError)) {
    logInternalError(error);
    return send(response, 500, { ...extra, error: 'internal_error' });
  }
  const disabled = error.details.reason === 'geocoder_disabled';
  return send(response, 503, {
    ...extra,
    error: disabled ? 'geocoder_disabled' : 'geocoder_unavailable',
    ...error.details,
  });
}

// Aborts when the client disconnects before the response is complete.
export function disconnectSignal(response: ServerResponse): AbortSignal {
  const controller = new AbortController();
  response.once('close', () => {
    if (!response.writableFinished) controller.abort();
  });
  return controller.signal;
}

// data is any: the routes validate it.
type JsonBody =
  | { data: any; status?: undefined; error?: undefined }
  | { data?: undefined; status: number; error: 'request_too_large' | 'invalid_json' };

// Returns {data}, or {status, error} when the body cannot be used.
export async function readJson(request: IncomingMessage): Promise<JsonBody> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      request.resume();
      return { status: 413, error: 'request_too_large' };
    }
    chunks.push(chunk);
  }
  try {
    return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { status: 400, error: 'invalid_json' };
  }
}

// Concurrent callers share one call, and its outcome (also a failure) is reused for ttlMs.
export function shareFor<T>(
  ttlMs: number,
  load: () => Promise<T>,
  now: () => number = Date.now,
): () => Promise<T> {
  let pending: Promise<T> | null = null;
  let expiresAt = 0;
  return () => {
    if (!pending || now() >= expiresAt) {
      expiresAt = Infinity;
      pending = load();
      const settled = () => {
        expiresAt = now() + ttlMs;
      };
      pending.then(settled, settled);
    }
    return pending;
  };
}
