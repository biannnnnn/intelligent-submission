import { localRankers } from './local-ranker.mjs';
import { workflowSignal } from './workflow-progress.mjs';
import crypto from 'node:crypto';
import { scoringModel } from '../../shared/scoring-model.mjs';

const DEFAULT_TIMEOUT_MS = 300_000;
export const remoteRankersOnly = (env = process.env) => env.RANKER_REMOTE_ONLY === '1';

function serviceConfig(env = process.env) {
  return {
    baseUrl: String(env.RANKER_06B_SERVICE_URL || '').trim().replace(/\/+$/, ''),
    apiKey: String(env.RANKER_06B_SERVICE_API_KEY || env.RANKER_SERVICE_API_KEY || env.ONESCIENCE_RANKER_API_KEY || ''),
  };
}

function verifyRanker(info) {
  if (info?.backend !== 'transformers' || info.model !== 'Qwen/Qwen3-0.6B' || !info.adapter_version) {
    throw new Error('未检测到训练好的 Qwen3 0.6B Ranker，请检查评分服务配置。');
  }
}

async function serviceRequest(pathname, options = {}) {
  const local = !options.env && !remoteRankersOnly() && localRankers.connection(scoringModel.id);
  const config = local || serviceConfig(options.env);
  if (!config.baseUrl) throw new Error('请配置 RANKER_06B_SERVICE_URL 或启用本地 0.6B Ranker。');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || DEFAULT_TIMEOUT_MS);
  try {
    const response = await (options.fetchImpl || fetch)(`${config.baseUrl}${pathname}`, {
      method: options.method || 'GET',
      redirect: 'error',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: workflowSignal(controller.signal),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error?.message || `Ranker 服务请求失败（HTTP ${response.status}）。`);
      error.status = response.status;
      error.code = payload.error?.code || null;
      error.details = Array.isArray(payload.error?.details) ? payload.error.details : [];
      throw error;
    }
    return payload;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('Ranker 服务请求超时。');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function getRankerServiceStatus(options = {}) {
  const probe = { ...options, timeoutMs: options.timeoutMs || (remoteRankersOnly(options.env) ? 6000 : 3000) };
  if (!options.env && !remoteRankersOnly() && await localRankers.installed(scoringModel.id) && !localRankers.connection(scoringModel.id)) {
    return { ...scoringModel, available: false, error: '本地模型已下载，请点击启用。' };
  }
  let health;
  try {
    health = await serviceRequest('/health', probe);
    const models = await serviceRequest('/v1/models', probe);
    const backend = models.active || health.backend;
    verifyRanker(backend);
    const capabilities = models.capabilities || health.capabilities || [];
    if (!capabilities.includes('paper_score_batch')) throw new Error('0.6B Ranker 尚未提供批量评分接口。');
    return {
      ...scoringModel, available: true, healthAvailable: true, authenticated: true,
      status: health.status, backend, capabilities,
    };
  } catch (error) {
    return {
      ...scoringModel, available: false, healthAvailable: Boolean(health), authenticated: false, capabilities: [],
      error: error.status === 401 ? '0.6B Ranker 访问密钥无效，请检查后端配置。' : error.message,
    };
  }
}

function scorePaperPayload(paper) {
  const payload = {
    paper_id: String(paper.paperId || paper.id),
    title: String(paper.title || 'Untitled').trim().slice(0, 1000),
    abstract: String(paper.abstract || '').replace(/\s+/g, ' ').trim().slice(0, 24_000),
  };
  const evidence = {
    research_question_contributions: paper.researchQuestionContributions ?? paper.research_question_contributions,
    experimental_setup_datasets: paper.experimentalSetupDatasets ?? paper.experimental_setup_datasets,
    key_findings_conclusion: paper.keyFindingsConclusion ?? paper.key_findings_conclusion,
  };
  for (const [field, value] of Object.entries(evidence)) {
    const normalized = String(value || '').replace(/\s+/g, ' ').trim().slice(0, 24_000);
    if (normalized) payload[field] = normalized;
  }
  return payload;
}

export async function scorePapersWithRanker(papers, options = {}) {
  if (!options.env && !remoteRankersOnly() && await localRankers.installed(scoringModel.id)) await localRankers.start(scoringModel.id);
  const payload = await serviceRequest('/v1/paper-scores', {
    ...options,
    method: 'POST',
    body: {
      request_id: options.requestId || crypto.randomUUID(),
      papers: papers.map(scorePaperPayload),
    },
  });
  verifyRanker(payload.model_trace);
  return {
    scores: payload.scores,
    modelTrace: payload.model_trace,
    disclaimer: payload.disclaimer,
  };
}

export function scoreFromRanker(item, modelTrace = null) {
  const globalCalibration = item.score_method === 'validation_empirical_cdf';
  return {
    score: item.score,
    rawScore: item.raw_score,
    scoreMethod: item.score_method,
    verdict: 'paper_ranker',
    confidence: 0,
    rationale: globalCalibration
      ? `自训练 NAIPv2 Ranker 原始排序分 ${item.raw_score.toFixed(3)}，按固定 validation 分布映射为第 ${item.score} 百分位。`
      : `自训练 NAIPv2 Ranker 原始排序分 ${item.raw_score.toFixed(3)}；当前 ${item.score} 分为本批论文内的相对百分位。`,
    strengths: [],
    risks: [],
    limitations: ['该分数衡量相对学术质量排序，不是期刊适配分或录用概率。'],
    dimensions: null,
    modelTrace,
  };
}

export const __testables = { scorePaperPayload, serviceConfig };
