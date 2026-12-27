# 开发与贡献

本仓库只包含 dsh-kittens-game 插件：React 界面、DSH 宿主服务、引擎适配层和测试。原版 Kittens Game 的源码、资源、存档及许可不在这里，也不随安装包分发。

## 结构与扩展

- `client/` 通过 [DSH 的 React 渲染与插槽机制](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-renderer/README.zh.md) 注册 `conversation.view`。游戏标签排序为 11，复用原生会话标签的状态来切回对话。空白首页通过 `conversation.hero.frame` 接入。React 由宿主提供。主题变量集中在 `client/style.css`。构建只允许 `client/` 内的输入，生成的 `dist/client.js` 只进入安装包。
- `index.js` 和 `host/` 提供 DSH 连接、单写入线程和原子文件替换。React 只通过宿主 RPC 获取可序列化快照和发送有名操作。它无法从 RPC 传入脚本、文件路径或任意引擎方法名。
- `engine/runtime.js` 在独立上下文启动上游 GamePage，使用原版 tick、管理器、控制器、解锁逻辑和存档实现。Node 的 vm 与 Worker 用于隔离运行状态，无法为不可信代码提供安全沙箱。
- `engine/adapter.js` 集中处理原版控制器、按钮模型、面板结构和人口普查接口。采集、精炼和时间页的无名按钮按控制器识别，遇到不认识的控制器会停止该次操作。原版将部分价格和操作定义在村庄、贸易、宗教的界面工厂内，`definitions.js` 用临时对象同步读取，退出时恢复 Worker 内的命名空间。出售退款和大使馆概率由同样隔离的原版格式化器生成。原版类和原型保持不变。这里仍依赖上游的内部接口，控制器、文案标记和结构变化时需复核。
- `engine/catalog.js`、`census.js`、`details.js` 和 `snapshot.js` 生成数据模型和临时操作表，不直接引用 Dojo、原版视图类或 DOM。共享引擎以最后一次明确选择或操作的游戏标签为活动标签。在村庄的原版渲染和人口普查刷新时机对实际猫群排序，即使尚未解锁普查、普查折叠或客户端停止轮询。这会影响后续分工和饥荒结果。伪名随活动视图的更新推进，其他窗口的只读快照使用独立的显示随机数。游戏标签、人口普查筛选与排序、日志/队列选择等持久导航视图也在同一 DSH 浏览器存储中共享并实时同步；悬停详情和临时弹窗仍只属于当前窗口。插件界面全由 React 绘制。
- `engine/session.js` 在每次操作前检查存档代次、目标是否仍可用以及原版资源条件。普通确认保留原版自动保存倒计时，重置、删档、切换语言和覆盖存档时独立备份。导入先在独立实例中加载并校验可见页面，成功落盘后由现有实例执行原版导入，保留暂停、日志、计时周期和其他原版运行状态。若现有实例加载异常，则使用已验证的导入实例恢复。切换语言、重置和删档会按原版方式重载游戏页面。
- `host/updates.js` 为同一轮更新中查看相同内容的窗口复用只读快照，最多缓存 6 种视图，另在所有视图间共用最近 6 个游标的快照引用。慢窗口漏过几帧时，可以直接从仍在缓存里的旧状态补齐变化。切换存档代次时清空两处缓存。客户端提交上次收到的游标，宿主返回变化的字段。缓存失效、存档切换或重新载入页面时自动发送完整快照。操作仍按顺序在引擎中重新校验。客户端不会自动重发未收到回执的写操作，刷新可查看宿主实际接受的结果。

### 面板通信

云存档由 `host/cloud.js` 协调，`host/supabase.js` 管理 GitHub PKCE 登录和 Supabase 请求。共享快照只包含状态和存档元数据。测试使用临时目录、模拟的 Auth 和 PostgREST 传输以及内存 PostgreSQL，运行时无新增依赖。用 `node --test tests/cloud*.test.mjs` 运行专项测试，`npm run test:browser` 还会运行云存档浏览器流程。配置步骤见 [CLOUD.md](./CLOUD.md)。

面板向 `kittens/run` 发送请求，第一次传入 `after: ''`，以后使用上次成功应用的 `cursor`。响应始终带游标，并按需附带完整状态 `state` 或差量 `delta`。只有游标时沿用对应快照。操作失败后，下一次读取会请求完整状态。导出文本只交给发起导出的窗口，不写入共享缓存。

### 原版游戏来源

运行时从用户数据目录的摘要缓存 `sources/<digest>/`（默认 `%USERPROFILE%\.dsh\dsh-kittens-game\sources\<digest>\`）读取游戏，不再写入插件安装目录。解析顺序是 `source.json` 指向的本地源、现有摘要缓存，最后才由 `host/upstream.js` 通过 HTTPS 下载固定版本。Worker 首次收到请求时检查 `engine/source.js` 列出的 `sourceFiles`；临时目录中的文件通过 `utf8-lf-v1` SHA-256 指纹校验后才会放入缓存，加载前再次校验。多个面板共享同一次启动，退出时会取消下载。构建、安装和打包过程均不下载游戏。

新增语言首次选用时由宿主从固定提交下载并校验，语言字典使用独立指纹，原有引擎指纹保持稳定。主题数据与解锁沿用引擎，配色由插件 CSS 绘制。版本提示只读取官网 Web 的版本和构建号，引擎继续由固定提交提供。

HODL 沿用原版选项、计时器、交易控制器和存档字段。`engine/runtime.js` 在插件的 `$.ajax` 适配层识别固定版本的报价请求，交给 `host/market.js` 匿名读取 XAU/USD。宿主只访问固定的 Gold API 地址，校验品种、币种和价格后把数值交给原版回调。关闭 HODL、导入和销毁实例时会取消旧请求。升级引擎时请复核请求匹配规则、报价格式和选项顺序。离线测试通过 `tests/offline-worker.mjs` 注入固定报价。

公告保持离线。若当前使用的游戏源码目录已有可选的 `server.json`，按原版刷新时机读取其中的文字。只有有效的空字符串 `motdContent: ""` 才满足 Silent Hills 的公告条件；缺少文件、格式无效或读取失败都不会被当成空公告。插件不下载此文件，也不据此查询官网实时公告。

更新版本时，请保持 `host/upstream.js` 的提交号、CI 的 `KITTENS_COMMIT` 和两份 README 的链接一致，并核对官网部署中与该源码相符的 Web 构建号。将可信版本的完整源码解压到 `kittens/`，运行 `npm run source -- status [目录]` 复核指纹，更新引擎及各语言的指纹，再用 `npm run source -- check [目录]` 检查接口与存档。需要长期复用本地开发目录时，运行 `npm run source -- link <目录>` 写入用户数据目录的 `source.json`（只接受通过当前摘要校验的目录）；`npm run source -- unlink` 可以取消。`npm pack` 生成的 `.tgz` 插件包可供未安装 Git 的用户直接安装。

存储层在读取和覆盖前校验本地记录。游戏内的导入导出直接交给原版存档逻辑处理，不经过插件记录格式转换。

### Agent 提议接口

DSH 宿主通过 `ctx.provide('kittens', ...)` 提供读取和提议能力。`inspect` 返回当前代次、修订号、日历、资源数值和可提议操作的价格。资源按 ID 去重，`value` 为库存，`max` 为上限，`perTick` 为每个游戏刻的净产量。时间悖论期间 `perTick` 按零返回。其他受信任的宿主插件可注入 `kittens`，按以下方式提交一次建议。

```js
const state = await ctx.kittens.inspect('Bonfire')
const choice = state.choices.find(item => item.id === 'gather' && item.enabled)
if (choice) {
  await ctx.kittens.propose({
    tab: state.tab,
    generation: state.generation,
    revision: state.revision,
    id: choice.id,
    reason: '先补充初期建造需要的资源'
  })
}
```

只有允许的采集、精炼、建造、科技、升级、合成和分工可提议。插件面板会显示目标、价格与理由，玩家确认才会执行一次。手动操作、存档切换和 60 秒超时会取消建议。批准时重新核对可用性和价格。此接口未注册模型工具、定时任务或无人值守执行权限。接入未来的自动化时可在单独的宿主插件里实现计划与策略。

## 验证

游戏规则、数值与存档由原版负责；插件测试只检查接入、操作映射、显示数据、持久化、通信和性能。

| 层级 | 命令 | 检查范围 |
| --- | --- | --- |
| 插件单元测试 | `npm run test:unit` | 不需要 Kittens Game 源码。用 `tests/simulated-session.mjs` 的模拟会话验证快照/差量/游标协议与缓存边界；模拟 RPC Worker 验证信封校验、乱序回复、崩溃重连和关闭；存档测试覆盖原子写入、失败回滚、备份、锁和重试；兼容性测试覆盖 DSH 清单、宿主注册/销毁、打包后的客户端 bundle 注册；性能测试固定大视图的差量预算和 bundle 大小；平台测试覆盖 UTF-8 指纹和 Windows 启动参数 |
| 适配测试 | `npm test` | 单元测试加真实引擎 Node 用例：自动下载、校验、离线启动、引擎隔离、操作转发、队列/存档切换、Agent 建议，以及与原版一致的控制器、效果数据和增量同步 |
| | `npm run test:actions` | 操作映射测试：从原版高级存档逐类取样 action id，在一次性引擎中确认它能进入原版控制器并推进 revision |
| | `npm run test:parity` | 对同一份临时存档，逐项比较原版 Web 与插件的资源、天气、交易、宗教、成就、建筑开关、批量操作、全售撤销、隐藏及折叠普查的分工与饥荒结果、导入计时周期、工具栏提示和多挑战重置 |
| | `npm run test:browser` | Chrome 或 Edge 验证 React 构建、Worker、存档、中英文 11 个标签页的小窗布局与长提示，支持 `CHROME_PATH` |
| | `npm run test:visual` | 对齐初期和后期的游戏刻，成对保存截图，比较按钮位置与状态、库存预警、天气、普查、成就、统计、快捷键、折叠和队列。实点时间水晶的三个批量按钮，检查污染警告、日志分组、渐隐、滚动和筛选 |
| | `npm run test:updates` | 临时存档验证三窗口并发采集、丢失回执、重载、重启、跨窗口导入和延迟响应下的快速悬停 |
| DSH 集成测试 | `npm run test:dsh` | 临时 DSH 配置离线安装包，验证双窗口、跨工作区共享、老板键、草稿、重启恢复、960×608 布局、前端冻结和后期操作 |
| 性能剖析 | `npm run profile` | 在独立 React 测试页面，用同一后期存档分别采样切回对话、单窗口和三窗口各 5 秒，统计本地响应字节数、单次最大响应、前端脚本时间和回收后的页面堆大小，并以宽松预算拦截整包轮询等数量级回退 |
| 发布检查 | `npm run audit:package` | 检查插件发布文件、依赖与可疑长编码内容 |
| 汇总 | `npm run check` | 构建、包审计和 `npm test`；`npm run test:adapter` 顺序运行全部依赖原版源码的 Node、浏览器和性能命令，`npm run test:dsh` 仍需可用的 DSH |

`npm run test:unit` 不需要游戏目录，`pretest:unit` 会先构建客户端 bundle。`npm test` 会先运行单元测试，再用真实引擎运行 `tests/engine.test.mjs`、`tests/parity.test.mjs`、`tests/host.test.mjs` 和 `tests/updates.test.mjs`。真实引擎测试需要 `kittens/` 中的完整原版源码和测试存档。只有自动下载的运行文件时会跳过这些用例。测试用的原版源码、用户存档、截图和访问链接不要提交。

`.github/workflows/ci.yml` 在每次推送、拉取请求和手动触发时并行运行 `unit`、`adapter`、`browser` 和 `dsh` 四个任务。`dsh` 任务的版本矩阵见该工作流；工作流只需要 `contents: read`，不使用密钥。`package.json` 的 `engines.dsh` 只声明已验证的最低版本，不设上限；验证新版本时先跑 `npm run test:dsh`，再把它加入矩阵。

`.github/workflows/publish.yml` 通过 npm Trusted Publishing 从 `main` 发布 `package.json` 中的版本。推送版本更新后，在 GitHub Actions 中手动运行 `Publish to npm` 并取消 `dry_run`，或运行 `gh workflow run publish.yml --ref main -f dry_run=false`。默认的 dry run 只进行测试和打包检查。可信发布绑定使用 `npm-publish` 环境，发布时无需 npm Token 或浏览器认证。

`test:parity` 和 `test:visual` 在隔离的浏览器配置中读取本地的原版 Web 页面，阻断所有外部请求。截图留在 `.local/verified-<插件版本数字>/web` 和同级的 `react`。测试脚本、截图和测试数据不进入插件包。

性能剖析扣除了原版引擎继续运行、页面已卸载时的基线 CPU，页面堆包含 React 和预览外壳。数值适合在同一台机器上比较插件改动，不能推算整个 DSH 桌面进程的占用。

## 本地开发

使用 Node.js 与 npm，版本要求见 `package.json` 的 `engines`；Node.js 版本与所用 DSH 一致。在仓库根目录运行 `npm ci`。本地构建和测试依赖 Node。安装后的插件使用 DSH 自带运行时，不需要另装 Node.js 或 Git。`dsh plugin` 使用 pnpm，npm 安装的 DSH 还需准备 pnpm（DSH Desktop 自带）。

运行 `npm run dev` 后打开 [127.0.0.1:4321](http://127.0.0.1:4321) 即可预览，存档放在独立的 `.local/preview` 目录。运行 `npm run dsh` 可在独立的 DSH Web 配置中安装并测试打包后的插件。两种方式都会在首次启动时自动准备游戏。原版网页对照测试还需要 `kittens/index.html` 和 `kittens/test/res/save.js`。浏览器测试需要 Chrome 或 Edge，非标准安装位置可用 `CHROME_PATH` 指定可执行文件。

## 提交检查

1. 项目按文件名放行 Git 路径。新增源码时同步更新 `.gitignore` 和 `scripts/audit.mjs` 中的项目清单。只有运行插件所需文件才列入 `package.json` 的 `files` 和审计脚本的安装包清单。
2. 先运行 `npm run test:unit`（无需游戏源码）；有本地原版源码时再运行 `npm run check` 和 `npm run test:adapter`，涉及 DSH 注册、打包或安装的改动再运行 `npm run test:dsh`。缺少源码时请留意跳过的测试数量。GitHub Actions 会按上面的四个任务自动重复这些检查。
3. 运行 `npm pack` 检查插件安装包。构建与打包无需下载原版游戏。不要将 `dist/`、压缩包、任何原版文件、截图、存档、指纹绑定或 DSH 配置加入 Git。
4. 用 `git diff --cached --check` 和 `git diff --cached` 检查实际提交内容。遵循 [README 的许可说明](./README.zh.md#许可)，只提交有权按项目许可分享的内容。
