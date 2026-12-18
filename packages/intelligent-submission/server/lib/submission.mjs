import { completeReferenceGroups } from './reference-abstracts.mjs';
import { venueLabel } from '../../shared/submission-type.mjs';
import { localRankers } from './local-ranker.mjs';
import { supplementChineseJournals, selectLanguageCandidates } from './language-discovery.mjs';
import { discoverJournalSourcesFromWorks, getOpenAlexStatus, findRecentSimilarPapers } from './scholarly-search.mjs';
import { scoringModel } from '../../shared/scoring-model.mjs';
import {
  getRankerServiceStatus,
  remoteRankersOnly,
  scoreFromRanker,
  scorePapersWithRanker,
} from './ranker-client.mjs';
import {
  compareWithJournalBenchmark,
  enrichJournalMetrics,
  selectDistinctJournals,
} from './review-flow.mjs';
import { prestigeBandForDiscovered } from './journal-discovery.mjs';
import { workflowStage } from './workflow-progress.mjs';
import { getDeepSeekStatus, generateJournalSearchPlanWithDeepSeek } from './deepseek.mjs';

function failure(status, details) {
  return Object.assign(new Error(details.error), { status, code: details.code });
}

// A continuation reads the server's saved evidence, never papers or scores supplied by the browser.
export async function runSubmission(project, options, keywords) {
  const phase = options.phase ?? 'full';
  if (!['discover', 'retrieve', 'score', 'full'].includes(phase)) {
    throw failure(422, { error: '未知的投稿步骤。' });
  }
  const resume = phase === 'retrieve' || phase === 'score';
  const previous = project.reviewFlow;
  if (resume && (!previous?.discovery || previous.generatedAt !== options.generatedAt ||
    (phase === 'score' && previous.journals.some(item => !item.retrieval)))) {
    throw failure(409, { error: '检索记录不完整或已更新，请从历史记录重新打开项目。' });
  }
  // Old requests and saved flows may name a retired scorer. Never route by those values.
  const openAlex = getOpenAlexStatus();
  if (phase !== 'score' && !openAlex.configured) {
    throw failure(422, { error: '未配置 OPENALEX_API_KEY，无法执行学术检索。' });
  }
  const base = resume ? previous : await discover(project, options, keywords);
  const scoring = phase === 'full' || phase === 'score';
  const scorer = scoring ? await requireScorer() : null;
  const records = [];
  for (const [index, item] of base.journals.entries()) {
    const position = `${index + 1}/${base.journals.length}`;
    const record = phase === 'full' || phase === 'retrieve'
      ? await retrieve(item.journal, base, position)
      : item;
    records.push(record);
  }
  const prepared = phase === 'discover' ? records : await completeReferenceGroups(records, base.hyperparameters.n, phase === 'score');
  const results = [];
  for (const [index, record] of prepared.entries()) {
    results.push(scoring ? await score(project, record, `${index + 1}/${prepared.length}`) : record);
  }
  workflowStage('正在保存评估结果');
  return {
    ...base,
    generatedAt: new Date().toISOString(),
    hyperparameters: { ...base.hyperparameters, scoringModel: scoringModel.id, submissionType: options.submissionType },
    scoring: { model: scoringModel.id, label: scoringModel.label, kind: scoringModel.kind },
    services: {
      openAlex: phase === 'score' ? base.services.openAlex : openAlex,
      ranker: scorer,
      scorer,
    },
    journals: results,
    notice: scoring
      ? `${scoringModel.label} 按${venueLabel(options.submissionType)}分别评分。仅在同批论文内比较，分数不代表录用概率。`
      : '已保存检索结果，尚未进行模型评分。',
  };
}

async function discover(project, options, keywords) {
  if (!keywords.length) throw failure(422, { error: '请补充研究方向或关键词后重试。' });
  const targetLanguage = project.profile.targetLanguage;
  const journalCount = Math.max(2, Math.min(Math.floor(Number(options.k)) || 5, 8));
  const papersPerJournal = Math.max(1, Math.min(Math.floor(Number(options.n)) || 3, 8));
  const recentYears = Math.max(1, Math.min(Math.floor(Number(options.recentYears)) || 3, 8));
  let searchQueries = [];
  let searchSubjects = [];
  let discoveryMethod = 'openalex-web-discovery';
  let discoveryModel = null;
  let llmError = null;
  if (getDeepSeekStatus().configured && options.useAI !== false) {
    try {
      workflowStage('正在调用 DeepSeek 生成检索方案（单次最多等待 10 分钟）');
      const plan = await generateJournalSearchPlanWithDeepSeek(project, { targetLanguage, submissionType: options.submissionType });
      searchQueries = plan.searchQueries;
      searchSubjects = plan.subjects;
      discoveryMethod = 'openalex-web-discovery+llm-search-plan';
      discoveryModel = plan.model;
    } catch (error) {
      // Check workflow cancellation before recovering from a planning failure.
      workflowStage('检索方案生成失败，正在检查备用检索方式');
      llmError = error.message;
      workflowStage('DeepSeek 检索规划不可用，正在使用论文已有关键词继续检索');
    }
  }
  if (!searchQueries.length) {
    searchQueries = targetLanguage === 'zh' ? keywords.slice(0, 4) : [keywords.slice(0, 8).join(' ')];
    discoveryMethod = 'openalex-web-discovery+keyword-fallback';
  }
  const worksPerQuery = Math.max(10, Math.min(Number(options.worksPerQuery) || 50, 100));
  const minWorksCount = Math.max(0, Math.min(Number(options.minWorksCount) || 500, 1_000_000));
  const venue = venueLabel(options.submissionType);
  const types = options.submissionType === 'both' ? ['journal', 'conference'] : [options.submissionType || 'journal'];
  workflowStage(`正在通过 OpenAlex 检索候选${venue}`);
  const groups = await Promise.all(types.map(sourceType => discoverJournalSourcesFromWorks(searchQueries, {
    sourceType,
    limit: Math.max(15, journalCount * 5),
    worksPerQuery,
    targetLanguage,
    recentYears: Math.max(recentYears, 5),
    // Conference proceedings can be indexed by edition, with far fewer papers than a serial.
    minWorksCount: sourceType === 'conference' ? 0 : minWorksCount,
  })));
  const discovery = {
    worksExamined: groups.reduce((sum, group) => sum + group.worksExamined, 0),
    evidenceJournalCount: groups.reduce((sum, group) => sum + group.evidenceJournalCount, 0),
    errors: groups.flatMap((group, i) => group.errors.map(error => ({ ...error, sourceType: types[i] }))),
  };
  if (targetLanguage === 'zh' && types.includes('journal')) {
    workflowStage('正在核验中文期刊目录与相关论文证据');
    const supplement = await supplementChineseJournals(searchQueries, [...keywords, ...searchSubjects], {
      recentYears: Math.max(recentYears, 5),
      targetCount: Math.max(Math.ceil(journalCount / 2), journalCount - (groups[1]?.sources.length || 0)),
      existingSources: groups[0].sources, minWorksCount, onProgress: workflowStage,
    });
    discovery.chineseExpansion = supplement.stats;
    groups[0].sources.push(...supplement.sources);
    discovery.errors.push(...supplement.errors);
  }
  // Interleave independent rankings so a sparse list gives its unused slots to the other type.
  const lists = groups.map(group => {
    const eligible = selectLanguageCandidates(group.sources, targetLanguage);
    return selectDistinctJournals(prestigeBandForDiscovered(eligible), journalCount);
  });
  const candidates = Array.from({ length: journalCount }, (_, i) => lists.map(list => list[i]))
    .flat().filter(Boolean).slice(0, journalCount);
  if (!candidates.length && discovery.errors.length) {
    throw failure(503, { error: `学术检索未能完成：${discovery.errors[0].message} 本次不能判断是否存在匹配${venue}，请在服务恢复后重试。`, code: 'SCHOLARLY_SERVICE_UNAVAILABLE' });
  }
  if (!candidates.length) throw failure(422, { error: options.submissionType === 'journal' && targetLanguage === 'zh' ? '当前条件下未找到语种已核验且有相关论文证据的中文期刊。中文目录目前主要覆盖计算机与信息领域，OpenAlex 收录也可能不完整；本次没有用英文期刊补位。可调整关键词或主动切换投稿语言。' : `未找到符合条件的候选${venue}，请调整关键词或将目标投稿语言设为不限后重试。`, code: 'NO_MATCHING_JOURNALS' });
  return {
    schemaVersion: '1.0.0',
    hyperparameters: { k: journalCount, n: papersPerJournal, recentYears, targetLanguage, useAI: options.useAI !== false },
    keywords,
    journals: candidates.map(journal => ({ journal })),
    languageNotice: [
      types.includes('journal') && targetLanguage === 'zh' && '中文期刊须经目录核验并有相关论文，目录主要覆盖计算机与信息领域。中文期刊的英译元数据可作为检索依据。',
      types.includes('journal') && targetLanguage === 'en' && '英文模式排除已知中文期刊，未核验的期刊请查阅投稿指南。',
      types.includes('conference') && (targetLanguage === 'all' ? '请在会议官网确认本届征稿要求和截止日期。' : '会议按已发表论文的元数据语言筛选，请在会议官网确认本届征稿要求和截止日期。'),
      targetLanguage === 'all' && '不限论文元数据语言，投稿前请核对投稿语种。',
    ].filter(Boolean).join(''),
    discovery: {
      method: discoveryMethod,
      model: discoveryModel,
      llmError,
      searchQueries,
      subjects: searchSubjects,
      queryCount: searchQueries.length,
      worksExamined: discovery.worksExamined,
      evidenceJournalCount: discovery.evidenceJournalCount,
      sourceCount: groups.reduce((sum, group) => sum + group.sources.length, 0),
      chineseExpansion: discovery.chineseExpansion || null,
      retrievalErrors: discovery.errors,
      diversityPolicy: `${types.length > 1 ? '期刊与会议各自排序后交替选取，一类不足时由另一类补足。' : ''}候选按挑战程度分档，${types.includes('journal') ? '期刊优先使用已核验的分级，' : ''}缺少分级时按同类来源的 OpenAlex 引用指标估算。`,
    },
  };
}

async function requireScorer() {
  if (!remoteRankersOnly() && await localRankers.installed(scoringModel.id)) await localRankers.start(scoringModel.id);
  const status = await getRankerServiceStatus();
  if (!status.available) {
    const hint = remoteRankersOnly() ? '请检查私网连接和服务器状态。' : '请检查评分服务或启用本地模型。';
    throw failure(503, { error: `0.6B Ranker 暂不可用。${hint}${status.error || ''}` });
  }
  return status;
}

async function retrieve(candidate, flow, position) {
  workflowStage(`正在检索${venueLabel(candidate.type)}近期论文（${position}）`);
  const { n: papersPerJournal, recentYears, targetLanguage } = flow.hyperparameters;
  const keywords = flow.keywords;
  const searchQueries = flow.discovery.searchQueries;
  let retrieval = { source: null, items: [] };
  let retrievalError = null;
  try {
    retrieval = await findRecentSimilarPapers(candidate, keywords, {
      // A bounded reserve from the same venue can replace papers still missing abstracts.
      limit: papersPerJournal * 2,
      preferAbstract: true,
      recentYears,
      targetLanguage,
      queries: targetLanguage === 'zh' ? [...new Set([...(candidate.openAlex?.evidenceQueries || []), ...searchQueries])] : searchQueries,
      source: {
        id: candidate.openAlexId,
        type: candidate.type || 'journal',
        openAlexUrl: candidate.source?.url || null,
        name: candidate.name,
        issn: null,
        worksCount: candidate.openAlex?.worksCount || 0,
        citedByCount: candidate.openAlex?.citedByCount || 0,
        twoYearMeanCitedness: candidate.openAlex?.twoYearMeanCitedness ?? null,
      },
    });
  } catch (error) {
    retrievalError = error.message;
  }
  return {
    journal: enrichJournalMetrics(candidate, retrieval.source),
    retrieval: {
      provider: 'OpenAlex',
      source: retrieval.source,
      queryKeywords: keywords,
      searchQueries: retrieval.queries || searchQueries,
      queryErrors: retrieval.errors || [],
      recentYears,
      error: retrievalError,
    },
    referencePapers: retrieval.items,
  };
}

async function score(project, record, position) {
  const journal = record.journal;
  const manuscript = project.document;
  const references = record.referencePapers.filter(paper => paper.abstract?.trim());
  const missing = { score: null, verdict: 'insufficient_reference_data', modelTrace: null };
  let scoringError = null;
  let scoringTrace = null;
  const scores = new Map();
  if (!manuscript.abstract?.trim()) {
    scoringError = '用户稿件未识别到摘要，0.6B Ranker 需要标题与摘要才能评分。';
  } else if (!references.length) {
    scoringError = '当前年份范围内未找到含有效摘要的相关参考论文，暂不进行批量评分和质量比较，可扩大近期窗口后重试。';
  } else {
    workflowStage(`正在使用 0.6B Ranker 为${venueLabel(journal.type)}评分 ${position}`);
    try {
      const batch = await scorePapersWithRanker([
        { paperId: project.id, title: manuscript.title, abstract: manuscript.abstract },
        ...references.map(paper => ({ paperId: paper.id, title: paper.title, abstract: paper.abstract })),
      ]);
      for (const item of batch.scores) {
        if (Number.isFinite(item.score) && Number.isFinite(item.raw_score)) {
          scores.set(item.paper_id, scoreFromRanker(item, batch.modelTrace));
        }
      }
      if (!scores.has(project.id)) throw new Error('0.6B Ranker 未返回有效的稿件评分。');
      scoringTrace = batch.modelTrace;
    } catch (error) {
      scores.clear();
      scoringError = `0.6B Ranker 评分失败，请稍后重试。${error.message}`;
    }
  }
  const manuscriptScore = scores.get(project.id) || missing;
  const referencePapers = record.referencePapers.map(paper => ({
    ...paper,
    modelScore: scores.get(paper.id) || missing,
    scoringError: !paper.abstract?.trim() ? '缺少有效摘要，未参与评分。'
      : !scoringError && !scores.has(paper.id) ? '0.6B Ranker 未返回该论文的有效评分。' : null,
  }));
  return {
    ...record,
    referencePapers,
    manuscriptScore,
    manuscriptReview: null,
    scoringTrace,
    rankerTrace: scoringTrace,
    scoringError,
    comparison: compareWithJournalBenchmark(manuscriptScore, referencePapers, null, journal.type),
  };
}
