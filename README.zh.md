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

新存档默认使用 DSH 的界面语言。切换语言会重新载入上次存档，请先**保存**，再打开 **选项 → 语言**，选好后点 **应用更改**。

如果自动下载失败，点「下载原版 ZIP」，再将 ZIP 拖入游戏面板，或点「选择 ZIP 文件」。插件会自动解压、校验、安装并启动游戏。切回面板时不会自动重试下载。

## Agent 委托

只要 **DSH 保持运行**，Agent 就能在你关闭游戏面板后继续照看村庄。

使用 Agent 委托功能会**消耗 token**。

1. 在游戏右下角点 **Agent → 新建**。
2. 在 **内容** 里写下想让 Agent 做的事，再选择 **执行方式**。
3. 点 **核对授权**，检查委托内容、时间和权限，再点 **确认授权并创建**。

[查看委托的操作范围、次数上限和确认规则](./docs/dsh-automation.md)

## 存档

插件支持原版游戏的进度，支持导入、导出和本地备份。

Supabase **云存档**，在顶栏用 GitHub 登录即可使用。

## 联网

插件会检查官网版本，默认同步公告。启用 HODL 时会匿名查询 [Gold API](https://gold-api.com/assets/gold) 的 XAU/USD 行情。

## 开发

见[开发与贡献指南](./CONTRIBUTING.md)。

## 许可

插件自有代码、文档和图标采用 [MIT 许可](./LICENSE)。本仓库和安装包不含 Kittens Game。游戏由 bloodrizer 和[贡献者](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors)开发，适用 [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt)。
