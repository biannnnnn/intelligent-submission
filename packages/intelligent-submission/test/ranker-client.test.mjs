import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getRankerServiceStatus,
  scoreFromRanker,
  scorePapersWithRanker,
} from '../server/lib/ranker-client.mjs';
const ranker = { model: 'Qwen/Qwen3-0.6B', backend: 'transformers', adapter_version: 'qwen3-0.6b-fulltext-evidence-seed42' };

test('old endpoints cannot supply scores and mismatched models are rejected', async () => {
  const status = await getRankerServiceStatus({ env: { RANKER_SERVICE_URL: 'http://old.invalid', RANKER_8B_SERVICE_URL: 'http://old.invalid' } });
  assert.equal(status.available, false);
  assert.match(status.error, /RANKER_06B_SERVICE_URL/);
  const env = { RANKER_06B_SERVICE_URL: 'http://ranker.test' };
  for (const active of [{ ...ranker, model: 'Qwen/Qwen2.5-3B' }, { ...ranker, adapter_version: '' }, { ...ranker, backend: 'mock' }]) {
    const fetchImpl = async () => Response.json({ active, capabilities: ['paper_score_batch'], model_trace: active });
    assert.equal((await getRankerServiceStatus({ env, fetchImpl })).available, false);
    await assert.rejects(scorePapersWithRanker([], { env, fetchImpl }), /0.6B/);
  }
});

test('Ranker client sends only paper id, title and abstract', async () => {
  let requestBody;
  const result = await scorePapersWithRanker([
    {
      paperId: 'manuscript-1',
      title: 'A paper',
      abstract: 'A sufficiently descriptive abstract for paper quality ranking.',
      text: 'This full manuscript must not be sent to the Ranker.',
      language: 'en',
    },
  ], {
    env: { RANKER_06B_SERVICE_URL: 'http://ranker.test' },
    fetchImpl: async (url, options) => {
      assert.equal(url, 'http://ranker.test/v1/paper-scores');
      requestBody = JSON.parse(options.body);
      return new Response(JSON.stringify({
        scores: [{
          paper_id: 'manuscript-1', title: 'A paper', raw_score: 1.25,
          score: 72.4, score_method: 'validation_empirical_cdf',
        }],
        model_trace: ranker,
        disclaimer: 'not an acceptance probability',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.deepEqual(Object.keys(requestBody.papers[0]).sort(), ['abstract', 'paper_id', 'title']);
  assert.equal(requestBody.papers[0].text, undefined);
  assert.equal(result.scores[0].raw_score, 1.25);
});

test('Ranker client always routes to the configured 0.6B endpoint even with obsolete options', async () => {
  let requestedUrl;
  await scorePapersWithRanker([{
    paperId: 'paper-3b', title: 'A paper', abstract: 'Abstract.',
  }], {
    modelId: 'ranker-3b',
    env: { RANKER_3B_SERVICE_URL: 'http://ranker-3b.test', RANKER_06B_SERVICE_URL: 'http://ranker.test/06b' },
    fetchImpl: async (url) => {
      requestedUrl = url;
      return new Response(JSON.stringify({ scores: [], model_trace: ranker, disclaimer: '' }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  assert.equal(requestedUrl, 'http://ranker.test/06b/v1/paper-scores');
});


test('Ranker client sends bounded structured full-text evidence but never raw manuscript text', async () => {
  let requestBody;
  await scorePapersWithRanker([{
    paperId: 'fulltext-1', title: 'Evidence paper', abstract: 'Abstract evidence.',
    researchQuestionContributions: 'Research question and contribution.',
    experimentalSetupDatasets: 'Experiment and dataset evidence.',
    keyFindingsConclusion: 'Findings and conclusion evidence.',
    text: 'Raw manuscript must remain local.',
  }], {
    env: { RANKER_06B_SERVICE_URL: 'http://ranker.test' },
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return new Response(JSON.stringify({ scores: [], model_trace: ranker, disclaimer: '' }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  assert.deepEqual(Object.keys(requestBody.papers[0]).sort(), [
    'abstract', 'experimental_setup_datasets', 'key_findings_conclusion', 'paper_id',
    'research_question_contributions', 'title',
  ]);
  assert.equal(requestBody.papers[0].text, undefined);
});


test('Ranker output maps to the existing workflow score contract', () => {
  const result = scoreFromRanker({
    raw_score: -0.42,
    score: 63.1,
    score_method: 'validation_empirical_cdf',
  }, { adapter_version: 'retrained-paper-faithful-seed42' });
  assert.equal(result.score, 63.1);
  assert.equal(result.rawScore, -0.42);
  assert.equal(result.verdict, 'paper_ranker');
  assert.match(result.rationale, /validation/);
  assert.match(result.limitations[0], /不是.*录用概率/);
});


test('Ranker status verifies both health and authenticated model discovery', async () => {
  const calls = [];
  const status = await getRankerServiceStatus({
    env: { RANKER_06B_SERVICE_URL: 'http://ranker.test', RANKER_SERVICE_API_KEY: 'secret' },
    fetchImpl: async (url, options) => {
      calls.push({ url, authorization: options.headers.Authorization });
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({
          status: 'ready',
          backend: ranker,
          capabilities: ['paper_score_batch'],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        active: ranker,
        capabilities: ['paper_score_batch'],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  assert.equal(status.available, true);
  assert.ok(status.capabilities.includes('paper_score_batch'));
  assert.ok(calls.every((call) => call.authorization === 'Bearer secret'));
});
