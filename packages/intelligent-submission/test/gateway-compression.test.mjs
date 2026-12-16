import test from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { createGateway } from '../server/gateway.mjs';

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

test('gateway compresses static assets without changing API streams', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'submission-gzip-'));
  const body = 'console.log("large asset");\n'.repeat(2000);
  await mkdir(path.join(dir, 'assets'));
  await writeFile(path.join(dir, 'index.html'), '<html><head></head><body>ok</body></html>');
  await writeFile(path.join(dir, 'assets/test.js'), body);
  const gateway = await createGateway({ appDir: dir });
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
  } finally {
    await new Promise(resolve => gateway.close(resolve));
    await rm(dir, {recursive:true, force:true});
  }
});
