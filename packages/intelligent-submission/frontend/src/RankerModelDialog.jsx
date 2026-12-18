import { useEffect, useRef, useState } from 'react';
import { RankerInstallPanel } from './RankerInstallPanel.jsx';
import { scoringModel } from '../../shared/scoring-model.mjs';

export function RankerModelDialog({ onClose, status, refresh }) {
  const service = status?.ranker;
  const [checking, setChecking] = useState(false);
  const remote = status?.remoteRankersOnly;
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} className="ranker-model-dialog" aria-labelledby="ranker-dialog-title" onCancel={onClose}>
    <header>
      <div>
        <h2 id="ranker-dialog-title">{remote ? '服务器评分模型' : '本地评分模型'}</h2>
        <p>{remote ? '评分在私网服务器执行，无需下载模型。仅提交论文标识、标题与摘要。' : '下载训练好的 Ranker，在运行投稿服务的机器上评分。'}</p>
      </div>
      <button type="button" className="button button-secondary" onClick={onClose} aria-label="关闭模型窗口">关闭</button>
    </header>
    <div className="ranker-model-list">
      <article aria-label={scoringModel.label}>
        <h3>Qwen3 · {scoringModel.label}</h3>
        {remote ? <p role="status">{!service?.available ? '暂不可用，请检查私网连接。页面会自动重试。'
          : service.status === 'busy' ? '正在评分，请稍后重试。'
          : service.backend?.device === 'cpu' ? '已连接 · CPU 推理，耗时较长' : '已连接 · 可以评分'}</p>
          : <RankerInstallPanel modelId={scoringModel.id}/>}
        {remote && service?.error && <p>{service.error}</p>}
      </article>
    </div>
    {remote ? <button className="button button-secondary" type="button" disabled={checking} onClick={async () => {
      setChecking(true);
      await refresh();
      setChecking(false);
    }}>{checking ? '检查中…' : '刷新连接状态'}</button> : <p className="ranker-dialog-note">下载过程中可以关闭窗口，后台会继续下载；重新打开可查看进度。</p>}
  </dialog>;
}
