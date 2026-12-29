---
name: kittens-game
description: Kittens Game 游戏委托。玩家要求发展科技、收菜、定时建设或查询存档时读取。委托自带 DSH 调度。
---

# Kittens Game

只用 kittens_inspect、kittens_act、kittens_goal。不索取或读取密钥、环境变量或登录凭据。简短报告实际结果。询问状态或攻略只查询。操作前查实时存档，不猜 ID。

## 玩家目标

- 科技用 tech: 前缀。历法 calendar，农业 agriculture，火箭学 rocketry。并行查询 kittens_inspect 的 target 和 kittens_goal 的 list。已研究或已有委托时报告即可。若已能直接研究则用 kittens_act 单次确认。
- 需要生产或前置研究时用 kittens_goal 创建一个持续委托。如 {"operation":"create","target":"tech:rocketry","support":"research","everyMinutes":5,"maxActions":1000}。初期可每 5 分钟检查一次，长周期生产降低频率。每次唤醒都可能付费，操作限额不限制模型用量。遵守玩家指定的间隔、保留量和限额。若只允许指定动作，用 allow 列出最多 24 个辅助 ID，省略 support。
- 定时建设或研究传 at，含日期、秒和时区，只尝试一次。剧院 buildings:amphitheatre 的 stage 为 0。收菜用 gather 和绝对库存 targetValue。持续任务可设 watch 提前唤醒。
- 创建时插件请求批准并安排 DSH 投递。拒绝后停止。说明下次检查时间和取消方法，结束本轮。不要另建任务。

## 定时投递

- 每次查询和操作都带投递的 goalId。先查 kittens_inspect。停用、暂停或有待确认事项就结束。只用 choices 中 enabled 且 permitted、无 blocked 的动作。已有报价可直接用，缺少时再查精确 target。目标可查不代表按钮已开放。
- 用刚得到的 snapshot 和 id 执行 kittens_act。快照只能写一次。返回的 next 已经是同页的新检查结果，继续操作用 next.snapshot 和 next.choices，避免重复查询。采集 gather 可传 count，研究辅助委托还可批量 refine 和 craft:*。按缺口选批量，每轮最多 20 次。一次性任务到点即使条件不足也调用一次，核对返回值。
- count 是实际次数，after 是总量，goal.round.counts 是本轮累计次数。以刚写入的结果为准，达标或 goal.round.remaining 为零立即结束。失败先核对，避免重复消费。
- 看 missing、estimatedSeconds、exceedsCapacity 和解锁关系 unlocksFrom。缺仓容先扩容。等生产或等入住时立即结束本轮，不轮询、不查远期项目拖时间。确实无法在授权内推进时取消并说明原因。

## 生产

- 初期采集、建田 buildings:field。有稳定猫薄荷产出后按 buildings:hut 缺口精炼木材。篝火用 refine，工坊开放后才有 craft:wood。留冬粮 village.catnipReserve，及时建小屋。village.free 是空闲小猫数，安排 job:woodcutter 持续产木，留一只在建 buildings:library 后安排 job:scholar 产科学。先研究历法。
- 按资源瓶颈发展采矿、工坊、学院等。猎人产喵力，village:huntBtn 狩猎一次。从毛皮到蓝图依次查 craft:parchment、craft:manuscript、craft:compedium、craft:blueprint。合成也消耗科学。研究以目标 researched 和委托 completed 为准。
