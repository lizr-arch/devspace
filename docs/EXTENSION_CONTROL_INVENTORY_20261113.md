# 浏览器扩展：控件盘点与候选重构

日期：2026-11-13。范围：本候选工作区 `coach-browser-extension/`，不是生产 Chrome 已安装版本的审计。
基线：`78e1d547a5ff335aa49c31f1445b8bba4bbd814b`。未部署、未重载生产扩展、未执行真实绑定或投递。

后续发布状态见 [0.3.22 发布记录](EXTENSION_RELEASE_0322_20261113.md)；本文的“未部署”描述的是盘点完成时点。

## 1. 结论：不是一个流程有很多步骤，而是几个流程混在一起

| 能力 | 真正用途 | 定位 |
| --- | --- | --- |
| 本机服务配对 | 给扩展访问 Sidecar 的凭据；不等于 Chat 授权 | 基础设施 |
| Codex 工作区通知 | 用户选择 Sidecar 允许的 workspace，把审核通知送到当前 Chat；仅通知权限 | 主入口 |
| DSH 精确会话连接 | 工作区 + DSH session + routeId 精确通信，需要 Web GPT 通过 MCP claim | 独立用途，不应冒充普通 Codex 通知 |
| 旧式 MCP 工作区绑定 | `/bind/start` challenge，由 Web GPT claim；精确路由不可用时可能回退 | 兼容协议 |
| 固定 DSH / 手填 workspace | 本地保存旧式绑定，没有新式 nonce/精确会话授权 | 旧版入口，不建议新建 |
| 任务观察与效率审计 | 读本地 CLI 事件、耗时、工具、Token 与规则发现 | 只读，不是 GPT 审核结果 |
| 投递记录与人工核实 | 检查发送障碍、处理不确定结果 | 运维恢复 |
| 复制审核指令 | 手动粘贴发送的备用路径 | 非自动通信必经步骤 |

**不应该直接合并成一个绑定按钮**：Codex 本地通知授权与 DSH 精确 claim 的授权者、目标身份、权限不一样。
可以合并的是管理入口和状态呈现，不能把不同安全合同合并。

## 2. 数量与所有按钮

基线静态 UI：popup **16 个按钮、3 个输入框、1 个下拉框、2 个折叠区**；
侧面板 **1 个静态按钮、1 个折叠区**。另有动态“查看审计”和每条记录最多 2 个恢复按钮。
Chrome 工具栏图标/数字角标也是入口与状态面，不是额外的绑定能力。

重构后 popup 为 **17 个按钮、3 个输入框、2 个下拉框、7 个折叠区**：
新增只读状态刷新和明确的连接选择；没有删除后台兼容协议。首屏只有一个主授权按钮和只读面板入口。
折叠区增加是为了分清用途，不是新增七种通信方式。

| 原控件（ID） | 真正动作 / 消息 | 重构处理 |
| --- | --- | --- |
| 连接当前对话 `auto-one-click` | `COACH_AUTO_ONE_CLICK` → 优先 `/route/propose`，Web GPT 用 `coach_webgpt_claim_browser_route_exact` claim；不可用时可能 `/bind/start` + `coach_webgpt_claim_browser_route`。发送绑定消息。暂停状态时改为 ENABLE | 放到独立 DSH 区；显示精确路由状态，恢复时携带 routeId，不再只看旧式 routes |
| 本地授权此工作区通知 `auto-codex-workspace-bind` | `COACH_AUTO_CODEX_WORKSPACE_BIND` → GET `/browser-notification/workspaces` → POST `/browser-notification/grant`；保存精确 Chat/tab/nonce 授权并启用投递 | 唯一主按钮；不再显示“等待 GPT 确认”的错误成功文案；已有连接或待确认请求时禁用 |
| 取消这次连接请求 `auto-cancel-pending` | `COACH_AUTO_BIND_CANCEL`，仅清当前 URL 的旧式本地 challenge；不撤回 Chat 消息，不等于远端撤销 | 文案明确“取消本地等待”；精确请求不支持此取消，不显示无效按钮 |
| 查看 Agent 任务 `open-panel` | `chrome.sidePanel.open` | 改为“任务观察（只读）”；打开失败显示错误 |
| 刷新 `refresh` | `COACH_REFRESH` → GET `/events` | “刷新事件（不投递）” |
| 复制审核指令 `copy` | 把当前事件对应的 MCP 审核/冲突/信箱指令写入剪贴板 | “复制审核指令（不发送）”；无事件禁用 |
| 从本机安全配对 `pair-native` | `COACH_PAIR_NATIVE` → Native Messaging host `com.devspace.coach_pairing` → `/health` → 保存 session bearer | 保留在配对区。host 仅接受既有固定扩展身份，隔离候选扩展不保证可用；不更改 allowlist |
| 清除配对 `unpair` | `COACH_UNPAIR`：删 session bearer、旧式 target、pending binds、本地 routes/原生配对同意，并设 revoked 标记 | 改为“清除配对及全部本地连接”，加确认、处理失败。不是逐项 Sidecar revoke 的替代，远端授权仍需核对 |
| 手动配对 `pair` | `COACH_PAIR`，用 port/token 访问 `/health` 验证后保存 bearer | 单独嵌套备用区，token 读出后清空输入 |
| 旧版 DSH 绑定 `auto-dsh-one-click` | `COACH_AUTO_DSH_ONE_CLICK`，刷新配对，绑定代码中的固定历史 workspace，启用并 pump | 保留在旧版区，加风险确认；不是新式 DSH exact 的同义按钮 |
| 手动绑定 `auto-bind` | `COACH_AUTO_BIND`：把当前 URL/tab 存到手填 workspace，enabled=false；无新式 claim | 明示“仅保存旧版绑定（通知暂停）”，加可能替换旧绑定的确认 |
| 启用通知 `auto-enable` | `COACH_AUTO_ENABLE`，按 workspaceId 或 routeId 恢复，可能立即 pump | 统一连接管理；必须明确选择目标 |
| 暂停通知 `auto-pause` | `COACH_AUTO_PAUSE`，保留绑定但 enabled=false | 同上；不等于撤销授权、不停止 Codex |
| 解除绑定 `auto-unbind` | `COACH_AUTO_UNBIND`，workspace 本地 grant 会尝试 Sidecar revoke；exact 走 `/routes/:id/revoke` | 改为“撤销此连接”，明确选择并二次确认，不触碰其他连接 |
| 显式恢复原标签页 `auto-restore-notification` | `COACH_AUTO_RESTORE_NOTIFICATION_TAB`，校验当前精确 URL、重新 POST `/browser-notification/grant` 后恢复通知 | 改为“重新关联当前原对话标签页”，确认后操作，仅本地通知 grantSource 可用；不是打开/恢复关闭的网页 |
| 检查投递 `auto-check` | `COACH_AUTO_PUMP`，会真正处理队列、可能发送 | 改为“尝试投递队列”，增加确认，禁止伪装成只读诊断 |
| 新增：刷新状态 `auto-refresh` | 仅 STATUS + NOTIFICATION_SCOPE | 只读，不调用 pump/bind/pair |
| 确认已手动发送（动态） | `COACH_AUTO_RESOLVE` action=`mark_sent`，只更新账本 | 保留确认；不伪造 DOM 回执，不代表审核通过 |
| 确认未发出后重试（动态） | 同上 action=`retry`，对 needs_attention 解除人工核实障碍 | 必须检查目标 Chat，保留原确认，不做自动重试 |
| 暂停/继续更新（panel `pause`） | 仅停/启 1.5 秒面板刷新 | 改为“暂停/继续面板刷新”，与通知暂停区分 |
| 查看审计（panel 动态） | `COACH_AGENT_AUDIT` → GET `/agent/audit?workspaceId&operationId` | 改为“查看本地效率审计”，不是批准任务、不是 Web GPT 审核裁决 |

## 3. 全部输入、展开项与状态

| 控件/状态 | 语义与重构 |
| --- | --- |
| `auto-codex-workspace` 下拉 | 服务允许本地申请通知授权的 workspace，不是这些 workspace 已授权给此 Chat。即使只有一个也不自动选择。scope 失败禁用，重读成功恢复 |
| 新增 `auto-route-select` 下拉 | 已存的 workspace 路由与 exact DSH 路由；内部键分别为 `workspace:<id>`、`route:<id>`。永不默选唯一项，刷新只保留仍存在的显式选择 |
| `port` 数字输入 | 手动配对的 loopback 端口，默认 8765；不是 DevSpace MCP 公网端口，不自动探测或改生产配置 |
| `token` 密码输入 | 手动配对 bearer；不代表 OAuth 或 Chat 授权，不显示、不写入报告 |
| `auto-workspace` 文本输入 | 仅旧版手动绑定需要的精确 ID。重构后不再控制暂停/撤销，也不自动填入当前连接的 ID |
| `auto-connection-state` / 圆点 / `auto-current-chat-note` | 当前 Chat 的已存连接/待确认状态；新增识别 multiRoutes/pendingRouteBinding。不是实时端到端就绪证明，也不是审核通过证明 |
| `status` | 原“已连接 · 待处理 N”仅 `/events` 状态；改为“事件服务在线”，和 scope 状态分开 |
| 新增 `auto-scope-status` | 明确范围可读 / 可读但空 / 不可读，不把失败解释为没有工作区 |
| `auto-one-click-status` | DSH 绑定说明与待确认提示，独立于本地 Codex 通知授权 |
| `auto-target` / `auto-status` | 显式所选连接的 URL、暂停/启用、类型；不再用含糊全局 URL 或唯一工作区 fallback |
| `auto-routes` | 连接清单，包含以前漏掉的 exact DSH session；操作仍由显式选择决定 |
| `auto-diagnostic` | 阻塞原因或上次投递检查结果，不会仅因 feed 在线变为投递成功 |
| `auto-count` | 原 JSON 改为待投递/发送中/已提交/待人工核实/回执待同步的中文计数 |
| `auto-list` | 最近 10 条旧式账本记录；保留 key/state/reason 供诊断。不是所有 exact route ACK 的完整审计视图 |
| popup `tasks` | `/events` 前 50 条经 worker 校验的简要事件，不是所有运行任务；与侧面板任务不同 |
| `auto-feedback` / `feedback` | 分别为通知/连接与配对/手动备用操作反馈；只显示结果，不显示密钥 |
| `extension-id` / `ui-version` | 排查候选/生产扩展身份和版本，不是授权输入 |
| 工具栏 badge | 待处理数最多 99；`P` 未配对、`!` 已配对但离线。不是 Chat 授权状态 |
| panel `state` / `note` | 只读 observer 在线状态、游标重置/历史 gap/刷新情况；独立于投递状态 |
| panel 最近任务 / 工具轨迹 | GET `/agent/events?cursor`，最近 8 个任务、最多 120 条轨迹，不读取 Chat 历史 |
| panel 效率审计与覆盖范围 | 显示耗时/Token/工具确认数/规则发现及证据局限，空发现不代表一定高效 |

新折叠分区：DSH 会话、连接管理、投递诊断、手动审核备用、本机配对（内嵌手动配对）、旧版兼容。
侧面板保留“审计证据与覆盖范围”。所有 details 默认关闭，没有隐式执行效果。

## 4. 隐藏实现、权限与存储边界

- `worker.js`：`chrome.storage.session` 保存配对 bearer 和 feed 状态；`storage.local` 保存原生恢复同意。
  1 分钟 alarm 读 feed / 尝试恢复**先前已同意**的原生配对；不是新 Chat 授权。
- `auto-worker.js`：维护旧式 workspace routes、session pending challenge、exact multi routes/pending、发送账本与回执。
  后台 pump/bind poll 可独立于 popup 运行。打开 popup 只发状态读取（状态读取可对旧账本做既有协调），不新增绑定或投递命令。
- `chatgpt-binding.js`：按需注入的绑定请求发送器；`chatgpt-delivery.js`：ChatGPT 页面 V6 投递脚本。
  检查目标 URL、输入框、草稿、生成状态，只对明确指令提交；编辑框清空只证明 DOM 提交，不证明 GPT 已回复。
- `multiroute-gate.js`：纯决策，核对 exact route/session/workspace 身份、去重与回执。不提供另一套 UI。
- Manifest 权限：`storage` 凭据/账本，`alarms` 后台调度，`sidePanel` 任务面板，`tabs` 精确标签页身份，
  `scripting` 显式注入，`nativeMessaging` 原生安全交接；host 限 `127.0.0.1` 和 `chatgpt.com`。本次不扩大权限。

## 5. 重复、历史遗留与未解决项

1. **入口重叠已拆开**：两个主按钮不是等价能力；把本地 Codex 通知作为主入口，DSH 单独披露。
2. **管理目标已统一**：恢复、暂停、撤销不再读取旧式手填输入，也不默选唯一项；支持 exact routeId。
3. **诊断/执行已分开**：只读刷新和会发消息的 pump 不再共用“检查”语义。
4. **旧路径暂不删除**：固定 workspace DSH 和手填绑定移入旧版区；后台旧协议、持久化结构不迁移，避免损坏现有授权。
5. **历史硬编码旁路仍在**：`auto-worker.js` 的 8788 DSH wake feed 与固定 workspace 已被后来的 route 机制取代（见 `EXTENSION_CONSOLIDATION_20261030.md` §4）。本次不删除、不探测该服务。
6. **确认存在的协议缺陷，未修**：`autoOneClickExact` 生成“DevSpace Coach 精确多会话绑定请求”，
   `chatgpt-binding.js` 只接受“DevSpace Coach 一键绑定请求”前缀。真实发送器会拒绝该 exact 请求。
   此前测试对后台与内容脚本多为分开 mock，不能证明这一组合能工作。候选 UI 明示此限制；不能通过放宽任意指令校验来草率修复。
7. **状态不应过度承诺**：旧式 `grantVerified` 只是 nonce 形状检查，不是每次状态读取都向服务复核有效性。
   本次只为 restore 按钮暴露非敏感 `grantSource`；有效性仍由现有投递/授权逻辑判定。
8. **清除本地配对不等于远端撤销**：既有 UNPAIR 未逐条向 Sidecar 撤销所有授权；加确认解释，不宣称清理了远端 grant。
9. **精确 pending 的取消与完整 ACK 视图缺失**：不假装旧 cancel 接口能撤销 exact request；后续需单独设计带远端确认的撤销协议。
10. **不自动换线**：没有把已绑定的 DSH 改成 Codex，也没有删除任何现有连接。精确路由到旧式 challenge 的既有后台回退仍保留，UI 如实提示。

## 6. 验证边界

自动化覆盖：唯一主按钮、旧入口折叠、只读刷新、范围失败/恢复、禁止默认工作区/连接、
已有/待确认连接禁止重复本地授权、exact routeId 管理、危险操作确认、后台失败后禁用残留操作。
另跑原有扩展/投递/多路由/绑定测试以防破坏安全合同。

本次执行结果：

```text
node --test src/coach-popup-ux.test.cjs src/coach-auto-delivery.test.cjs \
  src/coach-browser-extension.test.cjs src/coach-multiroute-extension.test.cjs \
  src/coach-binding-transport.test.cjs
180 pass / 0 fail
git diff --check: pass
popup/panel HTML: 标签平衡、ID 唯一，控件数量与上文一致
```

上述汇总包含既有套件间的重复引用，不应解释为 180 个互不重复的端到端场景。
工作区原有 `managed-coach-sidecar.ts` 与通知集成测试的 no-Origin 候选修补保留，不属于本次界面重构。

**未验证**：真实 Chrome 排版/可访问性、候选 Sidecar 最新源代码启动、真实 scope GET、Chat 绑定、通知 grant、
事件发送、DOM receipt、Web GPT 回复与审核裁决。本次测试使用 mock，不会接触真实浏览器或生产凭据。
