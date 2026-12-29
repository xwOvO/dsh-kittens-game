# DSH 游戏委托接口与扩展指南

**在标准模式或 PTC 模式直接说「帮我发展历法科技」。** 支持按轮加载的 DSH 会向当前 Agent 提供游戏 Skill 和工具。接受委托前确认一次授权范围。之后可关闭游戏面板，保持 DSH 运行。定时投递唤醒原会话，Agent 根据局面选动作，插件用原版引擎执行并核验。单独操作每次确认，查询无需确认。

## 游戏会话和日常对话

- [本地识别](../host/intent.js) 在 `turn/start`、DSH 捕获本轮工具集之前，只检查待处理消息。只匹配 `standard` 和 `ptc` 下的短文本游戏指令或插件格式的 DSH 定时消息。无需读取聊天记录、发送分类请求或启动游戏 Worker。引号中的示例、多行内容、子 Agent 和纯聊天预设不会激活。优先用「Kittens Game，查看存档」等明确说法。没有游戏名时只支持少数整句，如「帮我发展火箭科技」「取消历法委托」。规则可能漏识别，也可能把同名的现实请求当成游戏目标，写入仍需要授权。
- 通过 `ctx.tools.include` 只向当前 Agent 暴露受原预设限制的工具。Skill 注册在该 Agent 的上下文。轮次结束、Agent 销毁或插件停用时移除。其他 Agent 和无关轮次不会收到游戏目录或定义。同一对话中已经出现过的 Skill 内容、工具结果和游戏消息仍会留在历史中。自动识别不更换预设，不会屏蔽用户原有工具。
- [预设配置](../cordis.patch.yml) 保留 DSH 默认预设。长期委托、未识别的提问或缺少按轮接口的宿主可新建对话，在发第一条消息前选择 **Kittens Game**。专用预设的初始工具上下文更小。仅打开游戏标签不会启动委托。
- [预设入口](../host/tools.js) 在该预设的作用域内注册 [kittens-game](../skills/kittens-game/SKILL.md)。DSH 先提供名称和简介，模型调用原生 `skill` 时才拿到正文。无需复制文件到用户技能目录。预设的工具清单只允许 `skill` 和下列三个游戏工具。Skill 讲解流程，执行权限始终由宿主和 Worker 校验。
- [主入口](../index.js) 提供面板和共享服务。每次定时投递固定回到发起委托的会话。其他会话不能靠知道编号访问该委托。所有游戏会话和面板仍共享同一份本地游戏进度，任务会出现在 DSH 自动化任务页，并使用账号的模型额度。

## 三个工具

在 [DSH 工具系统](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/tools.zh.md) 通过 [host/tools.js](../host/tools.js) 注册。保留原有的 `ctx.kittens.inspect(tab)` 和需要玩家审核的 `ctx.kittens.propose(...)`。工具返回 `{ok:true,result}` 或 `{ok:false,code}`。

| 工具 | 输入 | 返回与约束 |
| --- | --- | --- |
| `kittens_inspect` | 可选 `target`、`tab`、`goalId`。支持 `Bonfire`、`Science`、`Workshop`、`Village`。 | 库存、上限、净产速、人口与空闲小猫数、候选与报价、全局 `blocked`、指定动作的 `target.blocked`、一次性 `snapshot`。可查隐藏科技、解锁关系、实时缺口及建筑阶段。 |
| `kittens_act` | `snapshot`、`id`，可选 `goalId`、`count`。 | 返回实际 `count`、`before`、`after`、`saved` 和可选委托结果。`gather` 允许 1 到 20 次。研究辅助委托还可批量 `refine` 和 `craft:*`。每次重验单价、库存与保留量，可能只完成部分。单次委托到期时条件不足可返回 `count:0` 和原因。 |
| `kittens_goal` | `operation` 取 `create`、`list`、`status`、`cancel`。后两者需要 `goalId`。 | 创建时由插件调用 DSH 调度服务。`result.id` 是后续使用的 `goalId`，`scheduleId` 是宿主任务编号。`status` 同时报告本地状态和宿主 `schedule` 状态。只能管理本会话的委托。 |

`create` 接受以下参数，实际约束见 [engine/automation.js](../engine/automation.js)。

- `target` 必填。支持研究 `tech:*`、建设 `buildings:*` 和采集 `gather`。分阶段建筑共用 ID，默认原始阶段，升级后需显式传入核对过的 `stage`。
- 单次使用未来的 `at`，包含日期、秒和时区。只允许研究一项科技或新增一座建筑，允许迟到 15 分钟。提前点「立即执行」没有提前消费的权限。
- 持续目标使用 `everyMinutes`（1 到 10080）和 `maxActions`（1 到 10000）。`targetValue` 表示绝对库存或建筑总数，采集时必填。建筑默认以授权时的数量加一为目标。研究完成以 `researched` 为准。
- 持续目标的 `allow` 最多列出 24 个额外动作。主目标自动加入。可选采集、精炼 `refine`、建造、研究、`upgrades:*`、`craft:*` 和 `job:*` 加人。仅开放已实现并且当前可用的主按钮。不给予出售、清空岗位、重置、换档、代答确认框或执行脚本的能力。
- 持续研究可改用 `support:"research"`，省略 `allow`。[研究辅助动作](../engine/agent.js) 按目标生成。历法和农业只需早期生产、住房、科研和岗位操作。长期研究另含科技前置和单队狩猎 `village:huntBtn`。批准前列出每一项，绑定时重新核对，恢复时不会自动扩大权限。范围内的操作依然要满足当前解锁、库存、预算等条件。
- `reserves` 按资源 ID 指定花费后需保留的最低量，最多 12 项。持续目标的 `watch` 可指定一个库存阈值。现有游戏时钟每秒最多检查一次，首次达标时通知，回落后才会再次触发。重启会重新检查。没有 `submit` 或宿主忙时仍有周期任务。

## 控制上下文和资源消耗

- 研究辅助委托的创建和列表结果用 `allowedCount` 汇总授权动作。审批页和显式 `status` 保留完整列表。带委托的研究查询只返回授权范围内的候选，产速以 `perSecond` 表示。其他查询保留 `perTick` 和 `ticksPerSecond`。
- 研究委托操作完成后，如果返回 `next`，它包含同一页的最新报价。使用 `next.snapshot` 继续操作即可。该快照仍绑定当前会话和委托，不写入存档。没有后续动作时结束本轮，避免轮询。
- 研究辅助会在学者缺席且已有伐木工时为科研保留最后一只空闲小猫。农业研发前，精炼木材会按住房、当前消耗和冬季天数预留猫薄荷。查询中的 `village.catnipReserve` 是估计值，天气、人口变化和玩家手动消费仍可能带来缺粮风险。
- 预计等待时间较长时选择较低的检查频率。已有稳定产出时可结合 `watch` 提前唤醒。操作额度与模型用量分别计算。

## 调用示例

### 帮我发展火箭科技，直到点出火箭学

先调用 `kittens_inspect({"target":"tech:rocketry"})`。读取 `target.researched`、`unlocked` 和 `unlocksFrom`。未解锁时可继续查 `tech:electronics`、`tech:mechanization` 等前置。`target.prices` 中的 `missing` 和 `exceedsCapacity` 分别表示库存缺口和仓容不足。`estimatedSeconds` 按当前净产速估计，受季节和人口变化影响。等待生产时结束本轮。

新档先查 `kittens_goal({"operation":"list"})`，没有重复目标时可申请以下委托。5 分钟间隔和 1000 次操作是示例值，无法保证足够完成研究。需要长时间积累时应降低检查频率。

```json
{"operation":"create","target":"tech:rocketry","support":"research","everyMinutes":5,"maxActions":1000}
```

投递时带 `goalId` 检查，默认只列已解锁且未研究的科技前置。显式指定 `target` 可查看上游关系。新档先采集、种田，在篝火页用 `refine` 准备木材。建小屋并分配伐木工，建图书馆后分配学者，优先研究历法。区分每次写入的 `count`、本次投递已累计的 `goal.round.counts` 和库存或建筑总量 `after`。写入后若 `goal.round.remaining` 为零，等待下一次投递。查询委托 `status` 时，`round` 只代表最近一次写入的投递。

### 快研究完，只缺一张蓝图

下例假设已解锁火箭学、可合成蓝图、库存 124 张蓝图和 200,000 科学，其他材料充足。给 `kittens_goal` 的参数如下。

```json
{
  "operation": "create",
  "target": "tech:rocketry",
  "everyMinutes": 15,
  "maxActions": 10,
  "allow": ["craft:blueprint"],
  "watch": {"id": "blueprint", "amount": 125}
}
```

1. 插件显示授权范围并创建一条 DSH 任务。Agent 不再另调 `schedule_create`。周期任务在下一次投递时开始操作。用户要求现在先做一步时，可另外确认单次操作。
2. 每次收到投递，先带 `goalId` 检查主目标。若有主动完成、暂停或待确认事件，按实际状态决定是否结束本轮。检查 `{"goalId":"…","target":"craft:blueprint"}`，取得 Workshop 的报价和 `snapshot`。
3. 调用 `kittens_act({"goalId":"…","snapshot":"…","id":"craft:blueprint"})`。合成会消耗科学，产量也受加成影响。再调用 `kittens_inspect({"goalId":"…"})`，取新的 Science 快照，重新判断 175,000 科学和 125 蓝图是否足够。
4. 条件足够时操作 `tech:rocketry`。确认引擎已经研究、写盘成功且委托为 `completed`。模型应报告实际结果。等待生产时结束本轮，无法在授权内推进时取消并向用户解释。

### 今晚八点帮我建设一下剧院

游戏中的「剧场」是 `buildings:amphitheatre` 的阶段 0，阶段 1 已是广播塔。解析玩家日期和时区后替换示例时间，先检查目标，再调用 `kittens_goal`。

```json
{
  "operation": "create",
  "target": "buildings:amphitheatre",
  "stage": 0,
  "at": "2030-01-02T20:00:00+08:00",
  "reserves": [{"id": "wood", "amount": 100}]
}
```

到点先用 `goalId` 检查，再带该快照对目标调用一次 `kittens_act`。若未解锁或木材、矿物、羊皮纸不足，工具记录 `unavailable` 和零次建造。阶段变化返回 `stage_changed`。没有收到有效操作请求且超过迟到窗口时记为 `missed`。单次委托不会自行转成周期任务。

### 每 15 分钟采猫薄荷，到 200 就停

给 `kittens_goal` 传 `{"operation":"create","target":"gather","targetValue":200,"everyMinutes":15,"maxActions":200}`。投递时用 `count:20` 小批采集。库存从 197 开始时最多执行 3 次，玩家自己达到目标也会自动停止。

## DSH 定时任务能做到什么

按本机安装包代码和隔离测试核对。表内是宿主能力，当前插件只创建 `at` 和 `every`，目标固定为发起委托的会话。

| 入口 | 已有能力 | 在游戏中的用法 |
| --- | --- | --- |
| [对话中的调度工具](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/schedule/tool-schedule/README.zh.md) | `schedule_create`、`schedule_list`、`schedule_view`、`schedule_edit`。Agent 可按授权创建、查看、修改指令、调整时间或目标会话、暂停、恢复和删除。创建和改期使用 RRULE，单次可用 `COUNT=1`。 | 接受委托后安排检查。完成后暂停自己的任务，保留记录。用 `expectedUpdatedAt` 防止覆盖玩家刚做的编辑。 |
| [自动化任务页面](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/schedule.zh.md) | 手动创建、搜索、筛选、编辑、启停、立即执行、删除、查看投递记录和关联会话。支持单次、分、时、日、周、月、自定义 RRULE 或五字段 Cron。 | 让玩家看见任务、改时间或叫停。「立即执行」会额外投递一次，保留原计划。 |
| [宿主服务](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/schedule.zh.md) | `ctx.schedule` 提供管理接口，支持 `after`、`at`、`every`、`daily`、`weekly`、`cron`、`rrule` 七类时间。另有 `run`、`history` 等接口。 | 剧场使用带日期和时区的 `at`。持续目标可用 `every` 定期复查，间隔由玩家授权。 |
| [插件主动提交观测](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/schedule/schedule/README.md) | 本地插件能向已有活动任务调用 `ctx.schedule.submit(id, { text })`，附上观察结果并触发一次投递，原计划时间保持不变。 | 玩家缺蓝图时，插件可监测指定资源阈值。条件满足立即通知 Agent。任务忙时通知会被拒绝，保留周期检查作为后备。 |

**会话选择。** DSH 通用调度工具支持当前会话（`this_session`）、新建并复用（`new_once`）或每次新建（`new`）。随附 Web 的 `standard`、`cordis`、`ptc` 预设带通用调度工具，`minimal` 和 `chat` 未挂载。游戏预设只通过 `kittens_goal` 调用宿主调度服务，固定向创建委托的会话投递，拒绝子 Agent 访问。

**运行限制。** 任务跨重启保留，投递时宿主必须运行。恢复后周期任务只补最近一次，复用会话繁忙时可能延迟。周期最短为 60 秒，同一任务的定时、手动和观测投递共用间隔限制。观测通知不改变原计划时间，但可能推迟实际投递。每次唤醒 Agent 可能产生模型费用。调度时间是计划投递时间，无法保证游戏在指定秒数内完成操作。

**完成含义。** DSH 把指令送入目标会话并唤醒 Agent。一次性任务写入收件箱后即可显示「已结束」。模型仍可能失败或没有调用工具。投递可能重复，删除任务也不会撤回已入箱消息。插件另存实际操作结果，不能凭通知或回执宣告成功。

## 执行与恢复

- **凭据和数据。** 模型鉴权由 DSH 负责。游戏 Worker 以空环境启动，工具只返回游戏信息和预定义错误码。定时指令由模板、委托编号和目标动作生成。游戏状态和操作结果会进入发起会话，勿在对话、任务或存档里粘贴密钥。云登录令牌仅保存在 Worker 内存中。随包分发的 Supabase 客户端密钥可公开，部署时仍需用 [supabase.sql](../supabase.sql) 限制匿名访问并按账号隔离存档。
- **授权边界。** 缺少审批服务时禁止新授权。创建时 Worker 先生成授权预览，经 `ctx.approval.request` 明确批准后创建任务，再核对存档和操作范围并绑定。绑定失败时尝试停用刚创建的任务。玩家手动创建的任意 DSH 任务没有委托权限。
- **可信投递。** [host/schedule.js](../host/schedule.js) 从当前未结束的会话轮次读取可信 `schedule` 来源，匹配宿主 `lastDelivery` 消息 ID、目标会话、任务、指令和时间。最多回看 512 个事件，拿不到证据时拒绝操作。只重试读取回执。同一条消息可以携带多项委托，各自独立核对。单次需原定时间及已结束的到期回执。周期任务需仍活动，允许放慢周期。改快、改指令、换会话或删除后拒绝旧授权。
- **唯一写入者。** [host/service.js](../host/service.js) 和 [host/worker.js](../host/worker.js) 把工具请求送到与面板共用的 Worker，首次请求等待首个游戏 tick。浏览器 RPC 只额外开放 `stopAutomation`。后台动作复用 [Session.execute](../engine/session.js)，保持玩家正在看的页面。快照绑定会话、委托、存档代次、操作修订和价格，有效期 120 秒，最多保留 32 个。暂停、确认框、人工提议、云操作和保存错误会阻止写入。
- **去重与保存。** 每个存档最多 8 个活动委托，另保留最近一组结束记录。每次投递最多 20 次实际操作，另有总动作上限。按任务发生时间、投递消息和一次性快照核对。过期快照被拒绝，最近一次重复请求可返回原结果。委托先记录 `pending`，动作完成后存档与结果一起原子提交。中断时显示 `uncertain` 并停止，人工核对后再建委托。委托只保存在本地存档外层，游戏导出与云存档不含授权。导入、重置或切换引擎指纹后旧授权失效。
- **停止与用量。** 游戏底部「Agent 委托」可查看和取消。取消、达标或额度耗尽先关闭本地权限，再用 `expectedUpdatedAt` 尝试暂停相应任务。同步失败时检查 DSH 任务页。DSH 的暂停和恢复只控制后续投递。本地 `active` 表示授权有效。模型调用次数与动作次数独立，持续等待仍可能消耗模型用量。需要限制唤醒时在 DSH 暂停或取消委托。

## 给后续开发者

| 扩展内容 | 先改哪里 | 需要验证 |
| --- | --- | --- |
| 对话指引 | [SKILL.md](../skills/kittens-game/SKILL.md) 保持名称、单行简介和正文结构。预设内用 DSH 原生 `skill` 读取。 | 新建游戏会话可读，普通预设无游戏条目，拒绝授权后不创建任务。 |
| 新动作 | [engine/agent.js](../engine/agent.js) 的元数据、实时成本、成功判据和可选动作。核对 [engine/catalog.js](../engine/catalog.js) 主按钮。 | 未解锁、变价、资源不足、阶段变化、真实执行增量。避免扩大旧 `propose` 权限。 |
| 新目标 | [engine/automation.js](../engine/automation.js) 的 `scope`、`status`、恢复校验与观察条件，再补工具参数、授权说明和 [面板摘要](../engine/snapshot.js)。 | 手动达标、停止、重启、重复投递和预算。授权语义变化时升级记录版本，明确处理旧记录。 |
| 新调度规则 | [host/schedule.js](../host/schedule.js) 同时更新创建和回执核验。保持现有任务指令兼容，变更模板应考虑旧版本匹配。 | 提前触发、补发、投递延迟、改期、手动暂停和撤销。 |
| 新测试 | [tests/tools.test.mjs](../tests/tools.test.mjs)、[tests/automation.test.mjs](../tests/automation.test.mjs)、[DSH 临时配置](../tests/dsh-fixtures.mjs) | `npm run check` 和 `npm run test:dsh`。本地准备方式见 [贡献指南](../CONTRIBUTING.md)。 |

## 验证方法

用 `npm run check` 验证引擎和工具边界。新档回归覆盖从采集到研究历法，独立后期测试档覆盖合成蓝图、研究火箭学和达标停止。用 `npm run test:dsh` 在临时宿主验证打包、预设隔离、真实调度记录和取消。两个命令都不会向模型发送请求。

真实模型验收应使用独立的 `DSH_HOME`、空工作区和不含旧授权的测试存档。只发送玩家的目标句，记录模型步骤、输入与输出用量、定时投递和游戏操作。分别检查存档中的目标、委托状态与宿主任务状态。测试结束后停用任务并清理临时配置。不要提交会话内容、存档、凭据或本地运行记录。
