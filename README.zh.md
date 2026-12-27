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

## 存档

插件与网页版分别保存进度，支持导入、导出和本地备份。

**云存档（可选）**　配置 Supabase 后，在顶栏用 GitHub 登录，点击「创建存档」或「↑ 保存」上传进度。换设备时，使用同一项目和账号登录，点击「同步云存档」刷新列表，再选「↓ 加载」。加载前会自动备份本地进度。

## 联网

插件会检查官网版本，默认同步公告。启用 HODL 时会匿名查询 [Gold API](https://gold-api.com/assets/gold) 的 XAU/USD 行情，查询不携带存档。

## 开发

见[开发与贡献指南](./CONTRIBUTING.md)。

## 许可

插件自有代码、文档和图标采用 [MIT 许可](./LICENSE)。本仓库和安装包不含 Kittens Game。游戏由 bloodrizer 和[贡献者](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors)开发，适用 [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt)。
