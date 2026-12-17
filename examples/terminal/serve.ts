import { cp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
};
const RELOAD = `<script>new EventSource('/__reload').onmessage = () => location.reload();</script>`;
const INTERVAL = 100;

/**
 * Serves a directory with live reload: the page loads again when a file changes.
 * Resolves with the URL. The server does not keep the process alive.
 */
export function serve(root: string, port = 0): Promise<string> {
  const clients = new Set<ServerResponse>();
  let last = '';
  // A timer looks for the changes, because a file watcher keeps the process alive.
  setInterval(async () => {
    try {
      const names = await readdir(root);
      const stats = await Promise.all(names.map((name) => stat(path.join(root, name))));
      const state = stats.map((item, i) => `${names[i]}:${item.mtimeMs}:${item.size}`).join('|');
      if (last && state !== last) {
        clients.forEach((client) => client.write('data: reload\n\n'));
      }
      last = state;
    } catch {
      // A file went away between the two reads: the next look sees the new state.
    }
  }, INTERVAL).unref();

  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname === '/__reload') {
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      response.write('\n');
      clients.add(response);
      request.on('close', () => clients.delete(response));
      return;
    }
    const file = path.join(root, pathname === '/' ? 'index.html' : pathname);
    try {
      const type = TYPES[path.extname(file)] ?? 'text/plain';
      const body = await readFile(file);
      const html = type === 'text/html';
      response.writeHead(200, {
        'content-type': `${type}; charset=utf-8`,
        'cache-control': 'no-store',
      });
      response.end(html ? body.toString().replace('</body>', `${RELOAD}</body>`) : body);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  return new Promise((resolve) => {
    server.listen(port, 'localhost', () => {
      server.unref();
      resolve(`http://localhost:${(server.address() as AddressInfo).port}`);
    });
  });
}

/**
 * Starts the task list of the terminal examples on a new copy of the site, so a
 * recording does not change the files of the repository. Resolves with the directory of
 * the copy and the URL.
 */
export async function startSite(): Promise<{ root: string; url: string }> {
  const root = path.join(os.tmpdir(), 'autokast-examples', 'tasks');
  await rm(root, { recursive: true, force: true });
  await cp(path.join(import.meta.dirname, 'site'), root, { recursive: true });
  return { root, url: await serve(root) };
}
