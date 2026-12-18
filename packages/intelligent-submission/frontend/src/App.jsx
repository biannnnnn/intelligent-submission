import { submissionLabels } from '../../shared/submission-type.mjs';
import { useEffect, useRef, useState } from 'react';
import {
  Check, ChevronDown, ChevronRight, CircleHelp, FileText,
  FileUp, History, Library, LoaderCircle, Plus, Settings2, ShieldCheck,
  Sparkles, SquarePen, X, Bookmark, Compass,
} from 'lucide-react';
import { KnowledgeLibrary } from './KnowledgeLibrary.jsx';
import { RankerModelDialog } from './RankerModelDialog.jsx';
import { Workflow, StageBar } from './Workflow.jsx';
import { api } from './api.js';
import { useWorkspaceState, resetUploadDraft } from './workspace-state.js';
import { projectTargetLanguage } from '../../shared/submission-language.mjs';

function initialSettings(project) {
  const saved = project?.reviewFlow?.hyperparameters;
  return {
    k: 5, n: 3, recentYears: 3, useAI: true, submissionType: 'journal',
    ...saved,
    targetLanguage: saved?.targetLanguage || (project ? projectTargetLanguage(project) : 'all'),
    keywords: project?.profile.keywords?.join('，') || '',
    researchField: project?.profile.researchField || '',
    accessPreference: project?.profile.accessPreference || '不限',
  };
}
const nav = [['match', Compass, '智能投稿'], ['library', Library, '论文库'], ['history', History, '历史记录']];

export default function App() {
  const [view, setView] = useWorkspaceState('view', 'match');
  const [project, setProject] = useWorkspaceState('project', null);
  const [settings, setSettings] = useWorkspaceState('parameters.' + (project?.id || 'upload'), initialSettings(project));
  const [projects, setProjects] = useState([]);
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [modal, setModal] = useState('');
  const [progress, setProgress] = useState('');

  const refresh = () => api.modelStatus().then(setStatus).catch(e => setError(e.message));
  useEffect(() => { refresh(); }, []);
  useEffect(() => {
    if (!status?.remoteRankersOnly || status.ranker?.available) return;
    const timer = setInterval(() => {
      if (!document.hidden && !busy) refresh();
    }, 20000);
    return () => clearInterval(timer);
  }, [status, busy]);
  useEffect(() => {
    if (view === 'history') api.listProjects().then(setProjects).catch(e => setError(e.message));
  }, [view]);
  useEffect(() => {
    if (!project || busy !== 'review') return;
    let active = true;
    let timer;
    const poll = () => api.reviewProgress(project.id).then(info => {
      if (active && info.running) setProgress(info.message + ' · 已用时 ' + info.elapsedSeconds + ' 秒');
    }).catch(() => {
      if (active) setProgress('暂时无法获取进度，正在等待后台响应…');
    }).finally(() => {
      if (active) timer = setTimeout(poll, 1800);
    });
    poll();
    return () => { active = false; clearTimeout(timer); };
  }, [project?.id, busy]);

  function navigate(next) {
    setView(next);
    setError('');
    window.scrollTo(0, 0);
  }

  function newPaper() {
    resetUploadDraft();
    setProject(null);
    navigate('match');
  }

  async function runAction(name, action) {
    if (busy) return;
    setError('');
    setProgress('');
    setBusy(name);
    try {
      const next = await action();
      setProject(next);
      return next;
    } catch (e) {
      setError(e.message);
      window.scrollTo(0, 0);
    } finally {
      setBusy('');
    }
  }

  async function analyze(create) {
    const result = await runAction('upload', create);
    if (!result) return;
    resetUploadDraft();
    navigate('match');
  }

  async function open(item) {
    if (await runAction('open', () => api.getProject(item.id))) navigate('match');
  }

  const preferences = { settings, setSettings, status, setModal, busy };
  return <>
    <header className="top"><div className="top-inner">
      <button className="brand" disabled={!!busy} onClick={newPaper}><img src="/mark.svg" alt="" />知刊</button>
      <nav>{nav.map(([key, Icon, label]) => <button key={key} aria-current={view === key ? 'page' : undefined} disabled={!!busy} onClick={() => navigate(key)}>
        <Icon size={18}/>{label}</button>)}</nav>
      <div className="tools">
        <button onClick={() => setModal('help')} aria-label="使用指南"><CircleHelp size={18}/><span>使用指南</span></button>
        <button className="icon" aria-label="服务设置" title="服务设置" disabled={!!busy} onClick={() => { refresh(); setModal('settings'); }}><Settings2 size={19}/></button>
      </div>
    </div></header>
    <main>
      {error && <div className="error-banner" role="alert">{error}<button onClick={() => setError('')} aria-label="关闭提示"><X size={18}/></button></div>}
      {view === 'match' && !project && <Upload busy={busy} status={status} analyze={analyze} onError={setError}/>}
      {view === 'history' && <section className="page">
        <div className="line"><h2>历史记录</h2><button className="button button-primary" onClick={newPaper} disabled={!!busy}><Plus size={17}/>新建投稿</button></div>
        {projects.map(item => <button className="history surface-card" key={item.id} onClick={() => open(item)} disabled={!!busy}>
          <FileText/><div><strong>{item.name}</strong><p>{new Date(item.updatedAt).toLocaleString('zh-CN')} · {item.submissionType && submissionLabels[item.submissionType] + ' · '}{item.status}</p>
          {item.favorite && <span><Bookmark size={14}/>{item.favorite}</span>}</div><ChevronRight/>
        </button>)}
        {!projects.length && <p className="empty">暂无投稿记录。上传论文后，可在这里继续查看结果。</p>}
      </section>}
      {view === 'library' && <div className="page"><KnowledgeLibrary/></div>}
      {view === 'match' && project && <section className="page flow-page">
        <div className="line project-meta">
          <span><FileText size={16}/> {project.document.filename} · {project.status}</span>
          <button className="link" onClick={newPaper} disabled={!!busy}><Plus size={17}/>新建投稿</button>
        </div>
        <h1 className="paper-title">{project.name}</h1>
        <Workflow key={project.id} {...preferences} project={project} progress={progress} runAction={runAction} clearError={() => setError('')}/>
      </section>}
    </main>
    {modal === 'ranker' && <RankerModelDialog status={status} refresh={refresh} onClose={() => { setModal(''); refresh(); }}/>}
    {['settings', 'help'].includes(modal) && <InfoDialog mode={modal} status={status} onClose={() => setModal('')} onModels={() => setModal('ranker')}/>}
  </>;
}

function Upload({ analyze, onError, busy, status }) {
  const [tab, setTab] = useWorkspaceState('upload.tab', 'file');
  const [file, setFile] = useWorkspaceState('upload.file', null);
  const [title, setTitle] = useWorkspaceState('upload.title', '');
  const [abstract, setAbstract] = useWorkspaceState('upload.abstract', '');
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const input = useRef(null);
  const [researchField, setResearchField] = useWorkspaceState('upload.researchField', '');
  const [keywords, setKeywords] = useWorkspaceState('upload.keywords', '');
  const [accessPreference, setAccessPreference] = useWorkspaceState('upload.accessPreference', '不限');
  const [useAI, setUseAI] = useWorkspaceState('upload.useAI', false);
  const semantic = Boolean(useAI && status?.llm.configured);

  function choose(value) {
    setDragging(false);
    if (!value || busy) return;
    setFile(null);
    if (!/\.(pdf|docx|txt|md)$/i.test(value.name)) return onError('请选择 PDF、DOCX、TXT 或 Markdown 文件。');
    if (value.size > 15 * 1024 * 1024) return onError('论文文件不能超过 15 MB。');
    onError('');
    setFile(value);
  }

  function submit(event) {
    event.preventDefault();
    if (tab === 'file' && !file) return input.current.click();
    if (tab === 'text' && (!title.trim() || abstract.trim().length < 40)) return onError('请输入标题和至少 40 个字符的论文摘要。');
    const body = new FormData();
    if (tab === 'text') {
      body.append('title', title.trim());
      body.append('abstract', abstract.trim());
    }
    const paper = tab === 'file' ? file : new File([title.trim() + '\n\n摘要：' + abstract.trim()], '论文摘要.txt', { type: 'text/plain' });
    body.append('paper', paper);
    body.append('useAI', String(semantic));
    body.append('researchField', researchField);
    body.append('keywords', keywords);
    body.append('accessPreference', accessPreference);
    analyze(() => api.analyze(body));
  }

  return <section className="home">
    <div className="sky" aria-hidden="true"/>
    <div className="intro"><h1>找到适合论文的<span>期刊或会议</span></h1>
      <p>筛选投稿目标，检索近期相似论文，分组对比稿件评分</p>
    </div>
    <form className="desk" onSubmit={submit}>
      <div className="tabs line">
        <div>{[['file', FileUp, '上传论文'], ['text', SquarePen, '粘贴摘要']].map(([id, Icon, text]) =>
          <button type="button" key={id} aria-pressed={id === tab} disabled={!!busy} onClick={() => { setTab(id); onError(''); }}><Icon size={18}/>{text}</button>)}</div>
        <button type="button" className="sample" disabled={!!busy} onClick={() => analyze(api.createDemo)}><FileText size={16}/>试用示例论文<ChevronRight size={14}/></button>
      </div>
      {tab === 'file' ? <>
        <input hidden type="file" ref={input} accept=".pdf,.docx,.md,.txt" onChange={event => { choose(event.target.files[0]); event.target.value = ''; }}/>
        <div className={'drop' + (dragging ? ' dragging' : '')}>
          <button type="button" disabled={!!busy} onClick={() => input.current.click()}
            onDragOver={e => { e.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={e => { e.preventDefault(); choose(e.dataTransfer.files[0]); }}>
            <img width="108" height="91" src="/upload.svg" alt=""/>
            {file ? <><strong>{file.name}</strong><small>{(file.size / 1048576).toFixed(2)} MB · 点击更换文件</small></> :
              <><strong>将论文拖到这里，或<span>点击上传</span></strong><small>支持 PDF、DOCX、TXT、Markdown，最大 15 MB</small></>}
          </button>
          {file && <button type="button" className="icon" disabled={!!busy} onClick={() => setFile(null)} aria-label="移除文件"><X size={18}/></button>}
        </div>
      </> : <div className="paste">
        <input required maxLength={500} aria-label="论文标题" placeholder="请输入论文标题" value={title} onChange={event => setTitle(event.target.value)}/>
        <textarea required maxLength={16000} aria-label="论文摘要" placeholder="粘贴论文摘要（至少 40 个字符）" value={abstract} onChange={event => setAbstract(event.target.value)}/>
      </div>}
      <div className="actions">
        <button type="button" className="pref" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Settings2 size={19}/>解析选项<ChevronDown size={15}/>
        </button>
        <span>{semantic ? 'DeepSeek 语义画像' : '本地解析'}</span>
        <button className="button button-primary cta" disabled={!!busy}>
          {busy ? <><LoaderCircle className="spin" size={19}/>正在解析…</> : <><Sparkles size={19}/>解析论文</>}
        </button>
      </div>
      {expanded && <fieldset className="options" disabled={!!busy}>
        <label>研究方向<input value={researchField} onChange={e => setResearchField(e.target.value)} placeholder="例如，人工智能" maxLength={80}/></label>
        <label>补充关键词<input value={keywords} onChange={e => setKeywords(e.target.value)} placeholder="多个词请用逗号分隔" maxLength={300}/></label>
        <label>开放获取偏好<select value={accessPreference} onChange={e => setAccessPreference(e.target.value)}>{['不限','开放获取','混合模式'].map(text => <option key={text}>{text}</option>)}</select></label>
        <label className="check wide"><input type="checkbox" checked={semantic} disabled={!status?.llm.configured} onChange={e => setUseAI(e.target.checked)}/>启用大模型语义画像{!status?.llm.configured && '（需配置 DeepSeek）'}</label>
      </fieldset>}
    </form>
    <p className="privacy"><ShieldCheck size={16}/>{semantic ? '论文正文将发送给 DeepSeek 分析，原件保存在本机' : '论文保存在本机，解析后可确认检索与评分参数'}</p>
    <StageBar/>
  </section>;
}

function InfoDialog({ mode, status, onClose, onModels }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className="info" onCancel={onClose} aria-labelledby="dialog-title">
    <div className="line"><h2 id="dialog-title">{mode === 'help' ? '使用指南' : '服务设置'}</h2><button className="icon" aria-label="关闭" onClick={onClose}><X size={18}/></button></div>
    {mode === 'help' ? <>
      <h3>01　解析与确认</h3><p>选择可提取文字的文件、粘贴摘要或打开示例论文。确认投稿类型、关键词、目标语言、候选及论文数量、年份。评分固定使用训练好的 0.6B Ranker。</p>
      <h3>02　筛选、检索和评分</h3><p>可运行完整流程，也可以先选择期刊、会议或两者均可，再按来源检索近期相似论文，最后用同一批标题和摘要评分。本地目录仅供初筛，不生成同刊基线。</p>
      <h3>03　确定投稿顺序</h3><p>查看征稿范围、命中词和对比依据，标记首选期刊或会议。也可直接进入第五步，粘贴评审意见生成修改建议。匹配分不代表录用概率，投稿前请核对官网信息。</p>
      <p>上传的原件与解析文本会保存到本机论文库。删除库中论文会保留历史报告。请使用同一浏览器访问，清除网站数据将丢失工作区访问凭据。</p>
    </> : <>
      <p>检索期刊、会议与相似论文需要 OpenAlex。分组评分固定使用训练好的 Qwen3 0.6B Ranker。</p>
      <h3>OpenAlex · {status?.scholarlySearch.configured ? '已配置' : '待配置'}</h3>
      <p>在 packages/intelligent-submission/.env 中填写 OPENALEX_API_KEY。</p>
      <h3>DeepSeek · {status?.llm.configured ? status.llm.model : '待配置'}</h3>
      <p>在同一文件填写 DEEPSEEK_API_KEY，重启后端生效。DeepSeek 仅用于论文解析、语义画像、检索规划和评审回复。</p>
      {status?.remoteRankersOnly && <>
        <h3>服务器 Ranker</h3>
        <p>由服务器处理标题和摘要，无需本机下载。请保持投稿后端与评分服务器之间的私网连接。</p>
      </>}
      <button className="button button-secondary" onClick={onModels} disabled={!status}>{status?.remoteRankersOnly ? '查看 0.6B 连接状态' : '管理本地 Ranker 模型'}</button>
      <h3>本地目录 <Check size={17}/> 可用</h3><p>可在第一步使用 71 本期刊的本地目录初筛，仅提供范围匹配建议。</p>
    </>}
  </dialog>;
}
