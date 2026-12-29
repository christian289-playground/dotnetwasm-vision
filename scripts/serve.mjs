import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { once } from 'node:events';

import project from '../package.json' with { type: 'json' };

const base = `/${project.name}/`;
const root = resolve('artifacts/site');
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.glb': 'model/gltf-binary', '.txt': 'text/plain; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.json': 'application/json', '.woff2': 'font/woff2'
};

export async function serve(port = 0) {
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0];
    const file = resolve(root, path.slice(base.length) + (path.endsWith('/') ? 'index.html' : ''));
    if (!path.startsWith(base) || !file.startsWith(root + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).on('error', () => res.destroy()).pipe(res);
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${server.address().port}${base}` };
}

if (import.meta.main) console.log((await serve(Number(process.env.PORT || 4173))).url);
