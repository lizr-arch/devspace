# DevSpace Coach 0.3.22 本地发布记录

日期：2026-11-13。用户明确批准扩展与必要 Sidecar 接口联动部署。

## 发布状态

**文件已部署、后端已重启并验证；生产 Chrome 扩展重新加载待用户操作。**
这不是 Chrome Web Store 发布；没有 Git 提交、合并或推送。

- 扩展目录：`/Users/liz/agy/devspace/coach-browser-extension/`，manifest **0.3.22**。
- 生产扩展 ID：`bapcebjlgncogfpgbhllioaichcldkbl`，只读核实来自 Default profile 的 Secure Preferences。
  路径不变；没有修改 Chrome profile 或扩展存储。
- 后端仅部署 `src/managed-coach-sidecar.ts` 与对应编译产物 `dist/managed-coach-sidecar.js`。
  没有整体覆盖 dist、安装依赖、改 OAuth/Native Host/隧道、应用候选分支其他功能。
- 编译使用候选工作区 `tsc -p tsconfig.build.json --outDir <隔离构建目录>`；所需本地 JS import
  与生产 dist 逐项字节比较一致，未引入依赖升级。
- 重启前检查 jobs=0、Codex RUNNING=0、HTTP/MCP inFlight=0、服务无子进程；
  旧 operations 表中未完成记录全部早于旧服务启动，不修改这些历史记录。
- 用 launchd `SIGTERM` 正常停止并由 KeepAlive 拉起，未 kill 其他作业。
- 新 bootId：`87206c89-beb6-43fb-8188-352671d23515`；工具数仍为 109，schemaFingerprint 未变。

## 证据与备份

证据根：`/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0322_20261113/`

| 文件 | 内容 |
| --- | --- |
| `deployment.json` | 发布状态、逐文件 before/after SHA-256、zip SHA-256、重启前后摘要 |
| `backup/` | 原扩展、Sidecar 源码与 JS；另有只读 SQLite 一致性备份，目录 0700、数据库 0600 |
| `release/` | 实际部署文件的快照，不含凭据 |
| `devspace-coach-0.3.22.zip` | unpacked 扩展发布包，不包含 profile、令牌、数据库 |
| `production-readonly-smoke.json` | 真实生产 HTTP 鉴权与回执数量验证 |
| `chrome-render-test.json` | 隔离 Chrome 157 排版测试，明确 chrome.* 为 mock |
| `popup-default-render.png` / `popup-scope-error-render.png` / `panel-render.png` | 从已部署 UI 文件生成的隔离浏览器截图，不是生产扩展加载证明 |
| `regression.log` / `regression-summary.json` | 发布后复跑的自动化测试日志与退出码 |

部署脚本：`scripts/deploy-extension-ui-0322.py`，证据目录已存在时拒绝再次执行。
验证脚本：`scripts/test-extension-ui-render-0322.mjs`、`scripts/test-extension-0322-production-readonly.py`。

## 验证结果

1. 扩展、投递、多路由、绑定、popup、observer：**182 pass / 0 fail**。
   包含既有测试间的重复引用，不等于 182 个独立真实端到端场景。
2. Codex 通知集成：PASS。真实测试 Sidecar/SQLite/HTTP，Chrome/DOM 边界模拟；不向生产 Chat 发送。
3. Managed Sidecar + native events + TaskRunner + MCP gates：PASS。
4. TypeScript 编译：PASS；`git diff --check`：PASS。
5. 真实生产 8765：
   - GET scope，bearer、无 Origin：**200**；范围内工作区 **1** 个。
   - GET scope，无认证：**401**；错误 Origin：**403**。
   - POST grant，无 Origin、无有效授权正文：**403**，在 Origin gate 拒绝，未创建 grant。
   - 授权记录 **0 → 0**，CLI DOM 回执 **23 → 23**，App DOM 回执 **4 → 4**。
6. 7676 本地与公网 `/healthz`：PASS，新 bootId 一致。
7. 隔离 Chrome 157 渲染：PASS，页面 JS error=0，无横向溢出，首屏单主按钮，DSH 默认折叠，
   scope 失败禁用授权而事件状态仍在线，面板暂停只停止刷新。**chrome.* 被 mock，不是生产 Chrome E2E。**

测试过程中的环境处理：私有 SQLite 快照沿用 WAL journal mode，以 immutable 方式只读打开静态备份；
生产数据库仍使用普通只读模式以包含实时 WAL。公网 edge 拒绝 urllib 默认客户端时，按工作区说明改用
`curl --noproxy '*'`，没有放宽服务器验证或 TLS 校验。

## 待用户完成的浏览器步骤

打开 `chrome://extensions` → DevSpace Coach Watch → **重新加载**。
然后在一个具体 ChatGPT 对话标签页打开扩展，确认显示 **v0.3.22**，工作区范围可读。
**不要为了验证 UI 点击配对、绑定、本地授权、尝试投递或重试按钮。**
生产 Chrome 重载、真实 extension worker 的 scope GET、Chat 绑定、grant、发送与 GPT 回复均尚未验收。
若重载触发原先已授权的后台工作，这是既有后台行为，不应当误记为本次手动触发测试。

## 已知限制与回滚

- DSH 精确绑定请求前缀不一致仍未修复，UI 已标示；本发布不宣称 DSH 新建绑定可用。
- 正式通信测试仍需用户明确指定 Chat/workspace 并批准授权/测试发送。
- 如需回滚，先重新检查活跃作业与当前文件是否仍等于 `deployment.json` 的 after hash。
  有并发修改即停止，不能覆盖他人改动。
- 只恢复上述已部署代码文件到 `backup/` 版本，再正常重启服务并重新加载扩展，核对健康检查。
  **不要直接恢复旧 SQLite 快照**：新增表可保留，后续真实业务记录不能被历史备份覆盖。
- 备份不是清理许可；本次不删除 worktree、分支、历史证据或未完成 operations。
