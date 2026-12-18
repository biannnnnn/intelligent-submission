// Only the private network gateway holds both the web app key and the upstream key.
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';

const host = process.env.RANKER_GATEWAY_HOST;
const key = process.env.RANKER_SERVICE_API_KEY;
const upstream = process.env.ONESCIENCE_RANKER_API_KEY;
if (!isIPv4(host) || !/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[78]\d|9\d|1[01]\d|12[0-7])\.)/.test(host)) {
  throw new Error('Set RANKER_GATEWAY_HOST to a private IPv4 address');
}
if (!key || key.length < 32 || !upstream || key === upstream) throw new Error('Configure two independent Ranker keys');
const expected = Buffer.from('Bearer ' + key);
const port = 8790;
const maxBytes = 4 * 1024 * 1024;
let busy = false;

const server = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  const error = (status, message) => res.writeHead(status).end(JSON.stringify({ error: { message } }));
  const token = Buffer.from(req.headers.authorization || '');
  if (token.length !== expected.length || !timingSafeEqual(token, expected)) return error(401, 'Ranker 访问凭据无效。');

  const match = /^\/06b(\/health|\/v1\/models|\/v1\/paper-scores)$/.exec(req.url);
  if (!match) return error(404, '未知的模型或接口。');
  const scoring = match[1] === '/v1/paper-scores';
  if (req.method !== (scoring ? 'POST' : 'GET')) return error(405, '不支持该请求方式。');
  if (scoring && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return error(415, '请提交 JSON。');
  if (Number(req.headers['content-length']) > maxBytes) return error(413, '请求体过大。');
  if (scoring && busy) return error(429, '模型正在处理另一批论文，请稍后再试。');
  if (scoring) busy = true;
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > maxBytes) return error(413, '请求体过大。');
      chunks.push(chunk);
    }
    const response = await fetch('http://127.0.0.1:' + port + match[1], {
      method: req.method,
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + upstream, 'Content-Type': 'application/json' },
      body: scoring ? Buffer.concat(chunks) : undefined,
      signal: AbortSignal.timeout(scoring ? 290000 : 2500),
    });
    const data = await response.json();
    res.writeHead(response.status).end(JSON.stringify(data));
  } catch {
    if (!res.destroyed) error(503, '该模型暂未就绪，请稍后重试。');
  } finally {
    if (scoring) busy = false;
  }
});
server.requestTimeout = 30000;
server.maxConnections = 64;
server.listen(Number(process.env.RANKER_GATEWAY_PORT || 18790), host);
