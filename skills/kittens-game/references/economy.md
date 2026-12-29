# 资源、人口与历法

- 资源条件委托可监测一种资源。以喵力 `manpower` 为例，`full` 跟随实时仓容，`percent` 配合 95 表示至少 95%，没有正容量时这两种条件都不会触发。数量条件按库存比较。条件不满足时直接结束本轮，游戏会在本地监测，勿用其他操作制造触发。

- 先看粮食净变化、住房、空闲人数和玩家给定的储备要求。`resources` 的 value 为现有量，max 为正时代表上限。每秒净变化约为 perTick × ticksPerSecond。灾变、季节、节庆、岗位或工厂开关都可能改变产速。年产、日产和随机事件不会准确反映在每 tick 数据中。用 `resource:"catnip"` 等查看来源、消耗和预计耗尽时间。
- 以 daysPerSeason、ticksPerDay 和剩余天数估算缺粮期。`village.winterCatnipPerTick` 是冬季估计。`catnipReserve` 是农业前的保守参考。新房带来新的食物需求，入冬前考虑最坏天气、刚入住的小猫和精炼木材所需的食物。净增为零且短缺时优先改变产线。
- Bonfire 里的 gather 可采集猫薄荷，refine 可精炼木材。先比较农田边际增产、第一间住房、伐木岗位和图书馆的收益。第一次建房可能结束钢铁意志，须交给玩家决定。
- observeTicks 为正时，在 Bonfire 检查 observe，事件会过期。特殊历法期间资源速率可能被隐藏。检查 world 的挑战、污染和冬季能源。
- 成就与统计分别查 Achievements、Stats 的 reports。只按可见行和实际达成状态报告。不能以调试开关、改变时钟或导入存档追求成就。
