import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import express from 'express';
import compression from 'compression';
import dotenv from 'dotenv';
import { withAccount } from './lib/store.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
dotenv.config({ path: path.join(root, '.env'), quiet: true });

export async function createGateway({ dev = false, appDir = path.join(root, 'dist') } = {}) {
  const { app: submission } = await import('./index.mjs');
  const app = express();
  const server = createServer(app);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    res.set('X-Frame-Options', 'DENY');
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.headers.host || '')) {
      return res.status(403).send('仅限本机访问。');
    }
    next();
  });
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
  if (dev) {
    const { createServer: createVite } = await import('vite');
    const vite = await createVite({
      root,
      server: { middlewareMode: true, hmr: { server }, cors: false,
        fs: { deny: ['.env', '.env.*', '**/server/**', '**/.git/**', '**/*.{crt,pem}'] } },
    });
    app.use(vite.middlewares);
    server.once('close', () => vite.close());
  } else {
    app.use(compression());
    app.use(express.static(appDir));
  }
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await createGateway({ dev: process.argv.includes('--dev') });
  server.listen(Number(process.env.PORT || 8010), '127.0.0.1', () => {
    console.log('知刊 · http://127.0.0.1:' + server.address().port);
  });
}
