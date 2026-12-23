/*
 * Copyright 2024 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * Static HTTP server for the minified A2UI Explorer build.
 * Serves artifacts from `dist/closure-compiler/browser` during Playwright
 * E2E testing (`test:closure-compiler`) and local verification (`dev:closure-compiler`).
 */
import http from 'http';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../../dist/closure-compiler/browser');
const port = 4200;

const mimeTypes = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.mjs': 'application/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.map': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp',
};

/**
 * Creates an HTTP server to serve static assets with Single-Page Application (SPA) routing fallback.
 *
 * If a requested URL path does not map to a static file on disk (such as deep navigation routes
 * like `/catalog` or `/demo`), this handler falls back to serving `index.html`. This allows the
 * client-side Angular Router to initialize and resolve the route natively within the browser.
 */
const server = http.createServer((req, res) => {
  let pathname = '/';
  try {
    pathname = decodeURIComponent(req.url.split('?')[0]);
  } catch {
    res.writeHead(400, {'Content-Type': 'text/plain'});
    res.end('Bad Request: Malformed URI');
    return;
  }
  let filePath = path.join(distDir, pathname === '/' ? 'index.html' : pathname);
  const relative = path.relative(distDir, filePath);
  const isSafe = !relative.startsWith('..') && !path.isAbsolute(relative);
  if (!isSafe) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(filePath)) {
    const reqExt = path.extname(pathname).toLowerCase();
    const isStaticAsset =
      reqExt &&
      reqExt !== '.html' &&
      (reqExt in mimeTypes || reqExt === '.map' || reqExt === '.mjs');
    if (!isStaticAsset) {
      filePath = path.join(distDir, 'index.html'); // SPA routing fallback
    } else {
      res.writeHead(404, {'Content-Type': 'text/plain'});
      res.end(`Not Found: ${pathname}`);
      return;
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  const contentType = mimeTypes[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(500);
      res.end(`Server Error: ${err.code}`);
    } else {
      res.writeHead(200, {'Content-Type': contentType});
      res.end(content, 'utf-8');
    }
  });
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[Error] Port ${port} is already in use.`);
    console.error(`Another server instance is already running on http://localhost:${port}.`);
    console.error(`Please terminate the process listening on port ${port} and try again.\n`);
  } else {
    console.error('\n[Error] Static server error:', err);
  }
  process.exit(1);
});

server.listen(port, () => {
  console.log(`Static server listening on http://localhost:${port}`);
});

const shutdown = signal => {
  console.log(`\nReceived ${signal}, shutting down server on http://localhost:${port}...`);
  if (typeof server.closeAllConnections === 'function') {
    server.closeAllConnections();
  }
  server.close(() => {
    console.log('Static server closed cleanly.');
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
