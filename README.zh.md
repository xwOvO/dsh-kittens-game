# dsh-kittens-game

[English](README.md) | 中文

非官方 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件，在对话页添加 [Kittens Game](https://kittensgame.com/) 标签。

## 安装

在 DSH 中打开「插件 → 添加插件 → 安装第三方插件」，输入包名或仓库地址，安装后启用。

- [npm](https://www.npmjs.com/package/dsh-kittens-game) 包名　`dsh-kittens-game`
- GitHub 地址　`https://github.com/xwOvO/dsh-kittens-game`

也可在创造模式下让 Agent 安装。

## 首次启动

打开 **kittens** 标签。插件会从[原版仓库](https://github.com/nuclear-unicorn/kittensgame)下载并校验游戏文件，缓存到本机后运行。

### 让 Agent 定时玩游戏

在游戏面板底部打开 **Agent 委托 → 新建委托**，写下游戏策略。例如「先保证猫咪能安全过冬，资源充足时再发展火箭科技。研究完成就停止」。选择单次时间或执行间隔，点 **核对授权**，检查原文和权限后点 **确认授权并创建**。

首次执行时，DSH 为委托创建独立的标准会话，后续复用。插件只在已授权的任务轮次加载[游戏 Skill](./skills/kittens-game/SKILL.md) 和三个游戏工具。模型读取策略原文和实时游戏状态，自主决定何时采集、建造、研究、分配空闲小猫、狩猎、精炼、合成或升级。策略中的偏好和限制由模型判断。单次执行一轮，每轮最多 20 次操作，周期委托累计最多 200 次操作。

普通对话不会加载游戏 Skill 或工具。插件不添加预设，手动创建的 DSH 任务无法启动游戏委托。策略保存在本地，执行时会进入任务会话并发给模型，请勿填写敏感信息。

请保持 DSH 运行。每次检查都可能消耗模型额度，操作次数上限不限制检查次数。可在 **Agent 委托** 查看进度或取消，在 DSH **自动化任务** 中暂停和恢复投递。该功能需要支持定时任务和按轮加载工具的 DSH，已在 0.4.0-rc.1 上验证。

## 存档

插件与网页版分别保存进度，支持导入、导出和本地备份。

使用**云存档**时，在顶栏用 GitHub 登录，点击「创建存档」。换设备后，用同一账号登录，点击「↓ 加载」即可。

## 联网

插件会检查官网版本，默认同步公告。启用 HODL 时会匿名查询 [Gold API](https://gold-api.com/assets/gold) 的 XAU/USD 行情，查询不携带存档。

## 开发

见[开发与贡献指南](./CONTRIBUTING.md)。

## 许可

插件自有代码、文档和图标采用 [MIT 许可](./LICENSE)。本仓库和安装包不含 Kittens Game。游戏由 bloodrizer 和[贡献者](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors)开发，适用 [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt)。
