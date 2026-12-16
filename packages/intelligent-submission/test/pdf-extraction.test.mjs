import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extractDocument } from '../server/lib/extractor.mjs';
import { workflowKeywords } from '../shared/submission-keywords.mjs';

test('PDF extraction works with the bundled parser and caps keywords at five', async () => {
  const buffer = await readFile(new URL('./fixtures/sample-paper.pdf', import.meta.url));
  const document = await extractDocument({ originalname:'paper.pdf', buffer }, { env: {} });
  assert.equal(document.extractionMethod, 'pdf-parse');
  assert.equal(document.extractionWarning, null);
  assert.match(document.text, /reproducible scientific evaluation/i);
  assert.ok(document.keywords.length > 0 && document.keywords.length <= 5);
  assert.ok(workflowKeywords({ document }).length <= 5);
});
