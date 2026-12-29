import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  disconnectSignal,
  logInternalError,
  readJson,
  send,
  sendBusy,
  sendEnvelope,
  sendFailure,
} from './http.ts';

export type RouteHandler = (request: IncomingMessage, response: ServerResponse) => unknown;
export interface JsonContext {
  request: IncomingMessage;
  response: ServerResponse;
  // The request body: the handlers validate it.
  data: any;
  signal: AbortSignal;
}
type BodyError = { status: number; error: 'request_too_large' | 'invalid_json' };

// How a route reports the errors found before and around its handler.
interface ErrorReplies {
  unauthorized(response: ServerResponse): void;
  notJson(response: ServerResponse): void;
  busy(response: ServerResponse): void;
  badBody(response: ServerResponse, problem: BodyError): void;
  failed(response: ServerResponse, error: unknown): void;
}

const plainErrors: ErrorReplies = {
  unauthorized: (response) => send(response, 401, { error: 'invalid_api_key' }),
  notJson: (response) => send(response, 415, { error: 'expected_json' }),
  busy: sendBusy,
  badBody: (response, { status, error }) => send(response, status, { error }),
  failed: sendFailure,
};

// The envelope of 101-hds-drs-map, used by /api/geocode.
export const envelopeErrors: ErrorReplies = {
  unauthorized: (response) => sendEnvelope(response, 401, 'Invalid API key'),
  notJson: (response) => sendEnvelope(response, 415, 'Expected application/json'),
  busy(response) {
    response.setHeader('Retry-After', '2');
    sendEnvelope(response, 429, 'Service busy');
  },
  badBody(response, { error }) {
    if (error === 'request_too_large') return sendEnvelope(response, 413, 'Request too large');
    const errors = [{ loc: ['body'], msg: 'invalid JSON' }];
    return sendEnvelope(response, 422, 'Cannot process the given data', { errors });
  },
  failed(response, error) {
    logInternalError(error);
    sendEnvelope(response, 500, 'Internal server error');
  },
};

const isJson = (request: IncomingMessage): boolean =>
  request.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json';

// Every JSON route goes through the same steps, and all of them share maxRequests.
export function createJsonRoute({
  apiKey,
  maxRequests,
}: {
  apiKey: { authorized(header: unknown): boolean };
  maxRequests: number;
}) {
  // Bodies being read and requests joined to an identical one also count here.
  let active = 0;

  return function jsonRoute(
    handle: (context: JsonContext) => unknown,
    { needsApiKey = true, errors = plainErrors } = {},
  ): RouteHandler {
    return async (request, response) => {
      if (needsApiKey && !apiKey.authorized(request.headers['x-api-key'])) {
        return errors.unauthorized(response);
      }
      if (!isJson(request)) return errors.notJson(response);
      if (active >= maxRequests) return errors.busy(response);
      active++;
      const signal = disconnectSignal(response);
      try {
        const body = await readJson(request);
        if (body.error) return errors.badBody(response, body);
        return await handle({ request, response, data: body.data, signal });
      } catch (error) {
        if (signal.aborted) return;
        return errors.failed(response, error);
      } finally {
        active--;
      }
    };
  };
}
