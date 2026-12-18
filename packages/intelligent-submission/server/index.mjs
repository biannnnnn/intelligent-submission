import { submissionLabels, venueLabel } from '../shared/submission-type.mjs';
import { rankJournalCandidates } from './lib/workflow.mjs';
import { localRankers, LOCAL_RANKERS } from './lib/local-ranker.mjs';
import { addKnowledgeDocument, listKnowledge, getKnowledgeDocument, getKnowledgeOriginal, editKnowledgeDocument, deleteKnowledgeDocument } from './lib/knowledge.mjs';
import { detectManuscriptLanguage, projectTargetLanguage, validTargetLanguage } from '../shared/submission-language.mjs';
import { trackWorkflow, workflowProgress } from './lib/workflow-progress.mjs';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import { extractDocument } from './lib/extractor.mjs';
import { analyzeDocument } from './lib/analyzer.mjs';
import {
  analyzeManuscriptWithDeepSeek,
  getDeepSeekStatus,
} from './lib/deepseek.mjs';
import { getOpenAlexStatus } from './lib/scholarly-search.mjs';
import { getRankerServiceStatus, remoteRankersOnly } from './lib/ranker-client.mjs';
import { enrichJournalMetrics, workflowKeywords } from './lib/review-flow.mjs';
import { runSubmission } from './lib/submission.mjs';
import { journalCatalog, journals } from './data/journals.mjs';
import { getProject, listProjects, patchProject, saveProject } from './lib/store.mjs';

import { generateRebuttal, parseReviewComments } from './lib/rebuttal.mjs';

export const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});
const volatileDocuments = new Map();
const volatileRebuttalDocuments = new Map();

app.use(express.json({ limit: '2mb' }));

function publicDocument(document) {
  const { text, ...metadata } = document;
  return metadata;
}

async function createProjectFromDocument(document, profile, options = {}) {
  const analysis = analyzeDocument(document);
  const modelStatus = getDeepSeekStatus();
  let aiAnalysis = null;
  if (modelStatus.configured && options.useAI !== false) {
    try {
      aiAnalysis = await analyzeManuscriptWithDeepSeek(document);
    } catch (error) {
      aiAnalysis = {
        status: 'error',
        model: modelStatus.model,
        generatedAt: new Date().toISOString(),
        message: '论文已解析，AI 深度评估未完成。已保留标题、摘要、关键词及基础评估，可继续使用。',
      };
      console.error(`Model assessment failed: ${error.message}`);
    }
  }
  const now = new Date().toISOString();
  const project = {
    id: crypto.randomUUID(),
    name: document.title,
    status: aiAnalysis?.status === 'ready' ? 'AI 深度评估已完成' : '已完成初评',
    stage: 1,
    createdAt: now,
    updatedAt: now,
    profile: { ...profile, manuscriptLanguage: detectManuscriptLanguage(document), targetLanguage: profile.targetLanguage || detectManuscriptLanguage(document) },
    document: publicDocument(document),
    analysis,
    aiAnalysis,
    reviewFlow: null,
  };
  volatileDocuments.set(project.id, document);
  await saveProject(project);
  return project;
}

app.get('/api/health', async (_request, response) => {
  response.json({
    ok: true,
    service: 'intelligent-submission',
    version: '0.7.0',
    model: getDeepSeekStatus(),
    scholarlySearch: getOpenAlexStatus(),
    ranker: await getRankerServiceStatus(),
  });
});

app.get('/api/model/status', async (_request, response) => {
  const ranker = await getRankerServiceStatus();
  response.json({
    llm: getDeepSeekStatus(),
    scholarlySearch: getOpenAlexStatus(),
    ranker,
    remoteRankersOnly: remoteRankersOnly(),
    scoringModels: [ranker],
  });
});

app.use('/api/rankers/local', (_request, response, next) => {
  if (remoteRankersOnly()) return response.status(409).json({ error: '已使用服务器评分，无需管理本地模型。' });
  next();
});

app.get('/api/rankers/local', async (_request, response, next) => {
  try { response.json({ models: await localRankers.list() }); } catch (error) { next(error); }
});
app.post('/api/rankers/local/:id/install', async (request, response) => {
  if (!Object.hasOwn(LOCAL_RANKERS, request.params.id)) return response.status(422).json({ error: '不支持的本地 Ranker 模型。' });
  try { response.status(202).json(await localRankers.install(request.params.id)); }
  catch (error) { response.status(409).json({ error: error.message }); }
});

app.post('/api/rankers/local/:id/pause', async (request, response) => {
  if (!Object.hasOwn(LOCAL_RANKERS, request.params.id)) return response.status(422).json({ error: '不支持的本地 Ranker 模型。' });
  try { response.json(await localRankers.pause(request.params.id)); }
  catch (error) { response.status(409).json({ error: error.message }); }
});
app.post('/api/rankers/local/:id/resume', async (request, response) => {
  if (!Object.hasOwn(LOCAL_RANKERS, request.params.id)) return response.status(422).json({ error: '不支持的本地 Ranker 模型。' });
  try { response.json(await localRankers.resume(request.params.id)); }
  catch (error) { response.status(409).json({ error: error.message }); }
});
app.post('/api/rankers/local/:id/cancel', async (request, response) => {
  if (!Object.hasOwn(LOCAL_RANKERS, request.params.id)) return response.status(422).json({ error: '不支持的本地 Ranker 模型。' });
  try { response.json(await localRankers.cancel(request.params.id)); }
  catch (error) { response.status(409).json({ error: error.message }); }
});
app.delete('/api/rankers/local/:id', async (request, response) => {
  if (!Object.hasOwn(LOCAL_RANKERS, request.params.id)) return response.status(422).json({ error: '不支持的本地 Ranker 模型。' });
  try { response.json(await localRankers.remove(request.params.id)); }
  catch (error) { response.status(409).json({ error: error.message }); }
});

app.post('/api/rankers/local/:id/test', async (request, response) => {
  if (!Object.hasOwn(LOCAL_RANKERS, request.params.id)) return response.status(422).json({ error: '不支持的本地 Ranker 模型。' });
  try {
    if (!await localRankers.installed(request.params.id)) return response.status(409).json({ error: '模型尚未安装或已删除，请重新下载安装。' });
    const started = Date.now();
    const connection = await localRankers.start(request.params.id);
    const result = await fetch(`${connection.baseUrl}/v1/models`, { headers: { Authorization: `Bearer ${connection.apiKey}` }, signal: AbortSignal.timeout(10000) });
    if (!result.ok) throw new Error('本地模型未通过连通性检查，请重新启用后重试。');
    response.json({ available: true, message: `连接成功，本地模型服务已就绪（${Date.now() - started} ms）。` });
  } catch (error) { response.status(409).json({ error: error.message }); }
});

app.get('/api/journals', (_request, response) => {
  response.json({
    catalog: { ...journalCatalog, size: journals.length },
    items: journals.map(({ keywords, ...item }) => item),
  });
});

app.get('/api/knowledge', async (req, res, next) => {
  try { res.json(await listKnowledge(req.query.q)); } catch (error) { next(error); }
});
app.get('/api/knowledge/:id', async (req, res, next) => {
  try { const item = await getKnowledgeDocument(req.params.id); if (!item) return res.status(404).json({error:'未找到该知识库论文。'}); res.json(item); } catch (error) { next(error); }
});
app.post('/api/knowledge', upload.single('paper'), async (req, res, next) => {
  try { if (!req.file) return res.status(400).json({error:'请选择论文文件。'}); res.status(201).json(await addKnowledgeDocument(await extractDocument(req.file, { env: {} }), null, req.file)); } catch (error) { next(error); }
});
app.patch('/api/knowledge/:id', async (req, res, next) => {
  try { const item = await editKnowledgeDocument(req.params.id, req.body); if (!item) return res.status(404).json({error:'未找到该论文。'}); res.json(item); } catch (error) { next(error); }
});
app.get('/api/knowledge/:id/download', async (req, res, next) => {
  try {
    const item = await getKnowledgeDocument(req.params.id, true);
    if (!item) return res.status(404).json({error:'未找到该论文。'});
    const originalFile = await getKnowledgeOriginal(req.params.id);
    const name = originalFile?.filename || (item.filename || item.title || 'paper').replace(/\.[^.]+$/, '') + '.txt';
    res.setHeader('Content-Type', originalFile?.mimetype || 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(name));
    const extractedText = item.text || [item.title, item.abstract, (item.keywords || []).join(', ')].filter(Boolean).join('\n\n');
    res.send(originalFile?.data ? Buffer.from(originalFile.data, 'base64') : Buffer.from(extractedText, 'utf8'));
  } catch (error) { next(error); }
});
app.delete('/api/knowledge/:id', async (req, res, next) => {
  try { if (!await deleteKnowledgeDocument(req.params.id)) return res.status(404).json({error:'未找到该知识库论文。'}); res.json({deleted:true}); } catch (error) { next(error); }
});
app.get('/api/projects', async (_request, response, next) => {
  try {
    response.json(await listProjects());
  } catch (error) {
    next(error);
  }
});

app.get('/api/projects/:id', async (request, response, next) => {
  try {
    const project = await getProject(request.params.id);
    if (!project) return response.status(404).json({ error: '未找到该投稿项目。' });
    response.json(project);
  } catch (error) {
    next(error);
  }
});

app.post('/api/analyze', upload.single('paper'), async (request, response, next) => {
  try {
    if (!request.file) return response.status(400).json({ error: '请选择需要分析的论文文件。' });
    const useAI = request.body.useAI === 'true';
    const pasted = typeof request.body.title === 'string' && typeof request.body.abstract === 'string';
    const extracted = await extractDocument(request.file, { ...(!useAI && { env: {} }), pasted });
    if (pasted) {
      extracted.title = request.body.title.trim().slice(0, 500);
      extracted.abstract = request.body.abstract.trim().slice(0, 16000);
      extracted.abstractOnly = true;
      if (!extracted.title || extracted.abstract.length < 40) {
        return response.status(422).json({ error: '请输入标题和至少 40 个字符的论文摘要。' });
      }
    }
    await addKnowledgeDocument(extracted, null, request.file);
    const project = await createProjectFromDocument(
      extracted,
      {
        researchField: request.body.researchField?.trim() || '',
        keywords: String(request.body.keywords || '')
          .split(/[,，;；、]/)
          .map((item) => item.trim())
          .filter(Boolean),
        accessPreference: request.body.accessPreference || '不限',
      },
      { useAI },
    );
    response.status(201).json(project);
  } catch (error) {
    next(error);
  }
});

app.post('/api/demo', async (request, response, next) => {
  try {
    const demoText = `面向科研论文的可解释智能投稿辅助方法\n\n摘要：针对科研人员选刊依据分散、投稿准备重复和审稿意见处理效率低的问题，本研究提出一种可解释的全链路智能投稿辅助框架。该框架融合论文结构分析、期刊知识检索和任务化修订机制，并在计算机科学领域样例数据上开展验证。实验结果表明，该方法能够稳定识别稿件结构风险并生成可追踪的修改任务，为人机协同投稿提供可复现的实现路径。\n\n关键词：学术投稿；智能体；论文评估；期刊推荐；可解释人工智能\n\n1 引言\n学术投稿涉及论文评估、选刊、格式准备和审稿回复等多个阶段。现有工具通常只覆盖其中一个环节，难以保留跨阶段决策依据。本文提出一个统一工作流，并总结三项主要贡献。\n\n2 研究方法\n我们构建包含论文解析器、规则评估器和期刊匹配器的原型系统。数据集包含 120 篇公开论文元数据，按照 8:2 划分测试样本。所有评分参数、随机种子和实验配置均保存在公开配置文件中。\n\n3 实验结果\n与关键词检索基线相比，本方法在 30 个测试样例上的任务覆盖率提高 18.4%。消融实验显示，结构识别和用户偏好分别贡献 9.1% 和 6.3% 的增益，p < 0.05。\n\n4 讨论\n结果表明结构化流程能够提高投稿准备的一致性，但当前样本规模有限，且尚未覆盖不同学科的评价差异。\n\n5 结论\n本文验证了可解释智能投稿辅助流程的可行性，后续将扩大数据规模并引入真实投稿结果。\n\n参考文献\n[1] Author A. Intelligent research workflows. 2024.\n[2] Author B. Journal recommendation systems. 2023.\n[3] Author C. Explainable artificial intelligence. 2022.\n[4] Author D. Scientific document analysis. 2024.\n[5] Author E. Human-AI collaboration. 2021.\n[6] Author F. Scholarly communication. 2020.\n[7] Author G. Reproducible experiments. 2023.\n[8] Author H. Peer review analytics. 2022.\n[9] Author I. Academic writing support. 2024.\n[10] Author J. Research information retrieval. 2021.\n[11] Author K. Submission decision support. 2023.\n[12] Author L. Document quality assessment. 2022.`;
    const fakeFile = { originalname: '示例论文.txt', buffer: Buffer.from(demoText) };
    const extracted = await extractDocument(fakeFile, { env: {} });
    const project = await createProjectFromDocument(
      extracted,
      {
        researchField: '计算机科学',
        keywords: ['智能体', '论文评估', '期刊推荐'],
        accessPreference: '不限',
      },
      { useAI: false },
    );
    response.status(201).json(project);
  } catch (error) {
    next(error);
  }
});

app.patch('/api/projects/:id', async (request, response, next) => {
  try {
    const allowed = ['name'];
    if (Object.hasOwn(request.body, 'favorite')) {
      const current = await getProject(request.params.id);
      if (!current) return response.status(404).json({ error: '未找到该投稿项目。' });
      if (request.body.favorite !== null && !current.reviewFlow?.journals.some(item => item.journal.id === request.body.favorite)) {
        return response.status(422).json({ error: '请从当前候选期刊中选择。' });
      }
      allowed.push('favorite');
    }
    const safePatch = Object.fromEntries(
      Object.entries(request.body).filter(([key]) => allowed.includes(key)),
    );
    const project = await patchProject(request.params.id, safePatch);
    if (!project) return response.status(404).json({ error: '未找到该投稿项目。' });
    response.json(project);
  } catch (error) {
    next(error);
  }
});

app.get('/api/projects/:id/review-progress', async (req, res, next) => {
  try {
    if (!await getProject(req.params.id)) return res.status(404).json({ error: '未找到该投稿项目。' });
    const progress = workflowProgress(req.params.id);
    res.json({ ...progress, elapsedSeconds: progress.startedAt ? Math.floor((Date.now() - progress.startedAt) / 1000) : 0 });
  } catch (error) { next(error); }
});

app.post('/api/projects/:id/review-flow', trackWorkflow, async (request, response, next) => {
  try {
    const project = await getProject(request.params.id);
    if (!project) return response.status(404).json({ error: '未找到该投稿项目。' });
    const resume = ['retrieve', 'score'].includes(request.body.phase);
    const savedType = project.reviewFlow?.hyperparameters?.submissionType || 'journal';
    const { submissionType = resume ? savedType : 'journal' } = request.body;
    if (typeof submissionType !== 'string' || !Object.hasOwn(submissionLabels, submissionType)) {
      return response.status(422).json({ error: '请选择期刊投稿、会议投稿或期刊和会议均可。' });
    }
    if (resume && submissionType !== savedType) return response.status(409).json({ error: '投稿类型已更改，请重新检索候选。' });
    if (request.body.scoringModel === 'catalog' && submissionType !== 'journal') {
      return response.status(422).json({ error: '本地目录仅支持期刊投稿，检索会议请使用 OpenAlex。' });
    }
    if (!resume) {
      const targetLanguage = request.body.targetLanguage ?? projectTargetLanguage(project);
      if (!validTargetLanguage(targetLanguage)) return response.status(422).json({ error: '目标投稿语言必须为中文、英文或不限。' });
      project.profile = { ...project.profile, targetLanguage };
      if (typeof request.body.researchField === 'string') project.profile.researchField = request.body.researchField.trim().slice(0, 80);
      if (['不限', '开放获取', '混合模式'].includes(request.body.accessPreference)) project.profile.accessPreference = request.body.accessPreference;
      if (typeof request.body.keywords === 'string') {
        project.profile.keywords = request.body.keywords.split(/[,，;；、]/).map(s => s.trim()).filter(Boolean).slice(0, 12);
      }
    }
    const keywords = resume ? project.reviewFlow?.keywords : workflowKeywords(project, true);
    if (request.body.scoringModel === 'catalog' && !request.body.phase) {
      const targetLanguage = project.profile.targetLanguage;
      const journalCount = Math.max(2, Math.min(Math.floor(Number(request.body.k)) || 5, 8));
      const candidates = rankJournalCandidates(project)
        .filter(item => targetLanguage === 'all' || (item.language === '中文' ? 'zh' : 'en') === targetLanguage)
        .filter(item => item.scopeHits.length)
        .slice(0, journalCount);
      const reviewFlow = {
        generatedAt: new Date().toISOString(),
        hyperparameters: { k: journalCount, scoringModel: 'catalog', targetLanguage, submissionType },
        scoring: { model: 'catalog', label: '本地目录' },
        keywords,
        journals: candidates.map(item => ({ journal: enrichJournalMetrics(item) })),
        notice: project.document.abstractOnly
          ? '仅根据标题与摘要匹配主题、读者和开放获取偏好。未对论文全文进行结构和证据自检。'
          : '本地目录主要覆盖计算机和人工智能领域。匹配分综合主题、稿件准备度、读者和开放获取偏好，仅供选刊参考。',
      };
      return response.json(await patchProject(project.id, {
        profile: project.profile, reviewFlow, stage: 2,
        favorite: candidates.some(item => item.id === project.favorite) ? project.favorite : null,
        status: candidates.length ? '已完成本地选刊' : '暂无匹配期刊',
      }));
    }
    const reviewFlow = await runSubmission(project, { ...request.body, submissionType }, keywords);
    const stage = request.body.phase === 'discover' ? 2 : request.body.phase === 'retrieve' ? 3 : 4;
    response.json(await patchProject(project.id, {
      reviewFlow,
      ...(!resume && { profile: project.profile }),
      favorite: reviewFlow.journals.some(item => item.journal.id === project.favorite) ? project.favorite : null,
      stage,
      status: stage === 2 ? `已选出候选${venueLabel(submissionType)}` : stage === 3 ? '已检索近期论文' : submissionType === 'journal' ? '已完成同刊比较' : '已完成相似论文比较',
    }));
  } catch (error) {
    next(error);
  }
});

app.post('/api/projects/:id/rebuttal', upload.single('paper'), async (request, response, next) => {
  try {
    const project = await getProject(request.params.id);
    if (!project) return response.status(404).json({ error: '未找到该投稿项目。' });
    const comments = parseReviewComments(request.body?.comments);
    const document = request.file ? await extractDocument(request.file) : volatileRebuttalDocuments.get(project.id) || volatileDocuments.get(project.id);
    if (!document?.text?.trim()) return response.status(422).json({ error: '论文原文已不在内存中，请重新选择论文文件后生成修改建议。' });
    if (!getDeepSeekStatus().configured) return response.status(503).json({ error: 'Rebuttal 需要配置 DeepSeek 后使用。' });
    const rebuttal = await generateRebuttal(document, comments);
    // Persist only the report; uploaded source manuscripts stay in memory.
    volatileRebuttalDocuments.set(project.id, document);
    response.json(await patchProject(project.id, { rebuttal, stage: 5, status: 'Rebuttal 修改建议已生成' }));
  } catch (error) {
    next(error);
  }
});

app.use('/api', (_request, response) => response.status(404).json({ error: '投稿接口不存在。' }));

app.use((error, _request, response, _next) => {
  const isUploadLimit = error?.code === 'LIMIT_FILE_SIZE';
  const status = isUploadLimit ? 413 : error.status || 400;
  const message = isUploadLimit ? '文件不能超过 15 MB。' : error.message || '处理请求时发生错误。';

  response.status(status).json({ error: message, code: error.code });
});
