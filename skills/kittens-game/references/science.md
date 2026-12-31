# 科学与政策

- 用 catalog 的 tech 查名称，用 target 查 researched、unlocked、description、unlocksFrom 和 prices。隐藏的已研究项目也能查到。逆向寻找前置，优先解决仓容瓶颈，比较学者、图书馆、学院、天文台与科学加成。只把实际 researched 当成研究完成。
- 长期目标先核对玩家指定的终点。已解锁且仓容足够时，按 estimatedSeconds 找出最慢的原料。无净产时优先打通产线，exceedsCapacity 时先扩容。前置尚未研究时，选择当前已解锁且能推进目标的分支。等待自然增长即可满足的短缺无需反复查询。
- 示例目标为火箭学时，查 `tech:rocketry`。若蓝图不足，查 `craft:blueprint`、`craft:compedium`、`craft:manuscript`、`craft:parchment`。根据合成倍率反推所需次数，给合成和最终研究都留出科学。科技达标后是否继续发射取决于玩家策略。
- 查 policies 时阅读 excludes、requiredLeaderJob、excluded 和解锁。政策可能终局互斥，评估产业和挑战影响。部分要求领导岗位，第二座工坊或第一座工厂也可能封锁路线。须在面板确认。perks 与燃烧领导力另见 prestige。
