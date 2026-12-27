#!/usr/bin/env node
import worker from './src/worker.js';
/**
 * SPREAD (spread.haking.tr) — Zero-Dependency Local Development & Live Proxy Server
 *
 * Serves static project files AND mirrors the exact Cloudflare Pages Functions:
 *   - GET /api/market  (live CSFloat + Steam + Youpin898 aggregator, 5m in-memory cache)
 *   - GET /api/fx      (live USD/TRY/CNY/EUR FX rates, 1h in-memory cache)
 *
 * Usage:
 *   node server.mjs
 *   PORT=8788 node server.mjs
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8'
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https://community.akamai.steamstatic.com https://community.cloudflare.steamstatic.com https://raw.githubusercontent.com",
    "connect-src 'self' https://open.er-api.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'"
  ].join('; ')
};

// Share the production aggregation, verification and lookup code locally.
const cacheStore = new Map();
const context = {
  waitUntil: task => task.catch(() => {}),
  cache: {
    async match(request) {
      const hit = cacheStore.get(request.url);
      if (hit?.expires > Date.now()) return new Response(hit.body, { headers: hit.headers });
    },
    async put(request, response) {
      const ttl = Number(response.headers.get('cache-control')?.match(/max-age=(\d+)/)?.[1] || 0);
      if (cacheStore.size >= 80) cacheStore.delete(cacheStore.keys().next().value);
      cacheStore.set(request.url, { headers: response.headers, body: await response.arrayBuffer(), expires: Date.now() + ttl * 1000 });
    }
  }
};
const ASSETS = {
  async fetch(request) {
    const name = new URL(request.url).pathname;
    if (!['/data/catalog.json', '/data/market-snapshot.json'].includes(name)) return new Response(null, { status: 404 });
    return new Response(await fs.readFile(path.join(PUBLIC_DIR, name)));
  }
};

  const BLOCKED_PREFIXES = ['/scripts/', '/functions/', '/src/', '/.git', '/.github/', '/server.mjs'];

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
      const pathname = decodeURIComponent(reqUrl.pathname);

      if (pathname.startsWith('/api/') && req.method === 'GET') {
        const response = await worker.fetch(new Request(reqUrl), { ASSETS }, context);
        res.writeHead(response.status, { ...SECURITY_HEADERS, ...Object.fromEntries(response.headers) });
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, SECURITY_HEADERS);
        res.end('Method Not Allowed');
        return;
      }

      if (BLOCKED_PREFIXES.some((p) => pathname.startsWith(p))) {
        res.writeHead(403, SECURITY_HEADERS);
        res.end('Forbidden');
        return;
      }

      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const resolved = path.resolve(PUBLIC_DIR, safeRel);
      if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
        res.writeHead(403, SECURITY_HEADERS);
        res.end('Forbidden');
        return;
      }

      let filePath = resolved;
      try {
        const stat = await fs.stat(filePath);
        if (stat.isDirectory()) {
          filePath = path.join(filePath, 'index.html');
        }
      } catch {
        // Clean SPA route fallback matching Cloudflare not_found_handling = "single-page-application"
        if (['/masa', '/hesaplayici', '/calculator', '/cashout', '/nakit', '/steam-nakit', '/tarayici', '/scanner', '/takip', '/tracker', '/akademi', '/academy', '/about', '/hakkinda'].includes(pathname)) {
          filePath = path.join(PUBLIC_DIR, 'index.html');
        } else {
          res.writeHead(404, SECURITY_HEADERS);
          res.end('Not Found');
          return;
        }
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const buf = await fs.readFile(filePath);

      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(buf);
      }
    } catch (err) {
      res.writeHead(500, SECURITY_HEADERS);
      res.end('Internal Server Error');
    }
  });

  server.listen(PORT, HOST, () => {
    console.log(`\n  SPREAD — CS2 Arbitrage Terminal (spread.haking.tr)`);
    console.log(`  Local Live Server: http://${HOST}:${PORT}`);
    console.log(`  Live API Endpoints: /api/market | /api/fx\n`);
  });
