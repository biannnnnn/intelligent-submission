import { fork } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const config = new URL('../.env', import.meta.url);
const settings = existsSync(config) ? parseEnv(readFileSync(config, 'utf8')) : {};
// Only forward the two port settings from .env to the web process.
const PORT = process.env.PORT || settings.PORT || '8010';
const API_PORT = process.env.API_PORT || settings.API_PORT || '8011';
if (Number(PORT) === Number(API_PORT)) throw new Error('PORT 和 API_PORT 必须使用不同的端口。');

const services = [
  fork(new URL('../server/gateway.mjs', import.meta.url), [], { env: { ...process.env, API_PORT } }),
  fork(new URL('../frontend/web.mjs', import.meta.url), process.argv.slice(2), { env: { ...process.env, PORT, API_PORT } }),
];

function stop(code) {
  if (process.exitCode !== undefined) return;
  process.exitCode = code;
  for (const child of services) {
    if (child.exitCode === null && !child.signalCode) child.kill();
  }
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
for (const child of services) child.on('exit', code => stop(code ?? 1));
