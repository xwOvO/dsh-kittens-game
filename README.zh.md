# dsh-kittens-game

[English](README.md) | 中文

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的对话页里玩 [Kittens Game](https://github.com/nuclear-unicorn/kittensgame)。

这是一个非官方 DSH 插件。它在「对话」「轨迹」旁加一个 **kittens** 标签，用原生 React 重画本机 Kittens Game 的界面，沿用原版的资源、建造、日历和存档逻辑。

> **安装后直接打开 kittens 标签即可。** 本仓库和安装包不含 Kittens Game。请先读 [许可说明](#许可)。

## 能做什么

- **一个对话旁的游戏标签**　与「对话」「轨迹」同一排。单按 <kbd>&#96;</kbd> 切回当前对话，聊天草稿会保留。
- **原版三栏布局**　左侧资源和快捷合成，中间操作，右侧日历、日志和队列。支持小窗口、中英文、DSH 主题和原版浅色。
- **本地存档**　可导入原版导出的存档。导入、重置和更新引擎前都会保留备份。
- **可选云存档**　[配置 Supabase](./CLOUD.md) 后，从顶栏用 GitHub 登录。每个账号可用 3 个存档槽，每槽保留最近 10 版。可手动保存、加载，或开启每 15 分钟自动备份。
- **本地黑币行情**　固定使用原版模拟价格，不访问联网汇率。已有或导入的存档开启 HODL 时，按原版切换选项的规则以旧价卖出黑币，再改用本地行情。
- **切走也继续**　宿主仍在运行时，切回对话或最小化，生产和自动保存照常进行。电脑休眠或宿主退出期间会停下，恢复时沿用[原版离线进度规则](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/js/time.js#L233-L312)。新局默认关闭离线进度，需要时在「选项 → 更多选项」中启用并保存。
- **可选的 Agent 提议**　其他受信任的宿主插件可以读取状态、建议操作；只有你确认后才会执行一次，默认没有后台自动操作。

## 开始之前

- **Kittens Game Web 源码**　校验后的游戏文件缓存在用户数据目录中。由插件首次使用时从 Kittens Game 原仓库下载。插件会执行该目录中的代码，请只使用可信来源。

## 安装

任选一种方式：

- **用 DSH 的添加插件功能**　打开「插件」→「添加插件」→「安装第三方插件」，填入本仓库的 GitHub 地址或本机插件目录的绝对路径，按提示安装并启用。
- **用创造模式安装**　新建一个创造模式会话，把本仓库地址或本机插件目录发给 Agent，让它安装。例如发送：`请安装这个 DSH 插件：<仓库地址或本地路径>`。

## 存档与数据

原版网页和插件各自保存进度。想继续原版的进度，在原版导出存档，再到插件的「选项」中导入文本或文件，勾选「备份并替换插件当前存档」后确认。导出时也可复制文本或下载文件。

云存档默认未配置。登录仅获取列表，创建或保存时才上传到所配置的 Supabase 项目。加载前会备份本地进度。宿主重启后需要重新登录和启用自动备份。详见[配置与跨设备接续指南](./CLOUD.md)。

## 参与开发

架构、Agent 提议接口、测试矩阵和提交规范见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 许可

[MIT 许可](./LICENSE) 仅适用于插件自有代码、文档和图标。再分发时须保留版权声明和许可文本。游戏及其他第三方作品、商标的权利归相应权利人所有。

Kittens Game 由 bloodrizer 和[贡献者](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors)开发（[官网](https://kittensgame.com/)）（[原仓库 Kittens Game](https://github.com/nuclear-unicorn/kittensgame)）。[WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt)，允许为个人或教育目的修改代码，禁止使用游戏代码牟利或创作衍生作品，托管翻译版须保留全部链接。请以所用版本的 `license.txt` 为准。

仓库和安装包仅提供适配层和 React 界面。插件会在本机执行游戏脚本，请只使用可信且有权使用的源码。请勿将原版源码、语言包、素材、存档或截图加入提交、附件或发布包，也勿将本地预览用作公共游戏站点。公开分发插件前，建议向原作权利人确认界面复现和运行时集成的授权范围。
