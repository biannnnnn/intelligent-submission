import { workspace } from './workspace-state.js';

async function request(path, options = {}) {
  const headers = new Headers(options.headers);
  headers.set('Authorization', 'Bearer ' + workspace);
  let response;
  const timeoutMs = (path === '/api/analyze' || path === '/api/demo' || path.endsWith('/rebuttal')) ? 720_000 : path.endsWith('/review-flow') ? 5_910_000 : path.endsWith('/review-progress') ? 8000 : (!options.method || options.method === 'GET') ? 15_000 : 120_000;
  try { response = await fetch(path, { ...options, headers, signal: options.signal || AbortSignal.timeout(timeoutMs) }); }
  catch (error) { if (['TimeoutError', 'AbortError'].includes(error.name)) throw new Error(path === '/api/analyze' ? '上传与论文分析等待超过 12 分钟。请先查看历史投稿项目是否已保存；也可关闭大模型语义画像后重试文件解析。' : '请求等待超时，已结束等待。请检查模型或代理连接后重试。'); throw error; }
  if (options.download && response.ok) return response.blob();
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || '请求失败，请稍后重试。');
  return payload;
}

export const api = {
  knowledge: (q='') => request(`/api/knowledge?q=${encodeURIComponent(q)}`),
  knowledgeDocument: id => request(`/api/knowledge/${encodeURIComponent(id)}`),
  downloadKnowledge: id => request(`/api/knowledge/${encodeURIComponent(id)}/download`, { download: true }),
  uploadKnowledge: body => request('/api/knowledge', {method:'POST',body}),
  editKnowledge: (id, patch) => request(`/api/knowledge/${encodeURIComponent(id)}`, {method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)}),
  deleteKnowledge: id => request(`/api/knowledge/${encodeURIComponent(id)}`, {method:'DELETE'}),
  reviewProgress: (id) => request(`/api/projects/${id}/review-progress`),
  testRanker: id => request(`/api/rankers/local/${encodeURIComponent(id)}/test`, { method: 'POST' }),
  localRankers: () => request('/api/rankers/local'),
  installRanker: id => request(`/api/rankers/local/${encodeURIComponent(id)}/install`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) }),
  pauseRanker: id => request(`/api/rankers/local/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  resumeRanker: id => request(`/api/rankers/local/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  cancelRanker: id => request(`/api/rankers/local/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  deleteRanker: id => request(`/api/rankers/local/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  modelStatus: () => request('/api/model/status'),
  journals: () => request('/api/journals'),
  listProjects: () => request('/api/projects'),
  getProject: (id) => request(`/api/projects/${id}`),
  createDemo: () => request('/api/demo', { method: 'POST' }),
  analyze: (formData) => request('/api/analyze', { method: 'POST', body: formData }),
  patchProject: (id, patch) =>
    request(`/api/projects/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  generateRebuttal: (id, formData) => request(`/api/projects/${id}/rebuttal`, { method: 'POST', body: formData }),
  runReviewFlow: (id, options = {}) =>
    request(`/api/projects/${id}/review-flow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(options),
    }),
};
