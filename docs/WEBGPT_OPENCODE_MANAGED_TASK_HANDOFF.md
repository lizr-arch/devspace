# Web GPT 执行手册：OpenCode 任务 Session

**部署状态以本次 release-completion.json 为准；缺少凭证时仍是未部署候选。**
凭证路径：
`/Users/liz/agy/evidence/DEVSPACE_OPENCODE_MANAGED_RELEASE_20261116/release-completion.json`。
真实开发派发和浏览器新回合验收
留给 Web GPT；本地测试不会代替它 ACK 或审核。

最新离线状态（2026-11-16）：12 组定向检查全部通过，包括完整
`test:coach:mac`、Worker、共享合同、managed/native 生命周期、HTTP 通知、
backlog、类型检查与构建。此前旧 recovery/five-cycle 测试缺少冻结 TASK/report
的问题已通过补齐夹具修复，保留原有安全断言，未改生产行为来迁就测试。
证据：
`/Users/liz/agy/evidence/DEVSPACE_OPENCODE_CLI_DELIVERY_20261115/managed-recovery-20261116T023906Z/completion.json`。
这不是全仓测试全部通过、独立发布审查或生产上线证明。

## 发布前必须满足

- 完成候选安全/发布审查，构建后在实际 API **及后台 worker** 环境启用
  `DEVSPACE_OPENCODE_TASK_SESSIONS=true`。保留原有 Session pin、OAuth、工作区、
  Sidecar 配对、未决 operations 和历史 claims，不批量重放通知。
- 浏览器扩展使用同一候选的 `auto-worker.js`；不能只更新服务器。
- 记录发布前后 Boot、schema fingerprint、代码版本及受保护数据核对结果。
- 不能把离线 PASS 当作发布完成；必须核对本次 release-completion 证明。
- 配对生命周期现已区分：正常 `close`/进程重启保留本地配对；显式 `stop`
  删除直接 Sidecar 的本地配对秘密，重新启用后旧 bearer 必须返回 401。
  Worker 的配对秘密仍由 Worker 自己管理，`coach_stop` 删除其本地 key；
  传入 `pairingToken` 是调用方管理的恢复凭据，不是公共轮换接口。
  `coach-sidecar-api-recovery.test.ts` 现同时验证上述正常重启与显式停止的
  不同结果，以及本地秘密文件的 0600 权限，而不只是放宽旧测试预期。
- 2026-11-16 配对生命周期修订的 11 组定向检查全部通过，覆盖 API/Worker
  正常重启、显式停止后旧 bearer 拒绝、HTTP 通知授权、managed/native 任务、
  backlog、共享合同、类型检查与构建。证据：
  `/Users/liz/agy/evidence/DEVSPACE_OPENCODE_CLI_DELIVERY_20261115/pairing-lifecycle-20261116T022447Z/completion.json`。
  这不表示已部署或全仓测试全部通过。
- 历史离线证据（凭据生命周期及旧夹具修订前，不是当前阻塞列表）：
  `/Users/liz/agy/evidence/DEVSPACE_OPENCODE_CLI_DELIVERY_20261115/managed-checks-20261115T142004Z/completion.json`。
  15 组检查中 13 组通过；另外两组旧 Codex recovery/five-cycle 测试因缺少
  frozen TASK fixture 失败，在干净 HEAD 同样失败。新 managed/native 生命周期、
  HTTP 通知、backlog、共享合同、类型检查与构建均通过；不得写成“全量测试通过”。

## 本地保存什么

- 直接 Sidecar 配对秘密位于其本地 state 目录的 `coach-pairing-token`，
  仅当前用户可读写。Worker 模式使用其自己管理的本地 key，不混为同一文件。
  浏览器已配对扩展仍需本地保存访问凭据；**Web GPT 对话和任务文本不保存秘密**。
- `browser_notification_grants` 保存显式通知工作区 → exact ChatGPT URL/tab、
  nonce、授权版本、有效期/撤销状态；只能用于通知，不证明 owner 身份。
- `coach_opencode_sessions` 保存 execution workspace、冻结 task、原生 Session、
  agent/model、directory 和完整 delivery 引用。通过明确 workspace/nonce
  与通知 grant 关联，不靠标题或最近会话猜测。
- 本地保存对应关系不等于已经启用目标聊天；仍须实际扩展授权和真实接收回合。

## Web GPT 冷启动与派发顺序

1. 调 `devspace_info`，记录实际 Boot、schema fingerprint。要求
   `openCodeTasks.enabled=true`，且 `tools/list` 真正包含
   `opencode_task_delivery`、`opencode_task_session_create`、
   `opencode_task_send`、`opencode_task_session_observe`、
   `opencode_task_session_status`。没有则停止，
   不向旧 pinned sender 试发，也不猜 Session ID。
2. 为**实际项目目录/工作树**打开一次 workspace；已经打开则复用 workspaceId。
   不对 `/Users/liz/agy` 总目录冻结全根任务，不擅自移动历史 Session。
3. 明确区分 execution workspace 与 notification workspace。在已配对扩展中，
   用户对通知工作区执行正常的精确聊天绑定；不能把历史另一聊天的 claim 当成本次授权。
   此手册不创建/续期 consent，不模拟点击。
4. 对精确 notification workspace 调 `opencode_task_delivery`，逐字核对 `chatUrl`、
   tab、有效期。当前用户选定的 URL 是：

   `https://chatgpt.com/g/g-p-6af824e63aac8191aef47360d1c5d21f-triaregna/c/6af6d26c-6734-83ea-aecf-33ba8dccf2c2`

   不匹配、缺失、到期、撤销或待恢复时停止，不挑最近聊天、不覆盖旧 claim。
5. 编写完整 TASK.md（WHY/GOAL/CONTEXT/SCOPE/IMPLEMENTATION/ACCEPTANCE/TEST/
   CONSTRAINTS/DONE），经共享 `codex_task_freeze` 冻结；保存完整 task reference。
   这是开发审核依据，不是普通消息交流的门槛。
6. 明确模型与 agent；本次用户选择为 `build`、
   `{providerID:"openai",id:"gpt-6-luna",variant:"medium"}`。不要静默换模型。
7. `opencode_task_session_create` 输入 execution workspaceId、独立 create operationId、
   task、步骤 4 返回的完整 delivery、标题及模型/agent。保存返回的 exact Session ID。
   `READY` 只是建好并绑定，未派发、未启动 TUI。一个冻结任务不能再建第二个根 Session。
8. `opencode_task_send` 输入同一 execution workspaceId、Session ID、完整 task/delivery、
   **新的 send operationId**、stageId 和开发指令。先记录 operationId，再发出调用。
   `ACCEPTED` 不等于 RUNNING、完成或通过审核。
9. 用 `query_operation`、`opencode_task_session_observe` 核对进度。
   网络中断先查 operationId；没有持久接收凭据时保持 UNCERTAIN，不换 ID 重发。
   创建回复丢失也一样，不按标题/时间/最近列表领养 Session。
   可用 `opencode_task_session_status`（传 **create operationId**）只读查询
   本地对应关系、接收凭据、通知授权有效性和恢复方向；此工具不查询原生 API，
   也不发消息或续期授权。只有 `REPLAY_EXACT_CREATE_TO_RECONCILE` 才表示存在
   持久接收 ID，可用完全相同的创建请求补齐登记；无接收 ID 时不能换 ID 重建。

## 完成、审核与返工

- 完成事件经共享 Sidecar/扩展只投递到已授权 exact tab。
  `dom_submitted` 只证明 DOM 提交，不证明 Web GPT 已被唤醒或审核。
- **实际收到通知的 Web GPT 新回合**调用 `codex_agent_evidence` 阅读精确事件；
  再依正常门槛调用 `coach_webgpt_acknowledge_turn`、
  `codex_agent_verify_test`、`codex_agent_submit_review`。`codex_agent_*`
  是共享证据/审核工具的历史名称，不是要求启动 Codex。
- `REWORK` 使用 packet 的 `sendTool`；managed 任务必须是 `opencode_task_send`。
  新 send operationId，加 `parentOperationId`，保留同一 Session、task、stage、
  delivery、agent/model 和目录；工作树须匹配父事件指纹。
  不调用 `codex_agent_start_rework`，不重建 Session，不自动生成兄弟返工。
- grant 失效需要正常显式授权处理；不要修改旧 packet/nonce 或绕过 freshness 校验。
- 最终交付需要真实完成事件、真实 Web GPT 新回合 ACK、独立测试/审核；
  需要返工时另取同 Session 返工回执。离线 fixture 不算这些证据。

实现与测试边界见 `OPENCODE_CLI_REVIEW_DELIVERY.md`。
