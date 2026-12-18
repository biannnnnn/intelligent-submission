// Only synthetic metadata is sent to the configured 0.6B service.
import 'dotenv/config';
import { getRankerServiceStatus, scorePapersWithRanker } from '../../server/lib/ranker-client.mjs';

const papers = [
  { paperId: 'sample-a', title: 'A comparison of graph clustering methods', abstract: 'We compare three graph clustering algorithms on five open datasets. A held-out evaluation finds improved stability under sparse measurements.' },
  { paperId: 'sample-b', title: 'Graph clustering', abstract: 'Graph partitioning, including some open questions for future research.' },
];
const options = { env: process.env };
const service = await getRankerServiceStatus(options);
if (!service.available) throw new Error(service.error || '0.6B Ranker 不可用');
const start = Date.now();
const result = await scorePapersWithRanker(papers, options);
if (!papers.every(paper => result.scores.some(score =>
  score.paper_id === paper.paperId && Number.isFinite(score.raw_score) &&
  Number.isFinite(score.score) && score.score_method === 'validation_empirical_cdf'
))) throw new Error('返回结果缺少有效模型分或验证集校准信息');
console.log(service.label, result.modelTrace.model, result.modelTrace.adapter_version, result.scores.map(item => item.score), Date.now() - start, 'ms');
