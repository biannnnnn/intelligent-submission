import test from 'node:test';
import assert from 'node:assert/strict';
import { createServices } from './services.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withAccount, saveProject, listProjects } from '../server/lib/store.mjs';

const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
};

test('gateway authenticates uploads, isolates accounts, persists edits and exposes the existing review workflow', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'submission-test-'));
  process.env.SUBMISSION_STORAGE_DIR = path.join(dir, 'storage');
  process.env.SUBMISSION_RANKER_HOME = path.join(dir, 'rankers');
  process.env.RANKER_REMOTE_ONLY = '';
  process.env.RANKER_8B_SERVICE_URL = '';
  process.env.RANKER_3B_SERVICE_URL = '';
  process.env.RANKER_06B_SERVICE_URL = '';
  process.env.RANKER_SERVICE_API_KEY = '';
  process.env.SUBMISSION_RANKER_INSTALL_DISABLED = '';
  process.env.DEEPSEEK_API_KEY = '';
  process.env.OPENALEX_API_KEY = '';
  process.env.NODE_ENV = 'production';
  const services = createServices();
  const { upstream, batches, modelBatches } = services;
  const upstreamUrl = await listen(upstream);
  const { createApiServer } = await import('../server/gateway.mjs');
  const gateway = await createApiServer();
  const base = await listen(gateway);
  const alice = 'a'.repeat(64);
  const bob = 'b'.repeat(64);
  const request = (route, options = {}, account = alice) => fetch(base + '/api' + route, {
    ...options, headers: { Authorization: 'Bearer ' + account, ...options.headers },
  });
  try {
    assert.equal((await fetch(`${base}/api/projects`)).status, 401);
    assert.equal((await request('/projects', {}, 'invalid')).status, 401);
    assert.equal((await fetch(`${base}/api/rankers/local`)).status, 401);
    assert.equal((await fetch(`${base}/api/rankers/local/ranker-0.6b/test`, {method:'POST'})).status, 401);
    assert.equal((await request('/rankers/local/unknown/test', {method:'POST'})).status, 422);
    assert.equal((await request('/rankers/local/ranker-0.6b/test', {method:'POST',headers:{Origin:'https://other.example'}})).status, 403);
    const localModels = await (await request('/rankers/local')).json();
    assert.deepEqual(localModels.models.map(item => item.id), ['ranker-0.6b']);
    assert.equal((await request('/rankers/local/ranker-3b/install', { method: 'POST' })).status, 422);
    assert.equal(JSON.stringify(localModels).includes('apiKey'), false);
    const installRequest = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) };
    assert.equal((await request('/rankers/local/unknown/install', installRequest)).status, 422);
    const { localRankers } = await import("../server/lib/local-ranker.mjs");
    const originalInstall = localRankers.install;
    localRankers.install = async () => ({ phase: "checking" });
    try {
      assert.equal((await request("/rankers/local/ranker-0.6b/install", installRequest)).status, 202);
    } finally {
      localRankers.install = originalInstall;
    }
    assert.equal((await request('/rankers/local/ranker-0.6b/install', {...installRequest,headers:{...installRequest.headers,Origin:'https://other.example'}})).status, 403);
    const previousInstallDisabled = process.env.SUBMISSION_RANKER_INSTALL_DISABLED;
    process.env.SUBMISSION_RANKER_INSTALL_DISABLED = '1';
    try {
      assert.equal((await request('/rankers/local/ranker-0.6b/install', installRequest)).status, 409);
      assert.equal((await request('/rankers/local/ranker-0.6b', { method: 'DELETE' })).status, 409);
    }
    finally { if(previousInstallDisabled === undefined) delete process.env.SUBMISSION_RANKER_INSTALL_DISABLED; else process.env.SUBMISSION_RANKER_INSTALL_DISABLED = previousInstallDisabled; }

    assert.equal((await request('/projects', { headers: { Origin: 'https://other.example' } })).status, 403);
    const form = new FormData();
    form.append('paper', new Blob(['Title: Evidence grounded scientific agents\nAbstract: We propose a reproducible framework for research agents. Experiments on three datasets demonstrate improved accuracy and efficiency compared to existing methods.\nKeywords: scientific agents, reproducibility, machine learning'], { type: 'text/plain' }), 'paper.txt');
    form.append('useAI', 'false');
    const upload = await request('/analyze', { method: 'POST', body: form });
    assert.equal(upload.status, 201);
    const project = await upload.json();
    assert.ok(project.id);
    assert.equal((await fetch(`${base}/api/knowledge`)).status,401);
    const library=await (await request('/knowledge')).json();
    assert.equal(library.length,1);
    assert.equal(library[0].coverage,'full-text');
    assert.equal(library[0].text,undefined);
    assert.deepEqual(await (await request('/knowledge',{},bob)).json(),[]);
    assert.equal((await request(`/knowledge/${library[0].id}`,{},bob)).status,404);
    assert.equal((await request(`/knowledge/${library[0].id}`,{method:'DELETE'},bob)).status,404);
    assert.equal((await (await request(`/knowledge/${library[0].id}`)).json()).text, undefined);
    assert.match(await (await request(`/knowledge/${library[0].id}/download`)).text(), /reproducible/);

    assert.equal(project.profile.targetLanguage, 'en');
    const invalidLanguage = await request(`/projects/${project.id}/review-flow`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetLanguage: 'invalid' }) });
    assert.equal(invalidLanguage.status, 422);
    assert.equal(project.document.text, undefined);
    assert.equal((await (await request('/projects')).json()).length, 1);
    assert.deepEqual(await (await request('/projects', {}, bob)).json(), []);
    assert.equal((await request(`/projects/${project.id}`, {}, bob)).status, 404);
    const patch = await request(`/projects/${project.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Updated manuscript title' }) });
    assert.equal(patch.status, 200);
    assert.equal((await patch.json()).name, 'Updated manuscript title');
    const local = await request(`/projects/${project.id}/review-flow`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scoringModel: 'catalog', k: 3, targetLanguage: 'en' }),
    });
    assert.equal(local.status, 200);
    const matches = (await local.json()).reviewFlow.journals;
    assert.equal(matches.length, 3);
    assert.ok(matches.every(item => item.journal.scopeHits.length && item.journal.language !== '中文' && !item.comparison));
    const pick = id => request(`/projects/${project.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ favorite: id }),
    });
    assert.equal((await pick('unknown')).status, 422);
    assert.equal((await pick(matches[0].journal.id)).status, 200);
    assert.equal((await (await request('/projects')).json())[0].favorite, matches[0].journal.name);
    const run = await request(`/projects/${project.id}/review-flow`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: 3, n: 2, useAI: false }) });
    // Missing scholarly credentials must be explicit, never produce fabricated journals.
    const result = await run.json();
    assert.equal(run.status, 422);
    assert.match(result.error, /OpenAlex|检索/);
    process.env.OPENALEX_API_KEY = 'test-fixture';
    process.env.OPENALEX_BASE_URL = upstreamUrl;
    process.env.RANKER_06B_SERVICE_URL = upstreamUrl;
    process.env.RANKER_REMOTE_ONLY = '1';
    const remote = await (await request('/model/status')).json();
    assert.equal(remote.remoteRankersOnly, true);
    assert.deepEqual(remote.scoringModels.map(item => item.id), ['ranker-0.6b']);
    assert.equal(remote.ranker.available, true);
    assert.equal((await request('/rankers/local/ranker-0.6b/install', installRequest)).status, 409);
    const flowRequest = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ useAI: false }) };
    services.worksMode = 'failed';
    const unavailable = await request(`/projects/${project.id}/review-flow`, flowRequest);
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).code, 'SCHOLARLY_SERVICE_UNAVAILABLE');
    services.worksMode = 'empty';
    const empty = await request(`/projects/${project.id}/review-flow`, flowRequest);
    assert.equal(empty.status, 422);
    assert.equal((await empty.json()).code, 'NO_MATCHING_JOURNALS');
    services.worksMode = 'normal';
    const submit = options => request(`/projects/${project.id}/review-flow`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options),
    });
    const discovered = await submit({ phase: 'discover', k: 3, n: 2, recentYears: 5, useAI: false });
    assert.equal(discovered.status, 200);
    const shortlist = await discovered.json();
    assert.equal(shortlist.stage, 2);
    assert.equal(shortlist.reviewFlow.journals.length, 3);
    assert.ok(shortlist.reviewFlow.journals.every(item => !item.retrieval && !item.comparison));
    assert.equal((await submit({ phase: 'score', generatedAt: shortlist.reviewFlow.generatedAt })).status, 409);
    assert.equal((await submit({ phase: 'retrieve', generatedAt: 'stale' })).status, 409);
    const papers = await (await submit({ phase: 'retrieve', generatedAt: shortlist.reviewFlow.generatedAt, n: 1 })).json();
    assert.equal(papers.stage, 3);
    assert.ok(papers.reviewFlow.journals.every(item => item.referencePapers.length === 2 && !item.manuscriptScore));
    assert.equal(batches.length, 0);
    const resume = { phase: 'score', generatedAt: papers.reviewFlow.generatedAt };
    process.env.RANKER_06B_SERVICE_URL = '';
    process.env.RANKER_8B_SERVICE_URL = upstreamUrl;
    process.env.DEEPSEEK_API_KEY = 'fixture';
    process.env.DEEPSEEK_BASE_URL = upstreamUrl;
    assert.equal((await submit(resume)).status, 503);
    assert.equal(modelBatches.length, 0);
    assert.equal(batches.length, 0);
    process.env.RANKER_06B_SERVICE_URL = upstreamUrl;
    process.env.DEEPSEEK_API_KEY = '';
    assert.deepEqual((await (await request(`/projects/${project.id}`)).json()).reviewFlow, papers.reviewFlow);
    // Scoring reuses stored papers without requiring another discovery or OpenAlex request.
    process.env.OPENALEX_API_KEY = '';
    const finished = await (await submit({ ...resume, scoringModel: 'ranker-8b' })).json();
    assert.equal(finished.stage, 4);
    assert.equal(finished.reviewFlow.scoring.model, 'ranker-0.6b');
    assert.deepEqual(finished.reviewFlow.discovery, shortlist.reviewFlow.discovery);
    assert.ok(finished.reviewFlow.journals.every(item => item.comparison.recentPaperCount === 2));
    assert.equal(batches.length, 3);
    batches.length = 0;
    process.env.OPENALEX_API_KEY = 'test-fixture';
    const scored = await request(`/projects/${project.id}/review-flow`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ k: 3, n: 2, scoringModel: 'ranker-8b', useAI: false }) });
    assert.equal(scored.status, 200);
    const report = (await scored.json()).reviewFlow;
    assert.equal(report.journals.length, 3);
    assert.equal(report.hyperparameters.targetLanguage, 'en');
    assert.equal(report.hyperparameters.submissionType, 'journal');
    assert.ok(report.journals.every(item => item.journal.type === 'journal'));
    assert.equal(batches.length, 3);
    assert.ok(batches.every((batch) => batch.length === 3 && batch.every((paper) => !('text' in paper))));
    assert.ok(report.journals.every((journal) => journal.referencePapers.length === 2 && journal.comparison.benchmarkVerdict === 'above_recent_baseline'));
    const reloaded = await (await request(`/projects/${project.id}`)).json();
    assert.equal(reloaded.reviewFlow.journals.length, 3);
    // Existing papers without a Keywords section still reach actual batch scoring.
    await withAccount(alice, () => saveProject({ ...reloaded,
      document: { ...reloaded.document, keywords: [] },
      profile: { ...reloaded.profile, keywords: [], researchField: '' },
      aiAnalysis: { status: 'error' },
    }));
    const batchCount = batches.length;
    const withoutKeywords = await request(`/projects/${project.id}/review-flow`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scoringModel: 'ranker-8b', useAI: false, k: 2, n: 1 }),
    });
    assert.equal(withoutKeywords.status, 200);
    const inferred = (await withoutKeywords.json()).reviewFlow;
    assert.ok(inferred.keywords.length > 0);
    assert.equal(batches.length, batchCount + 2);
    assert.ok(inferred.journals.every(journal => journal.manuscriptScore.modelTrace));
    await withAccount(alice, () => saveProject(reloaded));
    const reviewRequest = (comments = 'Reviewer 1: clarify methods.\n\nReviewer 2: add baselines.') => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ comments }) });
    assert.equal((await request(`/projects/${project.id}/rebuttal`, reviewRequest(), bob)).status, 404);
    assert.equal((await request(`/projects/${project.id}/rebuttal`, reviewRequest(''))).status, 400);
    assert.equal((await request(`/projects/${project.id}/rebuttal`, reviewRequest())).status, 503);
    process.env.DEEPSEEK_API_KEY = 'fixture';
    process.env.DEEPSEEK_BASE_URL = upstreamUrl;
    const revision = await request(`/projects/${project.id}/rebuttal`, reviewRequest());
    assert.equal(revision.status, 200);
    const revised = await revision.json();
    assert.equal(revised.rebuttal.items.length, 2);
    assert.ok(revised.rebuttal.items[0].evidence);
    assert.equal(revised.reviewFlow.journals.length, 3);
    assert.equal(revised.document.text, undefined);
    batches.length = 0;
    services.worksMode = 'insufficient';
    const partial = await request(`/projects/${project.id}/review-flow`, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({k:3,n:2,useAI:false}) });
    assert.equal(partial.status,200);
    const partialReport = (await partial.json()).reviewFlow;
    assert.equal(partialReport.scoring.model,'ranker-0.6b');
    assert.equal(partialReport.journals.length,3);
    assert.equal(modelBatches.length, 0);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].length, 3);
    const skipped = partialReport.journals.filter(item=>item.scoringError?.includes('暂不进行批量评分'));
    assert.equal(skipped.length,2);
    assert.ok(skipped.every(item=>item.manuscriptScore.score === null && item.comparison.benchmarkVerdict === 'insufficient_reference_data' && item.comparison.scoreDelta === null));
    assert.ok(partialReport.journals.some(item=>item.manuscriptScore.modelTrace));
    assert.equal((await (await request(`/projects/${project.id}`)).json()).reviewFlow.journals.length,3);
    services.worksMode = 'normal';
    services.failRebuttal = true;
    process.env.RANKER_3B_SERVICE_URL = upstreamUrl;
    process.env.RANKER_06B_SERVICE_URL = upstreamUrl;
    services.modelFailureStatus = 400;
    for (const scoringModel of ['ranker-8b', 'ranker-3b', 'ranker-0.6b']) {
      const count = batches.length;
      const recovered = await request(`/projects/${project.id}/review-flow`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scoringModel, k: 2, n: 1 }),
      });
      assert.equal(recovered.status, 200);
      const fallback = (await recovered.json()).reviewFlow;
      assert.match(fallback.discovery.llmError, /HTTP 400/);
      assert.equal(fallback.discovery.method, 'openalex-web-discovery+keyword-fallback');
      assert.ok(fallback.discovery.searchQueries.length);
      assert.equal(fallback.scoring.model, 'ranker-0.6b');
      assert.equal(fallback.hyperparameters.scoringModel, 'ranker-0.6b');
      assert.equal(batches.length, count + 2);
      assert.ok(fallback.journals.every(journal => journal.manuscriptScore.modelTrace));
    }
    services.modelFailureStatus = 503;
    const before = batches.length;
    const legacyFlow = await request(`/projects/${project.id}/review-flow`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scoringModel: 'deepseek' }) });
    assert.equal(legacyFlow.status, 200);
    assert.equal((await legacyFlow.json()).reviewFlow.scoring.model, 'ranker-0.6b');
    assert.equal(batches.length, before + 3);
    assert.equal((await (await request(`/projects/${project.id}/review-progress`)).json()).running, false);
    assert.equal((await request(`/projects/${project.id}/review-progress`, {}, bob)).status, 404);
    assert.equal((await request(`/projects/${project.id}/rebuttal`, reviewRequest())).status, 400);
    const persisted = await (await request(`/projects/${project.id}`)).json();
    assert.deepEqual(persisted.rebuttal, revised.rebuttal);
    services.failRebuttal = false;
    assert.equal((await submit({ submissionType: 'other' })).status, 422);
    assert.equal((await submit({ submissionType: 'both', scoringModel: 'catalog' })).status, 422);
    const conference = (await (await submit({ submissionType: 'conference', k: 3, n: 2, scoringModel: 'deepseek' })).json()).reviewFlow;
    assert.equal(conference.hyperparameters.submissionType, 'conference');
    assert.equal(conference.journals.length, 2);
    assert.equal(conference.discovery.llmError, null);
    assert.equal(modelBatches.length, 0);
    assert.equal(conference.scoring.model, 'ranker-0.6b');
    for (const item of conference.journals) {
      assert.equal(item.journal.type, 'conference');
      assert.equal(item.journal.metrics.impactFactor, null);
      assert.equal(item.retrieval.source.type, 'conference');
      assert.equal(item.comparison.recentPaperCount, 2);
      assert.match(item.comparison.notice, /会议/);
    }
    const mixed = (await (await submit({ phase: 'discover', submissionType: 'both', k: 4, n: 2 })).json()).reviewFlow;
    assert.deepEqual(mixed.journals.map(item => item.journal.type), ['journal', 'conference', 'journal', 'conference']);
    const retrieve = { phase: 'retrieve', generatedAt: mixed.generatedAt };
    assert.equal((await submit({ ...retrieve, submissionType: 'journal' })).status, 409);
    const refs = (await (await submit(retrieve)).json()).reviewFlow;
    assert.equal(refs.hyperparameters.submissionType, 'both');
    batches.length = 0;
    const comparison = (await (await submit({ phase: 'score', generatedAt: refs.generatedAt, scoringModel: 'ranker-8b' })).json()).reviewFlow;
    assert.equal(comparison.hyperparameters.submissionType, 'both');
    assert.equal(batches.length, 4);
    comparison.journals.forEach((item, i) => {
      const id = item.journal.openAlexId.slice(1);
      assert.deepEqual(batches[i].map(paper => paper.paper_id), [project.id, `W${id}1`, `W${id}2`]);
      assert.equal(item.comparison.recentPaperCount, 2);
    });
    assert.equal((await withAccount(alice, listProjects))[0].submissionType, 'both');
    // Existing projects keep their old metadata until explicitly rescored.
    const old = await (await request(`/projects/${project.id}`)).json();
    old.reviewFlow.hyperparameters.scoringModel = 'deepseek';
    old.reviewFlow.scoring = { model: 'deepseek', label: 'DeepSeek', kind: 'deepseek' };
    await withAccount(alice, () => saveProject(old));
    const rerun = (await (await submit({ phase: 'score', generatedAt: old.reviewFlow.generatedAt })).json()).reviewFlow;
    assert.equal(rerun.scoring.model, 'ranker-0.6b');
    assert.equal(rerun.hyperparameters.scoringModel, 'ranker-0.6b');
    assert.ok(rerun.journals.every(item => item.rankerTrace.model === 'Qwen/Qwen3-0.6B'));
    services.failScoring = true;
    const failed = (await (await submit({ phase: 'score', generatedAt: rerun.generatedAt })).json()).reviewFlow;
    assert.ok(failed.journals.every(item => item.scoringError && item.manuscriptScore.score === null &&
      item.referencePapers.every(paper => paper.modelScore.score === null) && item.comparison.recentPaperCount === 0));
    assert.equal(modelBatches.length, 0);
    services.failScoring = false;
    const chinese = (await (await submit({ phase: 'full', submissionType: 'conference', targetLanguage: 'zh', useAI: false })).json()).reviewFlow;
    assert.equal(chinese.discovery.chineseExpansion, null);
    assert.equal(chinese.journals[0].referencePapers[0].metadataLanguage, 'zh');
    services.worksMode = 'journals-only';
    const sparse = (await (await submit({ phase: 'discover', submissionType: 'both', targetLanguage: 'en', k: 3 })).json()).reviewFlow;
    assert.equal(sparse.journals.length, 3);
    assert.ok(sparse.journals.every(item => item.journal.type === 'journal'));
    assert.equal((await submit({ phase: 'discover', submissionType: 'conference' })).status, 422);
    services.worksMode = 'normal';
    await withAccount(alice, () => saveProject({ id: 'historical', name: 'Old paper', document: { title: 'Old paper' } }));
    assert.equal((await request('/projects/historical/rebuttal', reviewRequest())).status, 422);
    const replacement = new FormData();
    replacement.append('comments', 'Explain methods');
    replacement.append('paper', new Blob(['Title: Revision\nAbstract: We propose a reproducible framework for research agents. Controlled experiments evaluate three public datasets and compare multiple baselines with documented evaluation procedures.']), 'revision.txt');
    const recovered = await request('/projects/historical/rebuttal', { method: 'POST', body: replacement });
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).rebuttal.manuscript.filename, 'revision.txt');
    assert.equal((await request(`/knowledge/${library[0].id}`,{method:'DELETE'})).status,200);
    assert.equal((await request(`/knowledge/${library[0].id}`)).status,404);
    assert.ok(!(await (await request('/knowledge')).json()).some(item=>item.id===library[0].id));
    assert.equal((await request('/not-a-route')).status, 404);
    await withAccount(alice, () => Promise.all(Array.from({ length: 8 }, (_, i) => saveProject({ id: `parallel-${i}`, name: `Paper ${i}` }))));
    assert.equal((await withAccount(alice, listProjects)).length, 10);
    assert.equal((await withAccount(bob, listProjects)).length, 0);
  } finally {
    await new Promise((resolve) => gateway.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
