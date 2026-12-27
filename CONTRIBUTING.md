# 开发与贡献

## 本地开发

准备 Node.js 和 npm。兼容版本见 [package.json](./package.json) 的 `engines`。在仓库根目录运行以下命令。

```sh
npm ci
npm run dev
```

打开 [本地预览](http://127.0.0.1:4321)。首次启动会下载并校验游戏文件。预览存档保存在 `.local/preview/`，与日常使用的 DSH 存档分开。

如需在 DSH 中调试，安装 DSH 后运行 `npm run dsh`。脚本会在独立的 Web 配置中安装打包后的插件。可用 `DSH_BIN` 指定 DSH 可执行文件。

## 项目结构

| 目录 | 职责 |
| --- | --- |
| `client/` | React 界面、主题和交互 |
| `engine/` | 加载原版引擎、生成界面数据、校验并执行操作 |
| `host/` | DSH 通信、后台运行、存档和网络请求 |
| `tests/`、`scripts/` | 自动化测试、构建和发布检查 |

游戏规则和存档格式由原版引擎负责。适配改动留在插件中，保持原版源码、类和原型不变。界面通过宿主请求数据和操作，网络请求与凭据由宿主处理。

其他插件可通过 `ctx.kittens.inspect(tab)` 读取状态，用 `ctx.kittens.propose(...)` 提议操作。只有用户确认后才会执行。云存档配置见 [CLOUD.md](./CLOUD.md)。

## 测试

| 命令 | 适用场景 |
| --- | --- |
| `npm run test:unit` | 构建客户端并运行单元测试，无需原版源码 |
| `npm run check` | 检查发布包并运行单元和引擎测试 |
| `npm run test:adapter` | 验证操作映射、原版一致性、界面、多窗口和性能 |
| `npm run test:dsh` | 在临时 DSH 环境中验证安装和运行 |

完整测试需要将 [CI 指定版本](./.github/workflows/ci.yml)的[原版源码](https://github.com/nuclear-unicorn/kittensgame)放在 `kittens/`，包括 `index.html` 和 `test/res/save.js`。自动下载的运行文件不含测试数据，缺少时部分用例会跳过。浏览器测试需要 Chrome 或 Edge，可用 `CHROME_PATH` 指定路径。

更新引擎时，同步检查 [上游版本和指纹](./host/upstream.js)、[语言文件](./engine/source.js)、CI 和 README 中的许可链接。用 `npm run source -- status kittens` 查看指纹，用 `npm run source -- check kittens` 验证适配。

## 提交与发布

- 说明改动目的、验证方法和未运行的测试。修复问题时请附复现步骤。
- 新增文件时更新 [.gitignore](./.gitignore) 和 [审计清单](./scripts/audit.mjs)。需要随包分发的文件还要加入 `package.json` 的 `files`。
- 运行 `git diff --cached --check` 并检查暂存内容。请勿提交原版文件、存档、截图、凭据或构建产物。详见[许可说明](./README.zh.md#许可)。
- 发布前同步更新 `package.json` 和 `package-lock.json` 的版本，运行 `npm pack` 核对内容。[发布工作流](./.github/workflows/publish.yml)默认只做预检，正式发布时由维护者关闭 `dry_run`。
