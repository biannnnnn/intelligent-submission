import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, request } from 'node:http';
import { existsSync } from 'node:fs';
import express from 'express';
import compression from 'compression';
import { listen, localOnly } from '../shared/local-http.mjs';

const root = fileURLToPath(new URL('./', import.meta.url));

export async function createWebServer({ dev = false, appDir = path.join(root, 'dist'), apiPort = Number(process.env.API_PORT || 8011) } = {}) {
  if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) throw new Error('API_PORT 配置无效。');
  const app = express();
  const server = createServer(app);
  app.disable('x-powered-by');
  app.use(localOnly);
  app.use('/api', (req, res) => {
    // Stream multipart uploads and downloads. The API validates the original Host and Origin.
    const headers = {};
    for (const key of ['host', 'origin', 'authorization', 'content-type', 'content-length', 'accept']) {
      if (req.headers[key] !== undefined) headers[key] = req.headers[key];
    }
    const upstream = request({
      host: '127.0.0.1', port: apiPort, path: req.originalUrl, method: req.method, headers,
    }, response => {
      const downstream = { ...response.headers };
      delete downstream.connection;
      delete downstream['keep-alive'];
      delete downstream['transfer-encoding'];
      res.writeHead(response.statusCode, downstream);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.on('error', () => {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      res.status(502).set('Cache-Control', 'no-store').json({ error: '无法连接投稿后端，请检查后端服务和 API_PORT 配置。' });
    });
    // A closed browser tab must cancel the active workflow on the API server.
    res.on('close', () => {
      if (!res.writableFinished) upstream.destroy();
    });
    req.pipe(upstream);
  });

  if (dev) {
    const vite = await import('vite');
    const compiler = await vite.createServer({
      root,
      server: {
        middlewareMode: true, hmr: { server }, cors: false,
        fs: {
          allow: [root, path.resolve(root, '../shared'), path.resolve(root, '../../../node_modules')],
          deny: ['.env', '.env.*', '**/server/**', '**/.git/**', '**/*.{crt,pem}'],
        },
      },
    });
    app.use(compiler.middlewares);
    server.once('close', () => compiler.close());
  } else {
    if (!existsSync(path.join(appDir, 'index.html'))) throw new Error('请先运行 npm run build 构建前端。');
    app.use(compression());
    app.use(express.static(appDir));
  }
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8010);
  if (port === Number(process.env.API_PORT || 8011)) throw new Error('PORT 和 API_PORT 必须使用不同的端口。');
  listen(await createWebServer({ dev: process.argv.includes('--dev') }), port, '知刊前端');
}
