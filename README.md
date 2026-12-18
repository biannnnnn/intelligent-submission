# 知刊 · 智能投稿助手

知刊是从 OneCode 独立出来的中文智能投稿工具。上传论文后，可以通过 OpenAlex 查找候选期刊和会议，阅读近期相似论文，再用训练好的 Qwen3 0.6B Ranker 按每个投稿目标分别评分，辅助确定投稿顺序。

支持 PDF、DOCX、TXT 和 Markdown，单个文件最大 15 MB。也可以直接粘贴标题和摘要。论文库、历史记录和首选投稿目标保存在本机。

![知刊首页，提供论文上传、摘要粘贴和五个投稿阶段的入口](docs/home.png)

## 快速开始

安装 Node.js 22 或更高版本和 npm，然后执行以下命令。已有本地代码时，从仓库根目录的 `npm ci` 开始。

```sh
git clone https://github.com/biannnnnn/intelligent-submission.git
cd intelligent-submission
npm ci
npm run dev
```

打开 [http://127.0.0.1:8010](http://127.0.0.1:8010)。首次体验无需密钥，点击「试用示例论文」，在「关键词与参数」页展开「本地目录初筛」，点击「运行本地初筛」即可查看匹配结果。

需要检索真实期刊、会议、论文或调用模型时，请先完成[服务配置](#服务配置)。

## 前后端独立运行

在仓库根目录执行 `npm run dev` 会同时启动前后端两个进程。需要单独重启或调试其中一个服务时，先停止一键启动的进程，再在两个终端分别运行下列命令。

| 服务 | 开发命令 | 构建后运行 | 默认地址 |
| --- | --- | --- | --- |
| 后端 API | `npm run dev:backend` | `npm run start:backend` | `http://127.0.0.1:8011/api` |
| 前端网页 | `npm run dev:frontend` | `npm run start:frontend` | [http://127.0.0.1:8010](http://127.0.0.1:8010) |

前端使用相对路径 `/api` 访问后端。开发版和构建版都通过前端服务转发请求，支持文件上传、下载和长时间评分。浏览器继续使用原来的网页地址与工作区标识。后端端口只提供 API，直接访问其首页会收到 404。

一键启动会读取 `packages/intelligent-submission/.env` 中的 `PORT`（网页端口）和 `API_PORT`（后端端口，旧配置缺省为 8011）。分开启动时，后端继续读取同一份配置，前端使用默认端口或启动环境变量。自定义端口时可在两个终端分别执行以下命令。

```sh
API_PORT=8021 npm run dev:backend
PORT=8010 API_PORT=8021 npm run dev:frontend
```

升级时请保留原 `.env`、`server/storage/`、浏览器站点数据和访问地址。只需在仓库根目录执行 `npm ci` 安装工作区依赖，无需迁移论文库或历史数据。若曾使用 `localhost` 访问，请继续使用该主机名。

## 智能投稿流程

解析论文后，工作区会保留以下五个阶段。可以在第一步点击「运行完整流程」一次完成候选筛选、检索与评分，也可以按顺序分别执行。分步执行时，已完成的检索会保存到历史记录，评分时可直接使用这批参考论文。

1. **关键词与参数**　核对标题、摘要、关键词和目标语种。投稿类型可选「期刊投稿」（默认）、「会议投稿」或「期刊和会议均可」。默认选 5 个候选，每个候选检索近 3 年的 3 篇论文，可调整数量和时间范围。
2. **候选期刊与会议**　通过 OpenAlex 查找有相关论文证据的投稿目标，查看来源、语种依据、主题适配和可核实的指标，可标记首选。
3. **相似论文评分**　点击「检索近期相似论文」查看各组的论文、年份、作者、摘要与原文链接。每个期刊或会议单独评分，批次只包含本稿与该来源参考论文的标题和摘要。新评分和历史项目重跑均固定使用 0.6B Ranker。以前保存的报告保留原模型标识，重新评分后更新。
4. **投稿判断**　对照每个期刊或会议的有效样本数、四分位数、中位数和本稿差值。仅在同批论文内比较模型分，规则参考分不参与质量比较。可以按原参数重跑。分数不代表录用概率。
5. **Rebuttal 修改建议**　可直接进入此页，粘贴评审意见、按需上传修改稿，生成逐条修改方案并下载 Markdown。服务重启后如原文已不在内存中，请重新选择稿件。

混合模式分别检索期刊和会议，按各自的排序交替选取，共用候选总数。一类不足时由另一类补足。参考论文按 OpenAlex 来源 ID 检索，不跨来源混合评分。历史项目未记录投稿类型时按期刊投稿处理。

**参考论文摘要补全**　每组优先选取 OpenAlex 已有摘要的论文。缺少摘要时，后端会按 DOI 分批查询 Semantic Scholar、Europe PMC 和 Crossref。有 PMID 时还可从 PubMed 补查。系统核对标识符和题名后保存摘要，在「查看摘要」旁标注补全来源。每种来源只会收到待查参考论文的标识符。后端支持通过 HTTPS_PROXY 和 NO_PROXY 为这些补查请求配置网络代理。

补查总时限为 30 秒。新检索可从同一来源、同一时间范围的候补记录中补足篇数。仍缺摘要的论文不参与评分。旧版项目第一次点击「重新逐刊评分」会按原论文清单补查，不更换参考论文。此后重新评分复用已存结果。遇到限流或超时，可稍后在「投稿判断」点「按原参数重跑」重新检索和补查。

会议检索覆盖 OpenAlex 标为 `conference` 的来源，包含 `conference-paper` 和 `article` 记录。会议的语种筛选依据已收录论文的元数据。检索国际会议时建议选择英文或不限。请在官网确认本届征稿范围、语言和截止日期。

## 服务配置

从仓库根目录复制[配置模板](packages/intelligent-submission/.env.example)。已有 `.env` 时直接编辑原文件，保留已有配置。

```sh
cd packages/intelligent-submission
cp -n .env.example .env
```

在 `packages/intelligent-submission/.env` 填写所需的密钥。OpenAlex 负责检索，DeepSeek 可选。完整评分还需要配置下方的 0.6B Ranker。

```dotenv
OPENALEX_API_KEY=
DEEPSEEK_API_KEY=
```

保存后重启后端即可生效。一键启动时，按 `Ctrl+C` 停止两个进程后再执行 `npm run dev`。网页右上角的「服务设置」显示配置是否加载，密钥有效性以实际调用为准。请勿提交包含密钥的 `.env` 文件。

- `OPENALEX_API_KEY` 用于检索期刊、会议和近期相似论文。这两步可以在没有评分模型的情况下运行。
- 分组评分仅使用训练好的 Qwen3 0.6B Ranker。服务不可用或论文缺少有效摘要时，系统不使用备用模型或规则分代替。
- `DEEPSEEK_API_KEY` 用于可选的论文解析、语义画像、检索规划和评审意见回复，不参与相似论文打分。
- 无服务密钥时，仍可解析论文、管理论文库，在「期刊投稿」下展开「本地目录初筛」匹配内置的 71 本期刊。目录主要覆盖计算机、人工智能和信息领域，仅提供范围匹配，不检索相似论文或生成投稿判断。投稿前请核实最新作者指南。
- 本地 Ranker 安装入口在「服务设置」，支持 Linux 或 Windows x64 及 NVIDIA CUDA。可通过 `SUBMISSION_RANKER_HOME` 指定模型目录，或设置 `SUBMISSION_RANKER_INSTALL_DISABLED=1` 禁止安装。

### 直接使用服务器 Ranker

网页的 Node.js 后端可以通过私网连接共享的评分模型。每个后端配置一次即可，浏览器用户无需安装 Python、下载权重或持有模型密钥。以下是 0.6B 模型的配置示例，将主机名替换为实际私网地址，密钥填写在后端的 `.env` 中。

```dotenv
RANKER_REMOTE_ONLY=1
RANKER_06B_SERVICE_URL=http://ranker.internal:18790/06b
RANKER_SERVICE_API_KEY=
```

此示例适用于 Tailscale 等加密私网。重启后，打开「服务设置 → 查看 0.6B 连接状态」确认模型可用。旧版配置中的其他模型地址会被忽略。开启远程模式会停用本地模型管理和自动启动。网络中断时，可在恢复连接后用已保存的相似论文重新评分。

在 `packages/intelligent-submission` 目录执行 `node scripts/ranker/check.mjs`，可用两条虚构论文记录检查已配置的服务。脚本会调用真实推理接口，检查模型后端、原始分和验证集校准分，并打印响应时间。不会读取论文库。

服务端的 [Ranker 网关](packages/intelligent-submission/scripts/ranker/gateway.mjs) 使用 Node.js 22，要求设置 `RANKER_GATEWAY_HOST` 为私网地址，`RANKER_GATEWAY_PORT` 默认 18790。为网页生成独立的 `RANKER_SERVICE_API_KEY`，另用 `ONESCIENCE_RANKER_API_KEY` 连接同机推理服务。两者必须不同。仅开放鉴权后的健康检查、模型信息和批量评分接口。网关脚本只转发 `/06b` 下的请求到服务器回环地址的 8790 端口。

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 启动时报 `EADDRINUSE` | 端口已有服务在运行。请先停止原进程。若后端端口冲突，调整 `API_PORT`，保留原网页端口。 |
| 提示无法连接投稿后端 | 确认后端已启动，两个服务的 `API_PORT` 一致，刷新网页。 |
| 「运行完整流程」不可用 | 检查 OpenAlex 和0.6B Ranker是否已配置。只有 OpenAlex 时，可先检索期刊、会议和论文。 |
| Mac 上无法一键安装 Ranker | 当前安装器仅支持配有 NVIDIA CUDA 显卡的 Windows 或 Linux x64 主机。macOS 可连接远程 0.6B Ranker。 |
| 没有生成同刊比较 | 检查稿件和参考论文是否有有效摘要，并确认评分模型可用。可以扩大检索年份范围后重试。 |

## 数据与隐私

服务仅监听本机回环地址。浏览器通过本地随机凭据访问专属工作区，不提供公共网站的用户认证。请保持相同的浏览器和访问地址，清除站点数据会丢失凭据。不要将开发服务代理到公网。

上传文件、解析文本和历史结果保存在 `packages/intelligent-submission/server/storage`，可以设置 `SUBMISSION_STORAGE_DIR` 为其他私有目录。删除论文库条目不会清除历史报告。示例稿不进入论文库。仅上传带文本层的 PDF，扫描件需先做文字识别。

选择联网模式会将检索词发送至 OpenAlex，补查摘要时将参考论文的 DOI 或 PMID 发给上文列出的文献服务。评分服务接收稿件和参考论文的标题与摘要。启用 DeepSeek 规划时还会发送研究主题和关键词。正文分析和评审回复会发送稿件内容给模型，使用外部服务前请确认有权共享。

## 开发与验证

项目使用 npm workspaces，仓库根目录的 `package-lock.json` 统一锁定依赖。应用位于 [packages/intelligent-submission](packages/intelligent-submission)。

- [frontend/](packages/intelligent-submission/frontend) 是 React 和 Vite 前端工作区，`web.mjs` 提供页面与 API 代理。执行 `npm run build` 只构建网页，输出到 `frontend/dist/`。
- [server/](packages/intelligent-submission/server) 是 Express 后端工作区，`gateway.mjs` 启动 API，`index.mjs` 提供投稿、论文库和模型接口。后端不依赖前端构建产物。
- [shared/](packages/intelligent-submission/shared) 保存检索参数、关键词、语种与本机 HTTP 相关的共享代码。
- [scripts/ranker/](packages/intelligent-submission/scripts/ranker) 保留模型推理、安装与检查脚本。

分开启动时，可以独立构建和更新前端，后端继续运行。请等检索和评分请求结束再重启前端代理或后端，断开连接会取消当前任务。

从根目录构建网页，再进入应用目录运行测试。

```sh
npm run build
cd packages/intelligent-submission
npm test
npm run test:browser
npm run test:browser -- --dev
```

浏览器测试默认使用本机 Chrome，可用 `CHROME_PATH` 指定可执行文件。测试使用临时数据目录及本地测试服务，无需真实的外部密钥。构建完成后可执行 `npm start` 运行构建版本。

## 许可证

本项目沿用 [MIT 许可证](LICENSE)。
