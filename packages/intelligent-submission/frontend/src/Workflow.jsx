import { scoringModel } from '../../shared/scoring-model.mjs';
import { submissionLabels, venueLabel } from '../../shared/submission-type.mjs';
import { ArrowRight, Check, ChevronDown, ChevronRight, FileText, LoaderCircle, Settings2 } from 'lucide-react';
import { api } from './api.js';
import { useWorkspaceState } from './workspace-state.js';
import { RebuttalStage } from './RebuttalStage.jsx';
import { Candidates, Papers, Decisions } from './Results.jsx';
import { languageLabels } from '../../shared/submission-language.mjs';
import { workflowKeywords } from '../../shared/submission-keywords.mjs';

const stepsFor = type => ['关键词与参数', '候选' + venueLabel(type), '相似论文评分', '投稿判断', 'Rebuttal 修改建议'];
export function StageBar({ step, go, busy, done, steps = stepsFor('both') }) {
  return <nav className={'steps ' + (go ? 'interactive' : 'preview')} aria-label="智能投稿流程">
    {steps.map((name, index) => {
      const number = index + 1;
      const label = <><b>{done?.[index] && step !== number ? <Check size={16}/> : number}</b>{name}</>;
      return <div key={name}>
        {go ? <button aria-current={step === number ? 'step' : undefined}
          disabled={!!busy} onClick={() => go(number)}>{label}</button> : <span>{label}</span>}
        {number < steps.length && <ChevronRight size={16}/>}
      </div>;
    })}
  </nav>;
}

export function Workflow({ project, settings, setSettings, status, busy, progress, runAction, setModal, clearError }) {
  const flow = project.reviewFlow;
  const online = Boolean(flow?.discovery);
  const retrieved = Boolean(flow?.journals[0]?.retrieval);
  const scored = Boolean(flow?.journals[0]?.comparison);
  const [step, setStep] = useWorkspaceState('stage.' + project.id,
    project.stage === 5 ? 5 : scored ? 4 : retrieved ? 3 : flow ? 2 : 1);
  const type = step === 1 || !flow ? settings.submissionType || 'journal' : flow.hyperparameters.submissionType || 'journal';
  const venue = venueLabel(type);
  const steps = stepsFor(type);
  const unit = type === 'journal' ? '本' : '个';
  const perSource = { journal: '每刊', conference: '每个会议', both: '每个来源' }[type];
  const searchReady = status?.scholarlySearch.configured;
  const modelReady = status?.ranker?.id === scoringModel.id && status.ranker.available;
  const change = key => event => setSettings({ ...settings, [key]: ['k', 'n', 'recentYears'].includes(key)
    ? Number(event.target.value) : event.target.value });
  const model = <div className="model-choice">
    <div>
      <span>评分模型</span>
      <strong>{scoringModel.label} <small className={modelReady ? 'ready' : ''}>{!status ? '检查中' : modelReady ? '已就绪' : '暂不可用'}</small></strong>
    </div>
    <button className="link" type="button" disabled={!!busy || !status} onClick={() => setModal('ranker')}>{status?.remoteRankersOnly ? '连接状态' : '管理 Ranker'}</button>
  </div>;

  function go(number) {
    clearError();
    setStep(number);
    window.scrollTo(0, 0);
  }

  async function run(phase, next) {
    if (phase === 'catalog' && online && !window.confirm('本地初筛会替换本项目的联网检索结果，确定继续吗？')) return;
    const resume = phase === 'retrieve' || phase === 'score';
    const options = phase === 'rerun'
      ? { ...flow.hyperparameters, phase: 'full' }
      : resume
      ? { phase, generatedAt: flow.generatedAt }
      : phase === 'catalog' ? { ...settings, scoringModel: 'catalog', useAI: false }
      : { ...settings, phase, useAI: Boolean(status?.llm.configured && settings.useAI) };
    // Ignore obsolete model preferences in session drafts and saved reruns.
    if (phase !== 'catalog') options.scoringModel = scoringModel.id;
    const result = await runAction('review', () => api.runReviewFlow(project.id, options));
    if (result) go(next);
  }

  const picks = {
    project, busy,
    onPick: favorite => runAction('pick', () => api.patchProject(project.id, { favorite })),
  };
  const setup = <button className="link" disabled={!!busy} onClick={() => setModal('settings')}>服务设置</button>;
  const pending = (step === 2 && !flow) || (step === 3 && !retrieved) || (step === 4 && !scored);
  const from = retrieved ? 3 : online ? 2 : 1;

  return <>
    <StageBar steps={steps} step={step} busy={busy} go={go} done={[!!flow, online, scored, scored, !!project.rebuttal]}/>
    {busy === 'review' && <div className="flow-progress" role="status"><LoaderCircle className="spin" size={20}/>{progress || '正在提交任务，请稍候…'}</div>}
    {step === 1 && <>
      <div className="flow-heading">
        <h2>关键词与检索参数</h2>
        <div className="flow-buttons">
          <button className="button button-secondary" disabled={!!busy || !searchReady} onClick={() => run('discover', 2)}>先检索候选{venue}</button>
          <button className="button button-primary" disabled={!!busy || !searchReady || !modelReady} onClick={() => run('full', 2)}>
            {scored ? '重新运行完整流程' : '运行完整流程'}<ArrowRight size={17}/>
          </button>
        </div>
      </div>
      {(!searchReady || !modelReady) && <div className="line service-note setup-note">
        <span>{!status ? '正在检查服务…' : !searchReady ? `请配置 OpenAlex 以检索${venue}和相似论文。${type === 'journal' ? '也可使用下方的本地目录初筛。' : ''}`
          : `0.6B Ranker 未就绪。可以先检索${venue}和论文，稍后再评分。`}</span>{setup}
      </div>}
      <div className="setup-grid">
        <Profile project={project} settings={settings}/>
        <article className="surface-card controls">
          <h3><Settings2 size={19}/>投稿目标与参数</h3>
          <fieldset className="options" disabled={!!busy}>
            <fieldset className="wide submission-type">
              <legend>投稿类型</legend>
              <div>
                {Object.entries(submissionLabels).map(([id, label]) => <label key={id}>
                  <input type="radio" name="submissionType" value={id} checked={type === id} onChange={change('submissionType')}/>
                  <span>{label}</span>
                </label>)}
              </div>
            </fieldset>
            <label>目标投稿语言<select value={settings.targetLanguage} onChange={change('targetLanguage')}>
              {Object.entries(languageLabels).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
            </select></label>
            {['k','n','recentYears'].map(key => <label key={key}>
              {{ k: type === 'both' ? '候选总数' : '候选' + venue + '数', n: perSource + '近期论文数', recentYears: '检索年份范围' }[key]}
              <select value={settings[key]} onChange={change(key)}>{[1,2,3,4,5,6,7,8].filter(i => key !== 'k' || i >= 2)
                .map(i => <option value={i} key={i}>{key === 'recentYears' ? '近 ' : ''}{i} {{ k: unit, n: '篇', recentYears: '年' }[key]}</option>)}</select>
            </label>)}
            <label>研究方向<input value={settings.researchField} onChange={change('researchField')} maxLength={80} placeholder="例如，人工智能"/></label>
            <label>补充关键词<input value={settings.keywords} onChange={change('keywords')} maxLength={300} placeholder="多个词用逗号分隔"/></label>
            {model}
            {status?.llm.configured && <label className="check wide">
              <input type="checkbox" checked={settings.useAI} onChange={e => setSettings({ ...settings, useAI: e.target.checked })}/>使用 DeepSeek 生成检索方案
            </label>}
          </fieldset>
          <div className="service-note">
            {searchReady && <p>OpenAlex 接收检索词。缺少摘要时，仅用参考论文 DOI 或 PMID 向 Semantic Scholar、Europe PMC、Crossref 或 PubMed 补查。评分模型按{venue}分别比较标题与摘要。</p>}
            {status?.remoteRankersOnly && <p>稿件与参考论文的标题和摘要将发送到私网 Ranker 服务器。</p>}
            {type === 'both' && <p>期刊与会议交替选取，共用候选总数。一类不足时由另一类补足。</p>}
            {type !== 'journal' && <p>会议按已发表论文的语言筛选。如需查找国际会议，可选择英文或不限。</p>}
            {type !== 'conference' && settings.targetLanguage === 'zh' && <p>中文期刊须通过目录核验，主要覆盖计算机与信息领域。</p>}
            {!searchReady && settings.targetLanguage !== 'zh' && <p>配置 OPENALEX_API_KEY 后可联网检索{venue}与论文。</p>}
          </div>
          {type === 'journal' && <details className="local-option">
            <summary>可选 · 本地目录初筛 <ChevronDown size={15}/></summary>
            <p>仅匹配 71 本期刊的范围，不检索相似论文或生成投稿判断。</p>
            <label>开放获取偏好<select disabled={!!busy} value={settings.accessPreference} onChange={change('accessPreference')}>
              {['不限','开放获取','混合模式'].map(text => <option key={text}>{text}</option>)}
            </select></label>
            <button className="button button-secondary" disabled={!!busy} onClick={() => run('catalog', 2)}>运行本地初筛</button>
          </details>}
        </article>
      </div>
    </>}
    {pending && <section className="surface-card missing">
      <h2>{steps[step - 1]}</h2>
      <p>{retrieved ? '请先对稿件与各组相似论文进行批量评分。' : online ? `请先在候选${venue}页面检索近期相似论文。`
        : `请在第一步运行完整流程或先检索候选${venue}。`}</p>
      <button className="button button-primary" onClick={() => go(from)} disabled={!!busy}>前往{steps[from - 1]}<ArrowRight size={16}/></button>
    </section>}
    {step === 2 && flow && <>
      <div className="flow-heading"><h2>候选{venue} <small>{flow.journals.length} / {flow.hyperparameters.k} {unit}</small></h2>
        <div className="flow-buttons">
          <button className="button button-secondary" disabled={!!busy} onClick={() => go(1)}>调整参数</button>
          {online && <button className="button button-primary" disabled={!!busy || (!retrieved && !searchReady)}
            onClick={() => retrieved ? go(3) : run('retrieve', 3)}>
            {retrieved ? '查看相似论文' : '检索近期相似论文'}<ArrowRight size={17}/>
          </button>}
        </div>
      </div>
      {!online && <p className="service-note">本地初筛 · {flow.notice} 请返回第一步启动联网流程。</p>}
      {online && !retrieved && !searchReady && <p>检索近期相似论文需要配置 OpenAlex。{setup}</p>}
      <Candidates {...picks}/>
    </>}
    {step === 3 && retrieved && <>
      <div className="flow-heading"><h2>近期相似论文评分</h2>
        <div className="flow-buttons">
          <button className="button button-secondary" disabled={!!busy} onClick={() => go(2)}>查看候选{venue}</button>
          {scored && <button className="button button-primary" disabled={!!busy} onClick={() => go(4)}>查看投稿判断<ArrowRight size={17}/></button>}
        </div>
      </div>
      <div className="surface-card scoring-controls">
        {model}
        <button className={'button ' + (scored ? 'button-secondary' : 'button-primary')} disabled={!!busy || !modelReady} onClick={() => run('score', 3)}>
          {scored ? '重新' : '开始'}{{ journal: '逐刊评分', conference: '逐会评分', both: '分组评分' }[type]}
        </button>
        {!modelReady && <span>0.6B Ranker 未就绪，{setup}</span>}
      </div>
      {scored && flow.scoring.model !== scoringModel.id && <p className="service-note">这是 {flow.scoring.label} 的历史结果。重新评分将使用 0.6B Ranker。</p>}
      <Papers flow={flow} scored={scored}/>
    </>}
    {step === 4 && scored && <>
      <div className="flow-heading"><h2>投稿判断</h2>
        <div className="flow-buttons">
          <button className="button button-secondary" disabled={!!busy} onClick={() => go(3)}>查看相似论文</button>
          <button className="button button-secondary" disabled={!!busy} onClick={() => go(1)}>调整参数</button>
          <button className="button button-secondary" disabled={!!busy || !searchReady || !modelReady} onClick={() => run('rerun', 4)}>按原参数重跑</button>
          <button className="button button-primary" disabled={!!busy} onClick={() => go(5)}>Rebuttal 修改建议<ArrowRight size={17}/></button>
        </div>
      </div>
      <Decisions {...picks}/>
    </>}
    {step === 5 && <RebuttalStage project={project} busy={busy} runAction={runAction} modelStatus={status}/>}
  </>;
}

function Profile({ project, settings }) {
  const doc = project.document;
  const keywords = workflowKeywords({ document: doc, profile: { ...settings, keywords: settings.keywords.split(/[,，;；、]/) } }, true);
  return <article className="surface-card profile">
    <h3><FileText size={19}/>论文解析</h3>
    <div className="facts">
      <span>{doc.abstractOnly ? '粘贴摘要' : doc.fileType}</span>
      <span>{doc.language}</span>
      {!doc.abstractOnly && <span>参考文献 {doc.referenceCount} 条</span>}
      <span>{doc.metadataExtraction?.method === 'system-model' ? 'DeepSeek 提取' : '本地解析'}</span>
    </div>
    {doc.extractionWarning && <p className="warning">{doc.extractionWarning}</p>}
    {doc.metadataExtraction?.reason === 'model-failed-or-invalid' && <p className="warning">模型未返回有效的论文信息，已使用本地解析结果。请核对标题和摘要。</p>}
    <h4>检索关键词</h4>
    <div className="keyword-cloud">{keywords.map(word => <span key={word}>{word}</span>)}</div>
    {!keywords.length && <p>未识别到有效关键词，请补充研究方向或关键词。</p>}
    {doc.title !== project.name && <><h4>原文标题</h4><p>{doc.title}</p></>}
    <h4>摘要</h4>
    <p className="abstract">{doc.abstract || '未识别到摘要。可继续检索，但无法与参考论文进行质量比较。'}</p>
    {!doc.abstractOnly && <details>
      <summary>结构自检 · {project.analysis.overall} 分 <ChevronDown size={16}/></summary>
      <p>{project.analysis.notice}</p>
      {project.analysis.issues.map(issue => <p key={issue.id}><strong>{issue.title}</strong>　{issue.action}</p>)}
    </details>}
    {project.aiAnalysis?.status === 'ready' && <details open>
      <summary>DeepSeek 语义画像 <ChevronDown size={16}/></summary>
      <p>{project.aiAnalysis.overallAssessment}</p>
      <p>{project.aiAnalysis.centralContribution}</p>
      {project.aiAnalysis.recommendedActions.map((text, index) => <p key={index}>{text}</p>)}
    </details>}
    {project.aiAnalysis?.message && <p>{project.aiAnalysis.message}</p>}
  </article>;
}
