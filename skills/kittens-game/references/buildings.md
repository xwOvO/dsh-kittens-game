# 建造、开工和队列

- 在 Bonfire 查 buildings。主按钮增加一座当前阶段建筑。用 target 查开工数 on、总数 value、生产与消耗效果。activity 为 blocked 时先检查燃料、原料和能源。on/off 调整开工量，带 25 或 All 的侧键可能影响多台。带 checked 的侧键翻转现状，分别留意整组开关与自动化。
- 核对 world.energy 的 production、consumption 和 winter。先预估净电力，再启用耗电转换或扩张太空设施。污染和转换原料不足可能抵消扩建收益。停产有时比出售合适。
- sell 只出售一个单位，返还通常有损失。stageLinks 升降级可能清空原阶段全部数量和排队项。比较转换后重建成本、过冬能力和生产缺口，先提交一次确认。
- `tab:"Queue"` 查看容量、顺序和来源。再用同一页和 `queueSource:"buildings"` 等查可添加项目。add 加一个，remove 减一个，drop 删除一组，up/down 移一组。每次均需用户确认。队首难以负担可能拖慢后项目，成本随执行时状态变化，委托结束后队列仍可运行。不要用队列绕过拒绝、消耗限制或玩家要求。
- Bonfire 的 undo 只对应当前可撤销项，可能是玩家的操作。核对标签与玩家意图，交由玩家确认。无法用它保证回滚。
