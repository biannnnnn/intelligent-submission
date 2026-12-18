import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import express from 'express';
import dotenv from 'dotenv';
import { withAccount } from './lib/store.mjs';
import { listen, localOnly } from '../shared/local-http.mjs';

export async function createApiServer() {
  const { app: submission } = await import('./index.mjs');
  const app = express();
  app.disable('x-powered-by');
  app.use(localOnly);
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host) {
      return res.status(403).json({ error: '请求来源不一致。' });
    }
    // The random local capability separates browser profiles without a login server.
    const key = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '')?.[1];
    if (!key) return res.status(401).json({ error: '无法识别当前工作区，请刷新页面。' });
    withAccount(key, next);
  });
  app.use(submission);
  return createServer(app);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  dotenv.config({ path: path.join(root, '.env'), quiet: true });
  // Relative storage settings historically resolved from the application package.
  for (const key of ['SUBMISSION_STORAGE_DIR', 'SUBMISSION_RANKER_HOME']) {
    if (process.env[key]) process.env[key] = path.resolve(root, process.env[key]);
  }
  listen(await createApiServer(), Number(process.env.API_PORT || 8011), '知刊后端');
}
