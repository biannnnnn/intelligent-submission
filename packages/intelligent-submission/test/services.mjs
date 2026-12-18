import { createServer } from 'node:http';

export function createServices() {
  const sources = [1, 2, 3].map((i) => ({ id: `https://openalex.org/S${i}`, display_name: `Test Journal ${i}`, type: 'journal', works_count: 1000, summary_stats: { '2yr_mean_citedness': i * 4 }, x_concepts: [] }));
  sources.push(...[4, 5].map(i => ({
    id: `https://openalex.org/S${i}`, display_name: `Test Conference ${i}`, type: 'conference', works_count: 120,
    summary_stats: { h_index: i }, x_concepts: [],
  })));
  const ranker = { backend: 'transformers', model: 'Qwen/Qwen3-0.6B', adapter_version: 'qwen3-0.6b-fulltext-evidence-seed42' };
  const batches = [];
  const modelBatches = [];
  let failRebuttal = false;
  let failScoring = false;
  let modelFailureStatus = 503;
  let worksMode = 'normal';
  const upstream = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    response.setHeader('Content-Type', 'application/json');
    const send = body => response.end(JSON.stringify(body?.text ? { choices: [{ message: { content: body.text } }] } : body));
    if (url.pathname === '/chat/completions') {
      if (failRebuttal) { response.statusCode = modelFailureStatus; return send({ error: { message: 'fixture unavailable' } }); }
      let body = ''; for await (const chunk of request) body += chunk;
      const content = JSON.parse(body).messages[1].content;
      if (content.startsWith('请基于以下论文画像生成')) {
        return send({ text: JSON.stringify({ search_queries: ['scientific agents', 'research agents'], subjects: ['computer science'] }) });
      }
      if (content.startsWith('评分协议版本：')) {
        const papers = JSON.parse(content.slice(content.indexOf('[')));
        modelBatches.push(papers);
        return send({model:'fixture',provider:'onescience',text:JSON.stringify({evaluations:papers.map((paper,i)=>({paper_id:paper.paper_id,score:80-i*10,rank:i+1,confidence:0.5}))})});
      }
      const input = JSON.parse(content);
      if (input.manuscriptText) return send({ model: 'metadata-fixture', provider: 'onescience', text: JSON.stringify({ title: 'Evidence grounded scientific agents', abstract: 'We propose a reproducible framework for research agents. Experiments on three datasets demonstrate improved accuracy and efficiency compared to existing methods.' }) });
      return send({ model: 'rebuttal-fixture', provider: 'onescience', text: JSON.stringify({ summary: 'Revision plan', items: input.reviewComments.map((comment) => ({ id: comment.id, priority: 'high', location: 'Methods', evidence: 'We propose a reproducible framework for research agents.', suggestion: '补充方法与实验细节', verification: '核实真实实验结果', responseOutline: '拟补充实验说明' })) }) });
    }
    if (url.pathname === '/health' || url.pathname === '/v1/models') return send({ capabilities: ['paper_score_batch'], backend: ranker, active: ranker });
    if (url.pathname === '/v1/paper-scores') {
      let body = '';
      for await (const chunk of request) body += chunk;
      const batch = JSON.parse(body).papers;
      batches.push(batch);
      if (failScoring) { response.statusCode = 503; return send({}); }
      return send({ scores: batch.map((paper, i) => ({ paper_id: paper.paper_id, score: 80 - i * 10, raw_score: 2 - i * 0.1, score_method: 'validation_empirical_cdf' })), model_trace: ranker });
    }
    if (url.pathname.startsWith('/sources/')) return send(sources.find((item) => item.id.endsWith(url.pathname.slice(8))));
    if (url.pathname === '/sources') return send({ results: sources.filter((item) => item.display_name === url.searchParams.get('search')) });
    if (url.pathname === '/works') {
      if (worksMode === 'failed') { response.statusCode = 503; return send({}); }
      if (worksMode === 'empty') return send({ results: [] });
      const sourceId = /primary_location.source.id:(S\d+)/.exec(url.searchParams.get('filter') || '')?.[1];
      if (worksMode === 'insufficient' && sourceId === 'S1') return send({results:[]});
      const filter = url.searchParams.get('filter') || '';
      const selected = sources.filter(source => {
        if (sourceId ? !source.id.endsWith(sourceId) : !filter.includes('primary_location.source.type:' + source.type)) return false;
        return source.type === 'journal' || (worksMode !== 'journals-only' && filter.includes('type:conference-paper'));
      });
      return send({ results: selected.flatMap((source) => [1, 2].map((i) => ({
        id: `https://openalex.org/W${source.id.slice(-1)}${i}`, display_name: `Scientific agents evidence ${i}`,
        type: source.type === 'conference' ? 'conference-paper' : 'article',
        language: source.type === 'conference' && filter.includes('language:zh') ? 'zh' : 'en', publication_year: new Date().getUTCFullYear(), primary_location: { source }, relevance_score: 80,
        abstract_inverted_index: worksMode === 'insufficient' && sourceId === 'S2' ? { '   ': [0] } : { Scientific: [0], agents: [1], improve: [2], reproducibility: [3], through: [4], controlled: [5], experiments: [6] },
      }))) });
    }
    response.writeHead(404).end();
  });
  return {
    upstream, batches, modelBatches,
    set worksMode(value) { worksMode = value; },
    set failScoring(value) { failScoring = value; },
    set failRebuttal(value) { failRebuttal = value; },
    set modelFailureStatus(value) { modelFailureStatus = value; },
  };
}
