# 知刊 · 智能投稿助手

知刊是从 OneCode 独立出来的中文智能投稿工具。上传论文后，可以通过 OpenAlex 查找候选期刊，阅读同刊近期相似论文，再用 DeepSeek 或 Ranker 将稿件与同刊论文放在一起评分，辅助确定投稿顺序。

支持 PDF、DOCX、TXT 和 Markdown，单个文件最大 15 MB。也可以直接粘贴标题和摘要。论文库、历史记录和首选期刊保存在本机。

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

需要检索真实期刊、论文或调用模型时，请先完成[服务配置](#服务配置)。

## 智能投稿流程

解析论文后，工作区会保留以下五个阶段。可以在第一步点击「运行完整流程」一次完成选刊、检索与评分，也可以按顺序分别执行。分步执行时，已完成的检索会保存到历史记录，评分时可直接使用这批参考论文。

1. **关键词与参数**　核对标题、摘要、关键词和目标语种。默认选 5 本期刊，每刊检索近 3 年的 3 篇论文，可调整数量、时间范围和评分模型。
2. **候选期刊**　点击「先检索候选期刊」，通过 OpenAlex 查找有相关论文证据的期刊，查看来源、语种依据、主题适配和可核实的指标，可标记首选。
3. **相似论文评分**　点击「检索近期相似论文」查看每刊的论文、年份、作者、摘要与原文链接。点击「开始逐刊评分」，把稿件与该刊参考论文的标题和摘要放入同一批次评分。支持切换模型后对同批论文重新评分。
4. **投稿判断**　对照每本期刊的有效样本数、四分位数、中位数和本稿差值。仅在同批论文内比较模型分，规则参考分不参与质量比较。可以按原参数重跑。分数不代表录用概率。
5. **Rebuttal 修改建议**　可直接进入此页，粘贴评审意见、按需上传修改稿，生成逐条修改方案并下载 Markdown。服务重启后如原文已不在内存中，请重新选择稿件。

## 服务配置

从仓库根目录复制[配置模板](packages/intelligent-submission/.env.example)。已有 `.env` 时直接编辑原文件，保留已有配置。

```sh
cd packages/intelligent-submission
cp -n .env.example .env
```

在 `packages/intelligent-submission/.env` 填写所需的密钥。使用 OpenAlex 和 DeepSeek 时只需修改以下两项。

```dotenv
OPENALEX_API_KEY=
DEEPSEEK_API_KEY=
```

保存后在运行服务的终端按 `Ctrl+C` 停止旧进程，再执行 `npm run dev`。网页右上角的「服务设置」显示配置是否加载，密钥有效性以实际调用为准。请勿提交包含密钥的 `.env` 文件。

- `OPENALEX_API_KEY` 用于检索期刊和近期相似论文。这两步可以在没有评分模型的情况下运行。
- 逐刊评分可选 DeepSeek 或 Ranker。前者使用 `DEEPSEEK_API_KEY`，也用于可选的语义画像、检索规划和评审意见回复。自建 Ranker 配置相应的 `RANKER_*_SERVICE_URL` 和服务要求的 `RANKER_SERVICE_API_KEY`。
- 无服务密钥时，仍可解析论文、管理论文库，在第一步展开「本地目录初筛」匹配内置的 71 本期刊。目录主要覆盖计算机、人工智能和信息领域，仅提供范围匹配，不检索相似论文或生成投稿判断。投稿前请核实最新作者指南。
- 本地 Ranker 安装入口在「服务设置」，支持 Linux 或 Windows x64 及 NVIDIA CUDA。可通过 `SUBMISSION_RANKER_HOME` 指定模型目录，或设置 `SUBMISSION_RANKER_INSTALL_DISABLED=1` 禁止安装。

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 启动时报 `EADDRINUSE` | 端口已有服务在运行。先停止原进程再启动，或在 `.env` 调整 `PORT` 并使用新地址访问。 |
| 「运行完整流程」不可用 | 检查 OpenAlex 和当前所选评分模型是否已配置。只有 OpenAlex 时，可先检索期刊和论文。 |
| Mac 上无法一键安装 Ranker | 当前安装器仅支持配有 NVIDIA CUDA 显卡的 Windows 或 Linux x64 主机。macOS 可使用 DeepSeek 或连接远程 Ranker。 |
| 没有生成同刊比较 | 检查稿件和参考论文是否有有效摘要，并确认评分模型可用。可以扩大检索年份范围后重试。 |

## 数据与隐私

服务仅监听本机回环地址。浏览器通过本地随机凭据访问专属工作区，不提供公共网站的用户认证。请保持相同的浏览器和访问地址，清除站点数据会丢失凭据。不要将开发服务代理到公网。

上传文件、解析文本和历史结果保存在 `packages/intelligent-submission/server/storage`，可以设置 `SUBMISSION_STORAGE_DIR` 为其他私有目录。删除论文库条目不会清除历史报告。示例稿不进入论文库。仅上传带文本层的 PDF，扫描件需先做文字识别。

选择联网模式会将检索词发送至 OpenAlex，将标题和摘要发送给评分服务。启用 DeepSeek 规划时还会发送研究主题和关键词。正文分析和评审回复会发送稿件内容给模型，使用外部服务前请确认有权共享。

## 开发与验证

项目使用 npm workspaces。应用代码位于 [packages/intelligent-submission](packages/intelligent-submission)，其中 `src/` 为 React 前端，`server/` 为 Express 服务和选刊逻辑，`shared/` 为前后端共享的关键词与语种处理代码。

从根目录构建网页，再进入应用目录运行测试。

```sh
npm run build
cd packages/intelligent-submission
npm test
npm run test:browser
```

浏览器测试默认使用本机 Chrome，可用 `CHROME_PATH` 指定可执行文件。测试使用临时数据目录及本地测试服务，无需真实的外部密钥。构建完成后可执行 `npm start` 运行构建版本。

## 许可证

本项目沿用 [MIT 许可证](LICENSE)。
