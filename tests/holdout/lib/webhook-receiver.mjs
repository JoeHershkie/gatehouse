import http from 'node:http';
import crypto from 'node:crypto';
import { ENV } from './client.mjs';

export async function startWebhookReceiver() {
  const routes = new Map();
  const received = [];
  const openSockets = new Set();

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = JSON.parse(rawBody);
      } catch {
        json = null;
      }
      const urlPath = (req.url || '/').split('?')[0];
      const record = {
        method: req.method,
        path: urlPath,
        headers: req.headers,
        rawBody,
        json,
        receivedAt: Date.now(),
      };
      received.push(record);

      const handler = routes.get(urlPath);
      if (handler) {
        handler(record, req, res);
      } else {
        res.statusCode = 200;
        res.end('ok');
      }
    });
  });

  server.on('connection', (sock) => {
    openSockets.add(sock);
    sock.on('close', () => openSockets.delete(sock));
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '0.0.0.0', resolve);
  });

  const { port } = server.address();
  const host = ENV.WEBHOOK_RECEIVER_HOST || '127.0.0.1';

  return {
    port,
    host,
    received,
    url(path = '/hook') {
      const p = path.startsWith('/') ? path : `/${path}`;
      return `http://${host}:${port}${p}`;
    },
    on(path, handler) {
      routes.set(path, handler);
    },
    forPath(path) {
      return received.filter((r) => r.path === path);
    },
    async waitFor(predicate, timeoutMs = 10000, pollMs = 100) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const matches = received.filter(predicate);
        if (matches.length > 0) return matches;
        await new Promise((r) => setTimeout(r, pollMs));
      }
      return received.filter(predicate);
    },
    async waitForCount(predicate, count, timeoutMs = 15000, pollMs = 100) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const matches = received.filter(predicate);
        if (matches.length >= count) return matches;
        await new Promise((r) => setTimeout(r, pollMs));
      }
      return received.filter(predicate);
    },
    async close() {
      for (const s of openSockets) {
        try {
          s.destroy();
        } catch {}
      }
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

export function verifyWebhookSignature(record, secret) {
  const ts = record.headers['x-gatehouse-timestamp'];
  const sig = record.headers['x-gatehouse-signature'];
  if (!ts || !sig) return { ok: false, reason: 'missing headers', ts, sig };
  const match = /^sha256=([0-9a-f]{64})$/.exec(String(sig));
  if (!match) return { ok: false, reason: `bad signature format: ${sig}`, ts, sig };
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${ts}.${record.rawBody}`)
    .digest('hex');
  return {
    ok: expected === match[1],
    expected: `sha256=${expected}`,
    actual: sig,
    ts,
  };
}
