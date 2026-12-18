import { venueLabel } from '../../shared/submission-type.mjs';
import { Bookmark, Check, ChevronDown, ExternalLink } from 'lucide-react';
import { languageLabels } from '../../shared/submission-language.mjs';

const verdicts = {
  above_recent_baseline: '高于近期论文基线',
  near_recent_baseline: '接近近期论文基线',
  below_recent_baseline: '低于近期论文基线',
  insufficient_reference_data: '有效样本不足',
};

function VenueTag({ type = 'journal' }) {
  return <small className={'venue-tag ' + type}>{venueLabel(type)}</small>;
}

function Favorite({ active, busy, onPick, id }) {
  return <button className="button button-secondary" aria-pressed={active} disabled={!!busy} onClick={() => onPick(active ? null : id)}>
    <Bookmark size={16} fill={active ? 'currentColor' : 'none'}/>{active ? '已设为首选' : '设为首选'}
  </button>;
}

export function Candidates({ project, busy, onPick }) {
  const flow = project.reviewFlow;
  const discovery = flow.discovery;
  const type = flow.hyperparameters.submissionType;
  const conferences = flow.journals.filter(item => item.journal.type === 'conference').length;
  return <>
    {discovery && <div className="evidence">
      <strong>OpenAlex · {languageLabels[flow.hyperparameters.targetLanguage]} · {discovery.worksExamined} 条论文记录</strong>
      {type === 'both' && <p>期刊 {flow.journals.length - conferences} 本 · 会议 {conferences} 个，已按两类来源分别筛选。</p>}
      <p>{flow.languageNotice}</p>
      <details><summary>查看检索依据 <ChevronDown size={15}/></summary>
        <p>检索式　{discovery.searchQueries.join(' / ')}</p>
        <p>{discovery.diversityPolicy}</p>
        {discovery.chineseExpansion && <p>扩展核验 {discovery.chineseExpansion.checked} 本中文期刊。</p>}
      </details>
      {discovery.llmError && <p>检索规划失败，已使用论文关键词。{discovery.llmError}</p>}
      {discovery.retrievalErrors?.length > 0 && <p>部分检索未成功。{discovery.retrievalErrors[0].message}</p>}
      {flow.journals.length < flow.hyperparameters.k && <p>符合条件的候选{venueLabel(type)}不足，可返回调整检索词或投稿语种。</p>}
    </div>}
      {!flow.journals.length && <p className="empty">当前目录没有命中研究方向。请补充关键词、放宽语种限制或配置联网检索。</p>}
      {flow.journals.map((item, index) => {
        const journal = item.journal;
        const favorite = journal.id === project.favorite;
        const metrics = journal.metrics;
        return <article key={journal.id} className={'surface-card candidate' + (favorite ? ' favorite' : '')}>
          <div className="line">
            <div><h3><span>{String(index + 1).padStart(2, '0')}</span><VenueTag type={journal.type}/>{journal.name}</h3>
              <p>{[journal.publisher !== '未标注' && journal.publisher, journal.languageEvidence?.label || journal.language || (discovery ? '语种待核实' : '英文'), journal.access !== '未标注' && journal.access].filter(Boolean).join(' · ')}</p>
              <div className="keyword-cloud">
                {discovery && <span>{journal.prestigeLabel}{journal.prestigeBasis === 'openalex-approx' ? ' · 引用指标估算' : ''}</span>}
                {item.referencePapers && <span>近期论文 {item.referencePapers.length} 篇</span>}
                {metrics.ccf && <span>{metrics.ccf}</span>}{metrics.cas && <span>{metrics.cas}</span>}
                {metrics.impactFactor != null && <a href={metrics.impactFactorSource} target="_blank" rel="noreferrer">JIF {metrics.impactFactor} ({metrics.impactFactorYear})</a>}
                {metrics.openAlexTwoYearMeanCitedness != null && <span>OpenAlex 2yr {metrics.openAlexTwoYearMeanCitedness}</span>}
              </div>
            </div>
            <div className="score"><strong>{journal.matchScore}</strong>{discovery ? '主题适配' : '匹配分'}</div>
          </div>
          <p>{journal.profile}</p>
          {journal.reasons.map(reason => <div className="reason" key={reason}><Check size={16}/>{reason}</div>)}
          {!discovery &&
            <details><summary>评分依据与准备建议 <ChevronDown size={15}/></summary>
              {project.document.abstractOnly ?
                <p>按权重 52∶10∶10 对主题 {journal.topicalFit}、读者 {journal.audienceFit} 和开放获取 {journal.accessFit} 取加权平均。</p> :
                <p>主题 {journal.topicalFit} × 52%　结构 {project.analysis.overall} × 16%　证据 {journal.evidenceFit} × 12%　读者 {journal.audienceFit} × 10%　开放获取 {journal.accessFit} × 10%</p>}
              <p>期刊关注方向包括{journal.evidencePreferences.join('、')}。</p>
              {journal.risks.map(risk => <p key={risk}>{risk}</p>)}
              {journal.preparationActions.map(action => <p key={action}>{action}</p>)}
            </details>}
          <footer className="line">
            <div>{journal.source?.url && <a href={journal.source.url} target="_blank" rel="noreferrer">{journal.openAlexId ? 'OpenAlex 来源' : '期刊目录与范围'}<ExternalLink size={14}/></a>}
              {!journal.openAlexId && item.retrieval?.source?.openAlexUrl && <a href={item.retrieval.source.openAlexUrl} target="_blank" rel="noreferrer">OpenAlex 来源</a>}
              {journal.languageEvidence?.url && <a href={journal.languageEvidence.url} target="_blank" rel="noreferrer">语种依据</a>}</div>
            <Favorite active={favorite} busy={busy} onPick={onPick} id={journal.id}/>
          </footer>
        </article>;
      })}
  </>;
}

export function Papers({ flow, scored }) {
  const type = flow.hyperparameters.submissionType || 'journal';
  return <>
    <p>OpenAlex · 近 {flow.hyperparameters.recentYears} 年 · {{ journal: '每刊', conference: '每个会议', both: '每个来源' }[type]}最多 {flow.hyperparameters.n} 篇。
      {scored ? '本轮使用 ' + flow.scoring.label + ' 评分。' : '尚未调用评分模型。'}按{venueLabel(type)}分别组批，仅使用稿件与参考论文的标题和摘要。</p>
    {flow.journals.map(item => <article key={item.journal.id} className="surface-card paper-group">
      <header className="line">
        <h3><VenueTag type={item.journal.type}/>{item.journal.name}</h3>
        <span>检索 {item.referencePapers.length} / {flow.hyperparameters.n} 篇 · 有摘要 {item.referencePapers.filter(p => p.abstract?.trim()).length} 篇</span>
      </header>
      <p>{item.retrieval.searchQueries?.join(' · ')}</p>
      {item.manuscriptScore?.modelTrace && <p className="service-note">本稿在该组的模型分为 <strong>{item.manuscriptScore.score}</strong>，下方为同批参考论文。</p>}
      {item.retrieval.error && <p className="warning">{item.retrieval.error}</p>}
      {item.retrieval.queryErrors?.length > 0 && <p className="warning">部分检索失败。{item.retrieval.queryErrors[0].message}</p>}
      {item.scoringError && <p className="warning">{item.scoringError}</p>}
      {!item.referencePapers.length && <p>该{venueLabel(item.journal.type)}在所选年份内没有返回符合条件的论文。</p>}
      {item.referencePapers.map(paper => {
        const score = paper.modelScore;
        const fallback = score?.verdict?.endsWith('fallback');
        return <section className="reference" key={paper.id}>
          <div className="score"><strong>{score?.score ?? '—'}</strong>{score?.score == null ? '未评分' : fallback ? '检索参考分' : '模型分'}</div>
          <div>
            <small>{paper.year} · {paper.authors?.slice(0, 3).join('、') || '作者信息未提供'}</small>
            <h4><a href={paper.url} target="_blank" rel="noreferrer">{paper.title} <ExternalLink size={14}/></a></h4>
            {score?.rationale && !fallback && <p>{score.rationale}</p>}
            {fallback && <p>检索参考分仅反映检索相关性和元数据完整度，不纳入质量比较。</p>}
            {paper.abstractLookup && <small>{paper.abstractLookup}</small>}
            {paper.scoringError && <p className="warning">{paper.scoringError}</p>}
            {paper.abstract?.trim() ? <details><summary>查看摘要 <ChevronDown size={14}/>{paper.abstractSource && <small>由 {paper.abstractSource} 补全</small>}</summary><p>{paper.abstract}</p></details>
              : !paper.scoringError && <p>缺少摘要，无法参与评分。</p>}
          </div>
        </section>;
      })}
    </article>)}
  </>;
}

export function Decisions({ project, busy, onPick }) {
  const flow = project.reviewFlow;
  return <>
    <p>{flow.notice}</p>
    {flow.journals.map(item => {
      const data = item.comparison;
      const peer = item.journal.type === 'conference' ? '同会' : '同刊';
      const score = item.manuscriptScore;
      const fallback = score.verdict?.endsWith('fallback');
      const prediction = data.isCalibratedProbability && data.acceptancePrediction;
      const favorite = project.favorite === item.journal.id;
      return <article key={item.journal.id} className={'surface-card decision' + (favorite ? ' favorite' : '')}>
        <div className="line">
          <div><h3><VenueTag type={item.journal.type}/>{item.journal.name}</h3>
            <p>{[item.journal.metrics.ccf, item.journal.metrics.cas, item.journal.metrics.impactFactor != null && 'JIF ' + item.journal.metrics.impactFactor,
              item.journal.prestigeBasis === 'openalex-approx' && '引用指标估算', '主题适配 ' + item.journal.matchScore].filter(Boolean).join(' · ')}</p>
          </div>
          <Favorite active={favorite} busy={busy} onPick={onPick} id={item.journal.id}/>
        </div>
        <div className={'benchmark ' + data.benchmarkVerdict}>
          <strong>{verdicts[data.benchmarkVerdict]}</strong>
          {prediction && <p>校准分类器判断　{{ accept: '倾向录用', borderline: '边界样本', reject: '倾向拒绝' }[data.decision] || data.decision}　{Math.round(prediction.acceptance_probability * 100)}%</p>}
          <dl>
            <div><dt>{fallback ? '规则参考分' : '本稿模型分'}</dt><dd>{score.score ?? '—'}</dd></div>
            <div><dt>{peer} P25</dt><dd>{data.recentPaperLowerQuartile ?? '—'}</dd></div>
            <div><dt>{peer}中位数</dt><dd>{data.recentPaperMedian ?? '—'}</dd></div>
            <div><dt>{peer} P75</dt><dd>{data.recentPaperUpperQuartile ?? '—'}</dd></div>
            <div><dt>与中位数差值</dt><dd>{data.scoreDelta === null ? '—' : (data.scoreDelta > 0 ? '+' : '') + Number(data.scoreDelta.toFixed(2))}</dd></div>
            <div><dt>有效样本</dt><dd>{data.recentPaperCount} 篇</dd></div>
          </dl>
        </div>
        {item.scoringError && <p className="warning">{item.scoringError}</p>}
        {fallback ? <p>规则分仅供参考，未纳入模型质量比较。</p> : !item.scoringError && <p>{score.rationale}</p>}
        {score.strengths?.length > 0 && <p><strong>正向因素　</strong>{score.strengths.join(' · ')}</p>}
        {score.risks?.length > 0 && <p><strong>主要风险　</strong>{score.risks.join(' · ')}</p>}
        <small>{data.notice}</small>
      </article>;
    })}
  </>;
}
