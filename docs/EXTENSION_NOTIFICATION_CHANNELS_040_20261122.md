# DevSpace 0.4.0：对话连接与通知通道

## 开发状态

实现于隔离分支 `feat/coach-channel-ui-20261122`。本版本未部署生产、未自动派发真实任务，也未宣称完成真实 Web GPT 双对话验收。

主要入口为 `coach-browser-extension/coach-app.html`，弹出窗口和侧栏使用同一界面：

- **首页**：本机状态、当前对话连接、项目切换、最近任务及一个主要操作。
- **连接向导**：选择已批准项目 → 独立通道及名称 → 检查精确对话、用途和有效期后授权。
- **任务中心**：最近 50 条绑定该通道的 Managed OpenCode 任务，分别展示执行、浏览器提交、Web GPT 回合 ACK、独立测试和正式审核。
- **连接管理**：暂停/恢复通知、撤销、同一精确对话的标签页恢复、原始创建请求核实。已撤销/过期记录仍可见。
- **设置与诊断**：本机安全配对、协议状态、技术身份、旧连接和原始任务观察入口。

旧版 `popup.html`、`panel.html`、`backlog.html` 保留为高级诊断/历史入口；新任务中心没有假装涵盖旧版 Codex/DSH 所有任务。

## 使用方式

1. 在目标 ChatGPT 对话中点击扩展，若未配对，进入“设置 → 连接本机服务”。
2. 点击“连接当前对话”，选择本机**已经批准**的项目。
3. 检查完整对话 URL 并授权。这里不会创建 Git 工作树，不会增加文件权限，不会派发任务。
4. 回到 Web GPT 描述任务。派发者必须明确冻结执行项目、任务、模型/agent 和通知通道。
5. 同一项目连接另一个对话时，在另一个对话中重复连接；已有通道保持原样。

代码并行写入是否需要工作树，和通知通道是两件事。通知独立不代表同一目录下的并行代码修改自动安全。

## MCP 派发契约

- `devspace_info.openCodeTasks` 提供 `channelsTool`、`deliveryTool`、`channelProtocol: 1`。
- `opencode_task_channels({workspaceId})` 只读列出该工作区的有效通道，不创建或选择授权。
- 比较用户要求的**精确完整 URL**；有歧义时停止，不能按最近使用选目标。
- 使用 `opencode_task_delivery({workspaceId,channelId})` 获取原始 delivery。
- 派发任务时原样冻结返回的 delivery：

```json
{
  "workspaceId": "<delivery workspace>",
  "channelId": "ch_<32 hex>",
  "consentRevision": 1,
  "nonce": "<32 hex>",
  "source": "paired_chrome_extension"
}
```

执行工作区和投递工作区可以不同；读取证据、ACK 和审核仍使用执行工作区。没有 `channelId` 的 discovery 只查询旧版工作区授权，**不会自动选择新通道**。

## 存储与权限边界

新增 `coach-delivery-receipts.sqlite.browser_notification_channels`；不修改旧 `browser_notification_grants` 主键或旧任务包。

- channelId 和 nonce 随机产生；同一个工作区/精确对话最多一条未过期、未撤销通道。
- 同一项目可以有多个对话；一个对话也可以连接多个批准项目。
- 仅允许 Sidecar 已授权 workspace scope；创建通道不扩展 filesystem allowlist。
- 授权仅用于通知，不能成为 owner identity、审核通过或真实 Web GPT ACK 的替代。
- 新授权有效期 30 天，过期/撤销后不能通过恢复或重试续期。
- 首次 HTTP POST 前持久化完整请求；相同 channelId 只能精确重放同一请求哈希。
- 首次请求超过两分钟且服务器未创建过会拒绝；已存在请求的精确重放返回原记录，不续期。
- 丢失创建响应后，快照仅采用匹配本地原始请求的服务器记录；该请求成功恢复后即被消费。
- 没有服务器记录时，“核实原始创建请求”只提交原始身份、nonce、时间和目标，不创建替代身份。确定的 4xx 拒绝清除待核实请求，网络失败保留。
- 扩展重启保留已授权路由和发送账本；取消本机配对同时清除本地路由和待创建授权，不能在以后刷新时复活。
- 标签页恢复只接受同一精确 URL，并以原 tabId 作并发检查；不修改 URL、nonce、revision 或 expiry。
- 发送前重新校验 scope、channelId、nonce、授权版本、到期/撤销、URL 和 tab；持久化 `in_flight` 后才触碰 DOM。
- 发送结果不确定时不自动重发，也不自动改投新通道。同项目的独立通道不因另一通道的不确定记录而停摆；缺少路由身份的历史不确定记录仍保守阻塞关联范围。
- HTTP 通道修改必须携带配对 bearer 和精确扩展 Origin；通道管理 runtime 消息仅接受扩展自身页面。
- 通道任务 API 只返回受 scope 限制的元数据，不返回模型正文或 bearer。

## 本地验证与证据

可重复命令：

```sh
npm run typecheck
npm run build
npm run test:coach:channels
npm run test:coach:channels:browser
npm run test:coach:channels:extension
npm run test:coach:0310
npm run test:coach:0310:catalog
npm run test:coach:codex-notification
npm run test:coach:backlog
npm run test:coach:multiroute
npm run test:coach:mac
npm run test:opencode:managed
npm run test:opencode:contract
git diff --check
```

测试边界：

- 以上命令已在本开发工作树运行通过（不是生产验收或全仓单测通过声明）。
- 通道存储测试：独立通道、跨字段授权混配拒绝、重放冲突、越权、精确 URL、到期/撤销、标签页恢复不续期。
- HTTP 集成：真实 Sidecar、SQLite 和扩展 worker VM；验证同一项目双对话、一个对话多项目、原始创建请求恢复、重启去重、A 不确定时 B 继续、独立任务状态。标签页/DOM 和模型完成为夹具。
- Chromium：新建隔离用户目录，真实 DOM/CSS 和点击流程，Chrome runtime 为夹具。验证最终确认前零创建、精确 URL、暂停、离线和非对话页面、380/720 像素布局，输出 10 张截图和 `browser-result.json`。
- 实际扩展 E2E：`test:coach:channels:extension` 在隔离 Chrome 中通过 `Extensions.loadUnpacked` 加载未修改的 MV3 扩展，不替换 Chrome runtime。真实扩展页面向导、worker、storage、content script 和 Sidecar HTTP/SQLite 完成同项目双通道投递，保留两条原始 DOM 回执；检查不串投、用户草稿保护、暂停/撤销及实际停止/重新启动 worker 后不重发。ChatGPT-origin 页面由 CDP 截获为明确标记的隔离输入框，原生完成事件仍为夹具；没有真实账号、模型回合、ACK 或审核。实际 Chrome 需支持 `Extensions.loadUnpacked` 和 `--enable-unsafe-extension-debugging`；不修改用户常用浏览器的调试开关。
- 实际扩展测试保留 `installed-extension-result.json`、扩展源码哈希、`raw-dom-receipts.json`、`fixture-submissions.json`、6 张截图及 SQLite 原始证据。只使用测试私有的内存配对凭据，退出时关闭临时服务并删除全新浏览器 profile；生产配置和凭据不参与。
- 浏览器证据默认保存临时目录；设置 `COACH_UI_EVIDENCE=/absolute/evidence/path` 可指定持久位置。脚本不加载用户 Chrome 配置，不访问真实 ChatGPT，不接触生产凭证。
- 构建中的已有大 chunk 警告不影响本次构建成功；未宣称全仓单元测试通过。历史 `src/tria-task-integration.test.ts:536` 基线故障不在本次修复范围。

## 发布与人工验收（仍待执行）

1. 复核分支差异及本地证据；打包时排除 `node_modules` 临时依赖链接、测试 profile 和任何凭证。
2. 备份生产运行时和持久数据库；按现有发布规范发布匹配的后端与扩展，核验工具 schema fingerprint 和通道协议。不要重放历史不确定操作。
3. 用户显式重新加载扩展，确认旧连接/任务/证据/审核记录完整，旧通道未被迁移覆盖。
4. 在**两个真实 Web GPT 对话**中连接同一执行项目，显式选择通道，各发一个隔离只读/无害任务；核验无串投、无双播、真实 DOM receipt、真实回合 ACK、独立测试及正式 review。
5. 再验一个对话多项目、同 Session REWORK、暂停/撤销、过期、关页/重开及发送结果未知；任何不确定提交都不得自动重发。
6. 不把真实浏览器提交等同于 AI 已被可靠唤醒。后台运行、TUI 可见性和无人值守能力没有在本开发测试中获得证明。

真实双对话/同 Session REWORK 的门槛与人工步骤见 `WEBGPT_CHANNELS_LIVE_ACCEPTANCE_040.md`。

回退扩展入口不会删除新增通道表或历史记录；旧运行时不能投递新通道包。发生兼容问题时暂停通道、保留待处理任务，不能将新包改写为旧版工作区授权来“修复”。
