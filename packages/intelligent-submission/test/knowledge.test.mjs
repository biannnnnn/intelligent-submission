import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withAccount, accountScope } from '../server/lib/store.mjs';
import { addKnowledgeDocument, listKnowledge, getKnowledgeDocument, getKnowledgeOriginal, editKnowledgeDocument, deleteKnowledgeDocument, retrieveKnowledge, validateKnowledgeNotes } from '../server/lib/knowledge.mjs';

test('knowledge documents isolate accounts, deduplicate, protect originals and support edits', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'knowledge-test-'));
  process.env.SUBMISSION_STORAGE_DIR = dir;
  const doc = { title:'Information retrieval evaluation', filename:'prior.txt', abstract:'Scientific information retrieval with documented baselines.', keywords:['information retrieval'], text:'Scientific information retrieval with documented baselines. Private prior work.' };
  try {
    await assert.rejects(listKnowledge(), /工作区/);
    const saved = await withAccount('alice', async () => {
      const items = await Promise.all(Array.from({ length:5 }, () => addKnowledgeDocument(doc, null, { buffer:Buffer.from(doc.text), originalname:doc.filename, mimetype:'text/plain' })));
      assert.equal(new Set(items.map(item => item.id)).size, 1);
      assert.equal((await listKnowledge()).length, 1);
      assert.equal((await getKnowledgeDocument(items[0].id)).text, undefined);
      assert.equal((await getKnowledgeDocument(items[0].id, true)).text, doc.text);
      assert.equal(Buffer.from((await getKnowledgeOriginal(items[0].id)).data, 'base64').toString(), doc.text);
      assert.equal((await stat(path.join(dir, accountScope(), 'knowledge.json'))).mode & 0o777, 0o600);
      assert.equal((await retrieveKnowledge(doc)).sources.length, 0);
      assert.equal((await retrieveKnowledge({...doc, title:'New retrieval benchmark', filename:'new.txt', text:'Current manuscript'})).sources[0].id, items[0].id);
      assert.equal((await editKnowledgeDocument(items[0].id, { title:'Edited title' })).title, 'Edited title');
      await assert.rejects(editKnowledgeDocument(items[0].id, { text:'bad' }), /只能编辑/);
      return items[0];
    });
    await withAccount('bob', async () => {
      assert.deepEqual(await listKnowledge(), []);
      assert.equal(await getKnowledgeDocument(saved.id), null);
      assert.equal(await deleteKnowledgeDocument(saved.id), false);
    });
    await withAccount('alice', async () => {
      assert.equal(await deleteKnowledgeDocument(saved.id), true);
      assert.deepEqual(await listKnowledge(), []);
    });
  } finally { await rm(dir, {recursive:true, force:true}); delete process.env.SUBMISSION_STORAGE_DIR; }
});

test('knowledge notes require a matching source and verbatim quote', () => {
  const context={sources:[{id:'private-1',snippets:[{excerpt:'Information retrieval uses documented baselines.'}]}]};
  const good={sourceId:'private-1',quote:'documented baselines',relationship:'同样讨论检索评价',suggestion:'建议比较基线设置',keywords:['信息检索']};
  assert.equal(validateKnowledgeNotes([good,{...good,sourceId:'other-user'},{...good,quote:'fabricated result'}],context).length,1);
});
