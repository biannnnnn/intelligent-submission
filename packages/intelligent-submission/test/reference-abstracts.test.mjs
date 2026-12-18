import test from 'node:test';
import assert from 'node:assert/strict';
import { completeReferenceGroups } from '../server/lib/reference-abstracts.mjs';

const abstract = 'The full reference abstract describes a controlled experiment and reports the results.';
const paper = id => ({ id, doi: 'https://doi.org/10.1234/' + id, title: 'A study of ' + id, abstract: '' });
const group = (...referencePapers) => ({ referencePapers, retrieval: {} });
const entry = id => ({ externalIds: { DOI: '10.1234/' + id }, title: 'A study of ' + id + '.', abstract });

test('pools only missing public identifiers, matches by DOI and title, preserves intact abstracts and group IDs', async () => {
  const intact = { ...paper('A'), abstract: 'Original' };
  const inputs = [group(intact, paper('B')), group(paper('C'))];
  const calls = [];
  const result = await completeReferenceGroups(inputs, 2, false, { fetchImpl: async (url, init) => {
    calls.push([String(url), JSON.parse(init.body)]);
    return Response.json([null, entry('C'), { ...entry('B'), title: 'Wrong paper', abstract: 'X'.repeat(90) }, entry('B')]);
  } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1], { ids: ['DOI:10.1234/b', 'DOI:10.1234/c'] });
  assert.deepEqual(result.map(g => g.referencePapers.map(p => p.id)), [['A', 'B'], ['C']]);
  assert.deepEqual(result[0].referencePapers[0], intact);
  assert.equal(result[0].referencePapers[1].abstract, abstract);
  assert.equal(result[1].referencePapers[0].abstractSource, 'Semantic Scholar');
  assert.equal(inputs[0].referencePapers[1].abstract, '');
});

test('falls back on rate limits and strips markup, retries only outstanding DOIs', async () => {
  const calls = [];
  const [result] = await completeReferenceGroups([group(paper('S3H'), paper('B'))], 2, true, { fetchImpl: async url => {
    calls.push(new URL(url));
    if (calls.length === 1) return new Response(null, { status: 429 });
    if (calls.length === 2) return Response.json({ resultList: { result: [
      { doi: '10.1234/s3h', title: 'A study of S&lt;sup&gt;3&lt;/sup&gt;H.', abstractText: '<p>' + abstract + '</p>' },
      { doi: '10.1234/b', title: 'A study of B', abstractText: 'No abstract available' },
    ] } });
    return Response.json({ message: { items: [{ DOI: '10.1234/b', title: ['A study of B'], abstract: '<jats:p>' + abstract + '</jats:p>' }] } });
  } });
  assert.equal(calls[2].searchParams.get('filter'), 'doi:10.1234/b');
  assert.deepEqual(result.referencePapers.map(p => p.abstractSource), ['Europe PMC', 'Crossref']);
  assert.ok(result.referencePapers.every(p => p.abstract === abstract));
});

test('PubMed requires the same PMID and title and only passes abstract passages', async () => {
  const records = [1, 2].map(id => ({ title: 'A study of B', pmid: String(id) }));
  const [result] = await completeReferenceGroups([group(...records)], 2, true, { fetchImpl: async () =>
    Response.json([{ documents: [{ id: '1', passages: [
      { infons: { type: 'title' }, text: 'A study of B' }, { infons: { type: 'abstract' }, text: abstract },
      { infons: { type: 'author' }, text: 'Do not include' },
    ] }] }]) });
  assert.equal(result.referencePapers[0].abstract, abstract);
  assert.equal(result.referencePapers[0].abstractSource, 'PubMed');
  assert.equal(result.referencePapers[1].abstract, undefined);
});

test('rejects mismatches and outages, uses same-source reserve only on new searches, reuses saved evidence', async () => {
  const inputs = [group(paper('A'), paper('B')), group({ id: 'C', doi: 'https://untrusted.invalid/' })];
  const calls = [];
  const opts = { fetchImpl: async url => {
    calls.push(String(url));
    if (String(url).includes('semanticscholar')) return Response.json([entry('B'), { ...entry('A'), externalIds: { DOI: '10.1234/Z' } }]);
    throw new Error('unavailable');
  } };
  const fresh = await completeReferenceGroups(inputs, 1, false, opts);
  assert.equal(fresh[0].referencePapers[0].id, 'B');
  assert.equal(fresh[1].referencePapers[0].id, 'C');
  const old = await completeReferenceGroups(inputs, 1, true, opts);
  assert.deepEqual(old[0].referencePapers.map(p => p.id), ['A', 'B']);
  assert.equal(old[0].referencePapers[0].abstract, '');
  assert.match(old[0].referencePapers[0].abstractLookup, /Europe PMC/);
  assert.deepEqual(await completeReferenceGroups(old, 1, true, opts), old);
  assert.equal(calls.length, 6);
  assert.ok(calls.every(url => !url.includes('untrusted')));
});

test('lookup timeout retains pending titles and does not discard an existing abstract', async () => {
  const options = { budgetMs: 5, fetchImpl: async (url, { signal }) => {
    await new Promise(resolve => setTimeout(resolve, 15));
    signal.throwIfAborted();
  } };
  const [result] = await completeReferenceGroups([group(paper('A'), { ...paper('B'), abstract })], 2, false, options);
  assert.equal(result.referencePapers[0].abstract, abstract);
  assert.match(result.referencePapers[1].abstractLookup, /超时/);
});
