# Supabase 云存档

一位维护者创建一个项目，使用同一份插件配置的玩家各自用 GitHub 登录。适合在多台电脑间手动接续进度。未配置、未登录时仍能玩和保存到本机。云存档与 KGNet 独立，第一次可以在插件的「选项」里导入原版导出文本，再创建云存档。

## 维护者一次性设置

1. 在 [Supabase](https://supabase.com/dashboard/new) 的 Free 组织新建专用项目。保存好数据库密码。打开项目的 **SQL Editor → New query**，粘贴并执行完整的 [supabase.sql](./supabase.sql)。脚本可以重复运行。保留 Data API 的 `public`，不要将 `kittens_private` 加入 Exposed schemas。脚本使用[行级安全](https://supabase.com/docs/guides/database/postgres/row-level-security)按账号隔离数据，通过[数据库函数](https://supabase.com/docs/guides/database/functions)处理版本冲突。
2. 打开 Supabase 的 **Authentication → Sign In / Providers → GitHub**，复制该项目显示的 Callback URL。打开 [GitHub 新建 OAuth App](https://github.com/settings/applications/new)，填写下表。创建后生成 Client secret，将 **Client ID 和 Client secret 只填进 Supabase 的 GitHub 提供商设置**，启用并保存。新玩家首次登录需要允许新账号注册。详见 [Supabase 的 GitHub 登录指南](https://supabase.com/docs/guides/auth/social-sign-in/auth-github)。
3. 在 Supabase 的 **Authentication → URL Configuration → Redirect URLs** 添加 `http://127.0.0.1:47821/kittens/*` 并保存。保留末尾星号，每次登录会生成一段随机路径。此处是[允许跳转的地址](https://supabase.com/docs/guides/auth/redirect-urls)，与 GitHub 的回调地址用途不同。
4. 在项目的 **Connect** 面板复制 Project URL，从 **Project Settings → API Keys** 复制 [Publishable key](https://supabase.com/docs/guides/api/api-keys)。将下面两项替换为真实值。URL 末尾不要加斜杠。

| GitHub OAuth App 字段 | 填写内容 |
| --- | --- |
| Application name | Kittens Plugin Cloud Saves 或其他可辨认的名称 |
| Homepage URL | https://github.com/xwOvO/dsh-kittens-game |
| Authorization callback URL | `https://<项目标识>.supabase.co/auth/v1/callback`，以 Supabase 显示的值为准 |

```json
{
  "url": "https://<项目标识>.supabase.co",
  "publishableKey": "sb_publishable_替换为控制台公开密钥"
}
```

**只填这两个公开值。** 数据库密码、GitHub Client secret、`sb_secret_…` 和 `service_role` 都不能写入插件、提交到仓库或发给他人。

- **只在自己的机器上使用**　把 JSON 保存到本机插件数据目录的 `supabase.json`。默认位置为 `~/.dsh/dsh-kittens-game/supabase.json`，设置了 `DSH_HOME` 时为 `<DSH_HOME>/dsh-kittens-game/supabase.json`。每台电脑使用同一项目的配置。重启 DSH 后生效。
- **给所有玩家预配置**　填写插件内的 [host/supabase.json](./host/supabase.json)，再打包安装。个人数据目录中的同名文件优先，用两个空字符串可在本机停用云端。插件更新时请保留项目地址，切换项目会看到另一套存档。
- **在源码目录预览**　运行 `npm run dev`，预览数据目录为 `.local/preview/`。在这里放 `supabase.json` 可单独测试。预览使用独立本地存档，接入同一项目并登录同一账号时会访问真实云端数据。

## 两台设备如何接续

1. 在电脑 A 顶栏点「登录」→「使用 GitHub 登录」。用运行 DSH 的同一台电脑打开授权页，五分钟内完成。如果浏览器没有自动打开，点击「继续 GitHub 授权」。授权成功后返回游戏。
2. 点「创建存档」，输入名称并确定。检查表中的存档名、日期和大小。登录和「同步云存档」仅获取列表，首次上传需要显式创建或保存。
3. 在电脑 B 用同一 GitHub 账号登录，点「同步云存档」，核对最新进度后点「↓ 加载」并确认。插件先校验、试载，将当前本地存档备份到数据目录的 `before-change.json`，再替换游戏。每次替换会更新这份备份，重要进度请另行导出。
4. 回到电脑 A 时先同步列表并加载最新进度。在两台设备上同时游玩时，过期的版本会被拒绝。遇到冲突，请先导出本地进度或另存到空槽，再选择接续哪一份。

## 存档规则

- 每个账号有 3 个槽，每槽保留最新 10 版，每版压缩后最多 2 MiB。点行尾的「..」改名、归档、取消归档或加载历史版本。归档保留版本并占用原槽。恢复历史版本只替换本地进度，需要手动点「↑ 保存」才能将它作为云端新版本。
- 创建、保存或加载最新版本后，可勾选每 15 分钟自动备份。只在本次宿主运行期间有效。切换当前槽、导入、重置、载入历史版本、归档当前槽、登出或备份失败会暂停自动备份。网络恢复后先同步核对，不会自动重发未确认的写入。
- 同一宿主的各对话共用本地存档、登录和备份设置。用 [PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow) 登录，令牌只保存在宿主工作线程内存中，重启后需重新登录。登录时仅临时监听本机 TCP 47821。超时请核对本机端口和两处回调地址。远程宿主与浏览器分处两台机器的情况不支持此登录方式。
- 上传的是压缩的游戏存档、存档名、游戏年份和日期。项目管理员有数据库访问权限，存档未做端到端加密。只连接可信项目。向他人分发前，请说明项目由谁管理并监控用量。开放注册的项目需要额外关注滥用风险。
- [Supabase Free](https://supabase.com/pricing) 每项目数据库额度为 500 MB，连续一周无活动可能暂停。需要时在控制台恢复项目。额度由项目内所有玩家共享，定期在「选项」中导出本地备份。
