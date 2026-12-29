# 工坊与材料链

- Workshop 的 upgrades、zebraUpgrades 是升级，craft 是材料合成。按 target 的 output 估算每次产出，合成次数向上取整。读 prices 判断真实消耗，给食物、燃料和其他项目留出缓冲。木材在工坊前可从 Bonfire 的 refine 获得。
- 从最终产物反推缺口，每一步都按当前合成倍率、库存与底线重算。科学、文化和毛皮可能同时卡住文书链。基础材料可以直接生产或交易，长期短缺时评估产能和升级。
- 机械化后先在 Village 分配工程师，再看 engineers.free、crafts 和 consumption。用配方 target 找 assignCraftLinks、unassignCraftLinks。分配会产生持续消耗，先少量试运行并验算净余量。activity 为 blocked 时检查缺料或容量。解除配方岗位不会自动改成其他村庄职业。
