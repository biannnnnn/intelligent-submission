import { localRankers } from './local-ranker.mjs';
import { supplementChineseJournals, selectLanguageCandidates } from './language-discovery.mjs';
import { discoverJournalSourcesFromWorks, getOpenAlexStatus, findRecentSimilarPapers } from './scholarly-search.mjs';
import {
  fallbackManuscriptScore,
  fallbackReferenceScore,
} from './reviewer-client.mjs';
import {
  getRankerServiceStatus,
  scoreFromRanker,
  scorePapersWithRanker,
} from './ranker-client.mjs';
import {
  getDeepSeekScorerStatus,
  scoreFromDeepSeek,
  scorePapersWithDeepSeek,
} from './deepseek-scorer.mjs';
import {
  DEFAULT_SCORING_MODEL,
  normalizeScoringModel,
  scoringModelDefinition,
} from './scoring-models.mjs';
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
    throw failure(422, { error: '未知的选刊步骤。' });
  }
  const resume = phase === 'retrieve' || phase === 'score';
  const previous = project.reviewFlow;
  if (resume && (!previous?.discovery || previous.generatedAt !== options.generatedAt ||
    (phase === 'score' && previous.journals.some(item => !item.retrieval)))) {
    throw failure(409, { error: '检索记录不完整或已更新，请从历史记录重新打开项目。' });
  }
  const scoringModel = normalizeScoringModel(options.scoringModel || (resume && previous.hyperparameters.scoringModel) || DEFAULT_SCORING_MODEL);
  if (!scoringModel) throw failure(422, { error: '请选择 DeepSeek 或有效的 Ranker 模型。' });
  const definition = scoringModelDefinition(scoringModel);
  const openAlex = getOpenAlexStatus();
  if (phase !== 'score' && !openAlex.configured) {
    throw failure(422, { error: '未配置 OPENALEX_API_KEY，无法执行期刊 Web 检索。' });
  }
  const base = resume ? previous : await discover(project, options, keywords, scoringModel);
  const scoring = phase === 'full' || phase === 'score';
  const scorer = scoring ? await requireScorer(definition) : null;
  const results = [];
  for (const [index, item] of base.journals.entries()) {
    const position = `${index + 1}/${base.journals.length}`;
    const record = phase === 'full' || phase === 'retrieve'
      ? await retrieve(item.journal, base, position)
      : item;
    results.push(scoring ? await score(project, record, scorer, position) : record);
  }
  workflowStage('正在保存评估结果');
  return {
    ...base,
    generatedAt: new Date().toISOString(),
    hyperparameters: { ...base.hyperparameters, scoringModel },
    scoring: { model: scoringModel, label: definition.label, kind: definition.kind },
    services: {
      openAlex: phase === 'score' ? base.services.openAlex : openAlex,
      ranker: definition.kind === 'ranker' ? scorer : null,
      scorer,
    },
    journals: results,
    notice: scoring
      ? `${definition.label} 按期刊分别评分。仅在同批论文内比较，分数不代表录用概率。`
      : '已保存检索结果，尚未进行模型评分。',
  };
}

async function discover(project, options, keywords, scoringModel) {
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
      const plan = await generateJournalSearchPlanWithDeepSeek(project, { targetLanguage });
      searchQueries = plan.searchQueries;
      searchSubjects = plan.subjects;
      discoveryMethod = 'openalex-web-discovery+llm-search-plan';
      discoveryModel = plan.model;
    } catch (error) {
      // Check workflow cancellation before recovering from a planning failure.
      workflowStage('检索方案生成失败，正在检查备用检索方式');
      if (options.phase !== 'discover' && scoringModel === 'deepseek') throw error;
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
  workflowStage('正在通过 OpenAlex 检索候选期刊');
  const discovery = await discoverJournalSourcesFromWorks(searchQueries, {
    limit: Math.max(15, journalCount * 5),
    worksPerQuery,
    targetLanguage,
    recentYears: Math.max(recentYears, 5),
    minWorksCount,
  });
  if (targetLanguage === 'zh') {
    workflowStage('正在核验中文期刊目录与相关论文证据');
    const supplement = await supplementChineseJournals(searchQueries, [...keywords, ...searchSubjects], { recentYears: Math.max(recentYears, 5), targetCount: journalCount, existingSources: discovery.sources, minWorksCount, onProgress: workflowStage });
    discovery.chineseExpansion = supplement.stats;
    discovery.sources.push(...supplement.sources);
    discovery.errors.push(...supplement.errors);
  }
  const discoveredCandidates = selectLanguageCandidates(discovery.sources.filter(source => !source.worksCount || source.worksCount >= minWorksCount), targetLanguage);
  prestigeBandForDiscovered(discoveredCandidates);
  const candidates = selectDistinctJournals(discoveredCandidates, journalCount);
  if (!candidates.length && discovery.errors.length) {
    throw failure(503, { error: `学术检索未能完成：${discovery.errors[0].message} 本次不能判断是否存在匹配期刊，请在服务恢复后重试。`, code: 'SCHOLARLY_SERVICE_UNAVAILABLE' });
  }
  if (!candidates.length) throw failure(422, { error: targetLanguage === 'zh' ? '当前条件下未找到语种已核验且有相关论文证据的中文期刊。中文目录目前主要覆盖计算机与信息领域，OpenAlex 收录也可能不完整；本次没有用英文期刊补位。可调整关键词或主动切换投稿语言。' : '检索已完成，但当前条件下没有符合目标语言及筛选要求的候选期刊，请调整条件后重试。', code: 'NO_MATCHING_JOURNALS' });
  return {
    schemaVersion: '1.0.0',
    hyperparameters: { k: journalCount, n: papersPerJournal, recentYears, targetLanguage, useAI: options.useAI !== false },
    keywords,
    journals: candidates.map(journal => ({ journal })),
    languageNotice: targetLanguage === 'zh' ? '中文模式使用已核验语种的期刊目录，并要求相关论文证据；目录目前主要覆盖计算机与信息领域。中文期刊的英译标题、摘要可作为检索证据，不会因此被改判为英文期刊。' : targetLanguage === 'en' ? '英文模式检索英文论文元数据，并排除目录中已知中文期刊；未经目录核验的期刊，仍需查看官网确认投稿语种。' : '不限模式不限制论文元数据语言，投稿前请核对期刊作者指南。',
    discovery: {
      method: discoveryMethod,
      model: discoveryModel,
      llmError,
      searchQueries,
      subjects: searchSubjects,
      queryCount: searchQueries.length,
      worksExamined: discovery.worksExamined,
      evidenceJournalCount: discovery.evidenceJournalCount,
      sourceCount: discovery.sources.length,
      chineseExpansion: discovery.chineseExpansion || null,
      retrievalErrors: discovery.errors,
      diversityPolicy: '至少覆盖高挑战、稳健、广覆盖三个梯度（候选充足时）；分级优先权威 JIF/CCF/中科院，缺失时用 OpenAlex 引用指标近似分档。',
    },
  };
}

async function requireScorer(definition) {
  if (definition.kind === 'deepseek') {
    const status = getDeepSeekScorerStatus();
    if (!status.available) throw failure(503, { error: '请先配置 DEEPSEEK_API_KEY，或安装并选择本地 Ranker。' });
    return { ...status, ...definition };
  }
  if (await localRankers.installed(definition.id)) await localRankers.start(definition.id);
  const status = await getRankerServiceStatus({ modelId: definition.id });
  if (!status.available) throw failure(409, { error: '所选 Ranker 未就绪，请先下载安装并启用，或选择 DeepSeek。' });
  return status;
}

async function retrieve(candidate, flow, position) {
  workflowStage(`正在检索第 ${position} 本期刊的近期论文`);
  const { n: papersPerJournal, recentYears, targetLanguage } = flow.hyperparameters;
  const keywords = flow.keywords;
  const searchQueries = flow.discovery.searchQueries;
  let retrieval = { source: null, items: [] };
  let retrievalError = null;
  try {
    retrieval = await findRecentSimilarPapers(candidate, keywords, {
      limit: papersPerJournal,
      preferAbstract: true,
      recentYears,
      targetLanguage,
      queries: targetLanguage === 'zh' ? [...new Set([...(candidate.openAlex?.evidenceQueries || []), ...searchQueries])] : searchQueries,
      source: {
        id: candidate.openAlexId,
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

async function score(project, record, scorerStatus, position) {
  const journal = record.journal;
  const originalDocument = project.document;
  const scoringModel = scorerStatus.id;
  const scorerDefinition = scoringModelDefinition(scoringModel);
  let referencePapers = record.referencePapers.map((paper) => ({
    ...paper,
    modelScore: fallbackReferenceScore(paper),
    scoringError: null,
  }));
  let manuscriptScore = fallbackManuscriptScore(project, journal);
  const manuscriptReview = null;
  let scoringError = null;
  let scoringTrace = null;
  const batchScoringAvailable = scorerStatus.available
    && (scorerDefinition.kind === 'deepseek'
      || scorerStatus.capabilities?.includes('paper_score_batch'));
  if (batchScoringAvailable && originalDocument.abstract?.trim() && referencePapers.some(paper => paper.abstract?.trim())) {
    try {
      const scoreInputs = [
        {
          paperId: project.id,
          title: originalDocument.title,
          abstract: originalDocument.abstract,
        },
        ...referencePapers
          .filter((paper) => paper.abstract?.trim())
          .map((paper) => ({
            paperId: paper.id,
            title: paper.title,
            abstract: paper.abstract,
          })),
      ];
      workflowStage(`正在评分第 ${position} 本期刊（模型单次最多等待 10 分钟）`);
      const scored = scorerDefinition.kind === 'deepseek'
        ? await scorePapersWithDeepSeek(scoreInputs)
        : await scorePapersWithRanker(scoreInputs, { modelId: scoringModel });
      scoringTrace = scored.modelTrace;
      const scoreById = new Map(scored.scores.map((item) => [item.paper_id, item]));
      const manuscriptItem = scoreById.get(project.id);
      if (!manuscriptItem) throw new Error(`${scorerDefinition.label} 未返回用户稿件评分。`);
      const mapScore = scorerDefinition.kind === 'deepseek' ? scoreFromDeepSeek : scoreFromRanker;
      manuscriptScore = mapScore(manuscriptItem, scored.modelTrace);
      referencePapers = referencePapers.map((paper) => {
        const scoreItem = scoreById.get(paper.id);
        return scoreItem
          ? { ...paper, modelScore: mapScore(scoreItem, scored.modelTrace) }
          : { ...paper, scoringError: paper.abstract ? '批量评分结果缺少该论文。' : 'OpenAlex 未提供摘要。' };
      });
    } catch (error) {
      if (scorerDefinition.kind === 'deepseek') throw error;
      scoringError = error.message;
      referencePapers = referencePapers.map((paper) => ({
        ...paper,
        scoringError: paper.abstract ? error.message : 'OpenAlex 未提供摘要。',
      }));
    }
  } else if (batchScoringAvailable && originalDocument.abstract?.trim()) {
    scoringError = '当前年份范围内未找到含有效摘要的相关参考论文，暂不进行批量评分和质量比较；可扩大近期窗口后重试。';
    manuscriptScore = { ...manuscriptScore, score: null, verdict: 'insufficient_reference_data', rationale: scoringError };
    referencePapers = referencePapers.map(paper => ({ ...paper,
      modelScore: { ...paper.modelScore, score: null, verdict: 'insufficient_reference_data', rationale: '该论文缺少有效摘要，未进行模型评分。' },
      scoringError: 'OpenAlex 未提供有效摘要。',
    }));
  } else if (scorerStatus.available && !originalDocument.abstract?.trim()) {
    scoringError = `用户稿件未识别到摘要，${scorerDefinition.label} 不会使用全文替代标题+摘要输入。`;
    referencePapers = referencePapers.map((paper) => ({
      ...paper,
      scoringError: paper.abstract ? scoringError : 'OpenAlex 未提供摘要。',
    }));
  } else if (scorerStatus.available) {
    scoringError = `${scorerDefinition.label} 尚未部署 paper_score_batch 能力。`;
  } else {
    scoringError = scorerStatus.error || `${scorerDefinition.label} 不可用。`;
  }
  return {
    ...record,
    referencePapers,
    manuscriptScore,
    manuscriptReview,
    scoringTrace,
    rankerTrace: scorerDefinition.kind === 'ranker' ? scoringTrace : null,
    scoringError,
    comparison: compareWithJournalBenchmark(manuscriptScore, referencePapers),
  };
}
