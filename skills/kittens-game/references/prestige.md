# 跨周目与挑战

- 在 Science 查 perks 的跨周目效果、解锁、前置和领导力价格。比较保留领导力带来的生产与储存收益。burnParagon 会燃烧全部可用领导力，不能当作普通升级。turnHGOff 涉及持久效果。逐项交给玩家判断。
- 新档也可能处于钢铁意志。住房、部分太空设施或冷冻仓会改变该状态，核对 world.ironWill 及玩家目标。Challenges 的 active、pending 和 completions 分别表示进行中、待应用和完成次数。常规 challenge 按钮只切换待选状态，不能宣称已开始挑战。
- `challenge:apply` 应用当前整组选项并重置。`challenge:ironWill` 也会重置。Time 的 `reset:0` 进入新周目。先读 time.reset、已有进度、待选挑战、资源保留机制、冷冻仓及挑战限制。报告哪些进度可能失去，提交确认后停止。真正重置将撤销旧存档全部委托。
- reserves 可查看可见储备。在可领取时核对容量和挑战条件，reserve:claim 须玩家确认。任何情况下都不清档、导入、换档或代答游戏弹窗。
