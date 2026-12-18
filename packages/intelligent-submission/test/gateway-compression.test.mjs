import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { createApiServer } from '../server/gateway.mjs';
import { createWebServer } from '../frontend/web.mjs';

const listen = async server => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
};
const request = (url, encoding) => new Promise((resolve, reject) => {
  const req = get(url, { headers: { 'Accept-Encoding': encoding } }, res => {
    const chunks = [];
    res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    res.on('error', reject);
  });
  req.on('error', reject);
});

test('frontend compresses static assets and proxies authenticated API streams independently', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'submission-gzip-'));
  const body = 'console.log("large asset");\n'.repeat(2000);
  const appDir = path.join(dir, 'public');
  await mkdir(path.join(appDir, 'assets'), { recursive: true });
  await writeFile(path.join(appDir, 'index.html'), '<html><head></head><body>ok</body></html>');
  await writeFile(path.join(appDir, 'assets/test.js'), body);
  process.env.SUBMISSION_STORAGE_DIR = path.join(dir, 'private');
  process.env.DEEPSEEK_API_KEY = '';
  const backend = await createApiServer();
  const apiBase = await listen(backend);
  const gateway = await createWebServer({ appDir, apiPort: backend.address().port });
  const base = await listen(gateway);
  try {
    const compressed = await request(`${base}/assets/test.js`, 'gzip');
    assert.equal(compressed.status, 200);
    assert.equal(compressed.headers['content-encoding'], 'gzip');
    assert.match(compressed.headers.vary, /accept-encoding/i);
    assert.equal(gunzipSync(compressed.body).toString(), body);
    const identity = await request(`${base}/assets/test.js`, 'identity');
    assert.equal(identity.headers['content-encoding'], undefined);
    assert.equal(identity.body.toString(), body);
    const api = await request(`${base}/api/test`, 'gzip');
    assert.equal(api.headers['content-encoding'], undefined);
    assert.equal(api.status, 401);
    assert.equal((await fetch(apiBase + '/')).status, 404);
    assert.equal((await fetch(apiBase + '/assets/test.js')).status, 404);
    const headers = { Authorization: 'Bearer ' + 'a'.repeat(64), Origin: base };
    assert.equal((await fetch(base + '/api/projects', { headers: { ...headers, Origin: 'https://other.example' } })).status, 403);
    const form = new FormData();
    form.append('paper', new Blob([body]), 'paper.txt');
    form.append('useAI', 'false');
    const upload = await fetch(base + '/api/analyze', { method: 'POST', headers, body: form });
    assert.equal(upload.status, 201);
    const project = await upload.json();
    const direct = await fetch(apiBase + '/api/projects', { headers: { Authorization: headers.Authorization } });
    assert.equal((await direct.json())[0].id, project.id);
    const library = await (await fetch(base + '/api/knowledge', { headers })).json();
    const download = await fetch(base + '/api/knowledge/' + library[0].id + '/download', { headers });
    assert.match(download.headers.get('content-disposition'), /paper.txt/);
    assert.equal(await download.text(), body);
    await new Promise(resolve => backend.close(resolve));
    const offline = await fetch(base + '/api/projects', { headers });
    assert.equal(offline.status, 502);
    assert.match((await offline.json()).error, /后端/);
    assert.equal((await fetch(base)).status, 200);
    await new Promise(resolve => backend.listen(Number(new URL(apiBase).port), '127.0.0.1', resolve));
    const restored = await fetch(base + '/api/projects', { headers });
    assert.equal((await restored.json())[0].id, project.id);
  } finally {
    await new Promise(resolve => gateway.close(resolve));
    if (backend.listening) await new Promise(resolve => backend.close(resolve));
    await rm(dir, {recursive:true, force:true});
  }
});
