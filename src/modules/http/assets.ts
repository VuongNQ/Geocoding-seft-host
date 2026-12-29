import { readFile } from 'node:fs/promises';
import type { RouteHandler } from './json-route.ts';

const ASSETS = [
  ['/', 'index.html', 'text/html'],
  ['/app.js', 'app.js', 'text/javascript'],
  ['/styles.css', 'styles.css', 'text/css'],
];

// The files of the page, read once at startup.
export function loadAssets(): Promise<[string, RouteHandler][]> {
  return Promise.all(
    ASSETS.map(async ([path, file, type]): Promise<[string, RouteHandler]> => {
      const data = await readFile(new URL('../../../public/' + file, import.meta.url));
      const headers = { 'Content-Type': type + '; charset=utf-8' };
      return ['GET ' + path, (_request, response) => response.writeHead(200, headers).end(data)];
    }),
  );
}
