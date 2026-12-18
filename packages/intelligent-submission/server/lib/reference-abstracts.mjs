import { setTimeout } from 'node:timers/promises';
import { EnvHttpProxyAgent } from 'undici';
import { workflowSignal, workflowStage } from './workflow-progress.mjs';

// Only these public metadata requests use the system proxy. Ranker stays on its private route.
let dispatcher;

function doiOf(value) {
  const doi = String(value || '').trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '').toLowerCase();
  return /^10\.\d{4,9}\/[-._;()/:a-z0-9+]{1,180}$/.test(doi) ? doi : '';
}

function plain(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/<\/?(?:[\w-]+:)?(?:sub|sup|i|b|em|strong|italic|bold)\b[^>]*>/gi, '')
    .replace(/<\/?[a-z][^<>]*>/gi, ' ').replace(/&amp;/gi, '&').replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}

function titleKey(value) {
  return plain(value).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const providers = [
  {
    name: 'Semantic Scholar',
    request: dois => ['https://api.semanticscholar.org/graph/v1/paper/batch?fields=externalIds,title,abstract', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: dois.map(doi => 'DOI:' + doi) }),
    }],
    records: data => data.filter(Boolean).map(p => [p.externalIds?.DOI, p.title, p.abstract]),
  },
  {
    name: 'Europe PMC',
    request: dois => {
      const url = new URL('https://www.ebi.ac.uk/europepmc/webservices/rest/search');
      url.search = new URLSearchParams({
        query: dois.map(doi => 'DOI:"' + doi + '"').join(' OR '),
        format: 'json', resultType: 'core', pageSize: '40',
      });
      return [url];
    },
    records: data => data.resultList.result.map(p => [p.doi, p.title, p.abstractText]),
  },
  {
    name: 'Crossref',
    request: dois => {
      const url = new URL('https://api.crossref.org/works');
      url.search = new URLSearchParams({ filter: dois.map(doi => 'doi:' + doi).join(','), select: 'DOI,title,abstract', rows: '20' });
      return [url];
    },
    records: data => data.message.items.map(p => [p.DOI, p.title?.[0], p.abstract]),
  },
];

async function lookup(url, init, options) {
  dispatcher ??= new EnvHttpProxyAgent();
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs ?? 8000)]);
  const response = await (options.fetchImpl || fetch)(url, { ...init, dispatcher, signal, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('HTTP ' + response.status);
  }
  return response.json();
}

function match(paper, source, title, value) {
  const abstract = plain(value);
  if (abstract.length < 40 || /^(?:no abstract|abstract (?:not available|unavailable)|\[?removed)/i.test(abstract)) return;
  const key = titleKey(title);
  if (!key || key !== titleKey(paper.title) || key === titleKey(abstract)) return;
  return { abstract: abstract.slice(0, 6000), abstractSource: source };
}

// A lookup may return fewer records, in any order. Never match by array index or title alone.
async function completeBatch(papers, matches, options) {
  const failed = [];
  for (const provider of providers) {
    if (options.signal.aborted) break;
    const pending = papers.filter(p => !matches.has(p) && doiOf(p.doi));
    if (!pending.length) break;
    workflowStage('正在通过 ' + provider.name + ' 补查参考论文摘要');
    const dois = [...new Set(pending.map(p => doiOf(p.doi)))];
    const [url, init] = provider.request(dois);
    try {
      const data = await lookup(url, init, options);
      for (const [doi, title, value] of provider.records(data)) {
        for (const paper of pending) {
          if (matches.has(paper) || doiOf(paper.doi) !== doiOf(doi)) continue;
          const result = match(paper, provider.name, title, value);
          if (result) matches.set(paper, result);
        }
      }
    } catch {
      failed.push(provider.name);
    }
  }

  for (const paper of papers) {
    if (matches.has(paper)) continue;
    if (options.signal.aborted) break;
    const errors = doiOf(paper.doi) ? [...failed] : [];
    if (/^\d{1,10}$/.test(paper.pmid)) {
      workflowStage('正在通过 PubMed 补查参考论文摘要');
      try {
        const data = await lookup('https://www.ncbi.nlm.nih.gov/research/bionlp/RESTful/pubmed.cgi/BioC_json/' + paper.pmid + '/unicode', {}, options);
        const doc = data[0]?.documents?.find(d => d.id === paper.pmid);
        const text = type => doc?.passages.filter(p => p.infons?.type === type).map(p => p.text).join(' ');
        const result = match(paper, 'PubMed', text('title'), text('abstract'));
        if (result) matches.set(paper, result);
      } catch {
        errors.push('PubMed');
      }
      if (!options.signal.aborted) await setTimeout(350);
    }
    if (!matches.has(paper)) matches.set(paper, { abstractLookup: errors.length ? '查询失败的来源：' + errors.join('、') : '未查到匹配的公开摘要' });
  }
}

// Pool identifiers to reduce rate limiting. Only merge back into the original group.
export async function completeReferenceGroups(groups, limit, rescore, options = {}) {
  const candidates = groups.map(group => {
    const papers = group.referencePapers;
    if (rescore) return papers;
    const first = papers.slice(0, limit);
    return first.every(p => p.abstract?.trim()) ? first : papers;
  });
  const missing = candidates.flatMap((papers, i) => groups[i].retrieval.abstractsChecked ? [] :
    papers.filter(p => !p.abstract?.trim() && (doiOf(p.doi) || /^\d{1,10}$/.test(p.pmid))));
  const matches = new Map();
  const signal = workflowSignal(AbortSignal.timeout(options.budgetMs ?? 30000));
  for (let i = 0; i < missing.length && !signal.aborted; i += 16) {
    await completeBatch(missing.slice(i, i + 16), matches, { ...options, signal });
  }
  workflowStage('正在核对参考论文摘要');
  for (const paper of missing) {
    if (!matches.has(paper)) matches.set(paper, { abstractLookup: '摘要补查超时' });
  }
  return groups.map((group, index) => {
    const papers = candidates[index].map(p => matches.has(p) ? { ...p, ...matches.get(p) } : p);
    // An old report may need its first lookup. Rescoring never replaces or reorders papers.
    const selected = rescore ? papers : papers.sort((a, b) =>
      Number(Boolean(b.abstract?.trim())) - Number(Boolean(a.abstract?.trim()))).slice(0, limit);
    return { ...group, retrieval: { ...group.retrieval, abstractsChecked: true }, referencePapers: selected };
  });
}
