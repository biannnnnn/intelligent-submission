import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { extractDocument } from '../server/lib/extractor.mjs';

const title = 'Thermal Stability and Sublimation Pressures of Some Ruthenocene Compounds';
const abstract = 'We study the thermal stability of ruthenocene compounds including (η5-C5H4R)(η5-C5H4R′)Ru. Measurements using a Knudsen cell show that compound 11 has the highest vapor pressure.';
const file = { originalname: 'paper.txt', buffer: Buffer.from(`${title}\nAbstract: ${abstract}\nKeywords: ruthenocene; thermal stability\n1 Introduction\nBody`) };

async function withModel(handler, run) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    return await run({ DEEPSEEK_BASE_URL: `http://127.0.0.1:${server.address().port}`, DEEPSEEK_API_KEY: 'test', DEEPSEEK_MODEL: 'configured-model' });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}

test('always uses configured model before accepting local metadata', async () => {
  let calls = 0;
  await withModel(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw);calls++;
    assert.equal(request.model, 'configured-model');
    assert.equal(req.headers.authorization, 'Bearer test');
    assert.ok(request.messages[1].content.includes('highest vapor pressure'));
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title, abstract }) } }] }));
  }, async env => {
    const result = await extractDocument(file, { env });
    assert.equal(result.title, title);
    assert.equal(result.abstract, abstract);
    assert.equal(result.metadataExtraction.method, 'system-model');
  });
  assert.equal(calls, 1);
});

for (const mode of ['http-error', 'invalid-json', 'hallucinated', 'partial']) {
  test(`local metadata survives ${mode}`, async () => {
    await withModel((_req, res) => {
      if (mode === 'http-error') {res.writeHead(503);res.end();return;}
      const output = mode === 'invalid-json' ? 'not-json' : JSON.stringify(mode === 'hallucinated'
        ? {title:'Invented clinical trial of unrelated medicine',abstract:'Patients receiving imaginary treatment experience dramatic recovery with no supporting information in this manuscript.'}
        : {title,abstract:abstract.slice(0,70)+','});
      res.end(JSON.stringify({choices:[{message:{content:output}}]}));
    }, async env => {
      const result=await extractDocument(file, { env });
      assert.equal(result.metadataExtraction.method,'local');
      assert.equal(result.abstract,abstract);
    });
  });
}

test('unresponsive model times out and falls back', async () => {
  await withModel(() => {}, async env => {
    const result=await extractDocument(file,{env, timeoutMs:30});
    assert.equal(result.metadataExtraction.status,'fallback');
    assert.equal(result.abstract,abstract);
  });
});

test('unconfigured model returns local extraction without a network call', async () => {
  const result = await extractDocument(file, { env: {} });
  assert.equal(result.metadataExtraction.reason, 'model-unavailable');
  assert.equal(result.abstract, abstract);
});
