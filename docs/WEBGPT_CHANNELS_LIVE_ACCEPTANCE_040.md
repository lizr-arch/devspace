# 0.4.0 真实 Web GPT 双对话与同 Session REWORK 验收

**状态：待真实客户端接入，不是 PASS。** 实际安装扩展的隔离 E2E 已有测试命令和证据，但它没有真实 Web GPT 回合，不能作为本文验收证明。

## 当前阻塞与必须人工完成的步骤

本候选尚未发布到 Web GPT 可连接的测试 MCP 入口，生产仍不得被默默替换。下一阶段需要用户确认允许启用**范围受限的隔离候选测试入口**，并在真实 Web GPT 中完成该入口的连接授权、打开两个目标对话及显式通道授权。

- 不复制生产 OAuth/owner/provider 凭据到测试环境，不降低 route-principal 校验。
- 不自动使用历史对话 URL、Session ID、Boot、workspaceId 或未决 operationId。
- 由用户在浏览器完成登录/授权；不索要或输出 token，不接管用户浏览器配置。
- 新测试入口的服务端状态、目录 allowlist、身份验证与外部访问方案须先确认；只有 loopback Sidecar 并不能让 Web GPT 调用候选 MCP。
- 候选测试扩展必须和候选后端配套。不能在旧生产服务上强塞 `channelId`，也不能单凭扩展显示 0.4.0 就判定连接的是候选服务。

以上接入准备后再创建最终完整 TASK.md 并冻结。本文是验收协议，**不是已冻结任务或派发指令**。

## 记录本次身份，不猜测历史值

| 身份/证据 | 本次必须取得的原始来源 |
| --- | --- |
| 候选代码版本/源码哈希 | 本次发布或启动记录 |
| Boot、schema fingerprint、工具集合 | 两个真实 Web GPT 对话各调用 `devspace_info` |
| 通道能力 | `openCodeTasks.channelProtocol=1`，实际存在 `opencode_task_channels` |
| 两个目标完整 URL | 用户实际打开的对话与扩展精确目标 |
| 同一执行 workspaceId、canonical directory | 本次 `open_workspace` 一次后复用 |
| channel A/B、revision、expiry、tab | 扩展显式授权与 `opencode_task_delivery` |
| task reference、create/send operationId | 冻结任务与预先记录的唯一操作 ID |
| native Session、user/assistant message ID | native 持久接收回执与 `query_operation` |
| eventId、evidence SHA | 原始 completion packet，不能从通知文字臆造 |
| DOM receipt、ACK、test proof、review | 各自真实持久记录，不能互相替代 |

## 流程一：双对话、同一项目，不串投

1. 仅使用新批准的无害测试目录；两个任务不并发修改同一文件。先依照 `WEBGPT_OPENCODE_MANAGED_TASK_HANDOFF.md` 核验冷启动合同。
2. 两个真实对话各在扩展向导授权**同一工作区**，产生两个不同 channelId。不得覆盖旧工作区授权或把通道当代码工作树。
3. 两个 Web GPT 各以 `opencode_task_channels` 发现并逐字比较自己的目标 URL；有歧义时停止。分别以 `opencode_task_delivery` 获取完整 delivery，并冻结到各自完整任务中。
4. 各建一个独立根 Session、各派发一个无害任务。显式固定本次批准的 model/agent，不静默切换；不要复用旧 pinned sender。每次网络结果不明先查原 operationId。
5. 原始完成事件只能各投递一次到自己的对话。保留两边完整身份、通知文本和 DOM receipt。浏览器提交后等待**真实收到通知的新 Web GPT 回合**独立读取证据，按门槛写入 ACK、独立测试和正式审核。
6. CLI 只读核对结果，不能调用 ACK/review 工具冒充 Web GPT。任一回合未实际发生，就记录 WAITING/BLOCKED，禁止重发通知“催醒”。

## 流程二：真实 REWORK，保持原 Session

1. 选其中一个任务进行明确、透明的负向验收：事先在完整 TASK 中约定一个初稿检查点及至少一个尚待满足的最终验收项。初稿必须诚实标为待审核，不得冒称最终通过或伪造成功测试。
2. Web GPT 收到该初稿后，独立执行测试、引用真实缺失项与证据，调用正式 review 工具写入 REWORK。不得仅为了测试随意将已完全合格的交付判成 REWORK。
3. Web GPT 经原 packet 的 `sendTool=opencode_task_send` 下发修复；新 send operationId，并设置 `parentOperationId`。保留父任务的**同一 Session、task、stage、directory、model/agent 和完整 delivery**；遵守父事件工作树指纹与任务合同。
4. 不创建新 Session、不用 Codex 专用 rework sender、不修改旧 packet。收到修复完成后，再独立取得新事件、原始证据 SHA、DOM receipt、真实 ACK、测试证明和正式审核。
5. 两轮 native Session ID 必须逐字相同；parent linkage 必须指向真实父 send operation。任一原始回执缺失就不能宣布 REWORK 闭环。

## 最终证据包与判定

保留原始 completion packet、operation receipts、通道授权快照、DOM receipts、ACK/test/review 记录，以及两轮同 Session 消息身份。文件中不含 bearer、OAuth token、owner 密码或 provider key。

只有下列全部满足，才能升级为 `LIVE_CHANNELS_AND_REWORK_ACCEPTED`：

- 两条真实对话连接同一项目，两个 channelId 互不覆盖；
- 两个任务无串投、无双播、无不确定结果重发；
- 真实模型完成、真实 Web GPT 收到通知的新回合及真实持久 ACK；
- 独立测试与正式 review；
- 真实、有证据的 REWORK 和同 Session 修复后复核；
- 生产历史状态未被覆盖，任何未经本次批准的历史操作未被重放。

隔离输入框测试、手工贴通知、DOM receipt、本地直接写 ACK/decision 或本地 agent 自报，均不能替代这些门槛。
