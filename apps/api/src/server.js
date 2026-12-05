import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createDb } from './db/prisma.js';
import { createApp } from './app.js';

const db = createDb();
const app = createApp({ db });
// Prefer path relative to this file; fallback for Docker WORKDIR=/app/apps/api
const webDistCandidates = [
  fileURLToPath(new URL('../../web/dist', import.meta.url)),
  join(process.cwd(), '../web/dist'),
  join(process.cwd(), '../../web/dist'),
];
const webDist = webDistCandidates.find(path => existsSync(join(path, 'index.html')));
if (webDist) {
  app.use(express.static(webDist));
  app.get('/{*path}', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(join(webDist, 'index.html'));
  });
  console.log(`Serving UI from ${webDist}`);
} else {
  console.warn('UI dist not found; only /api routes are available.');
}
const port = Number(process.env.PORT || 3001);
const host = process.env.HOST || '127.0.0.1';
const server = app.listen(port, host, () => {
  console.log(`Clinical API: http://${host}:${port}`);
});
// Default host 127.0.0.1 (local). In Docker set HOST=0.0.0.0.

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => server.close(async () => { await db.$disconnect(); process.exit(0); }));
}
