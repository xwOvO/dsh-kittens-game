# 云存档

云存档是可选功能，使用 Supabase 存储、GitHub 登录。未配置时仍可使用本地存档。

- 如果插件已配置云存档，直接[登录和同步](#登录和同步)。
- 如果已有项目地址和公开密钥，先[配置插件](#配置插件)。
- 如果需要创建自己的 Supabase 项目，从[设置项目](#设置项目)开始。

## 登录和同步

1. 在插件顶栏点击「登录 → 使用 GitHub 登录」，在运行 DSH 的同一台设备上完成授权。
2. 首次上传时选择「创建存档」。更新已有存档时选择「保存」。
3. 换设备时，使用同一 Supabase 项目和 GitHub 账号，选择「同步云存档」，核对版本后选择「加载」。

**同步只刷新列表。** 加载会备份并替换本地进度。备份文件 `before-change.json` 只保留最近一次替换前的存档。遇到版本冲突，请先导出本地进度或另存到空槽，再刷新列表。

每个账号可用 3 个存档槽，每槽保留最近 10 个版本，每版压缩后最多 2 MiB。创建、保存或加载最新版本后，可开启每 15 分钟自动备份。重启 DSH 后需重新登录并开启自动备份。

## 配置插件

将项目的 URL 和 [Publishable key](https://supabase.com/docs/guides/api/api-keys) 写入 `supabase.json`。替换下面的示例值，URL 末尾不加斜杠。

```json
{
  "url": "https://your-project-ref.supabase.co",
  "publishableKey": "sb_publishable_your_public_key"
}
```

| 使用场景 | 文件位置 |
| --- | --- |
| 本机安装 | 用户主目录下的 `.dsh/dsh-kittens-game/supabase.json` |
| 已设置 `DSH_HOME` | `<DSH_HOME>/dsh-kittens-game/supabase.json` |
| 开发预览 | `.local/preview/supabase.json` |
| 打包时预配置 | [host/supabase.json](./host/supabase.json) |

本机配置优先于安装包配置。将两个值都设为空字符串可在本机停用云存档。修改后重启 DSH 或预览服务。

**只使用公开密钥。** 请勿将数据库密码、GitHub Client secret、`service_role` 或 `sb_secret_` 密钥写入插件。项目管理员可以读取云端存档，请只连接可信项目。

## 设置项目

每个 Supabase 项目只需配置一次。

1. 在 [Supabase](https://supabase.com/dashboard) 创建或选择项目，在 SQL Editor 中执行 [supabase.sql](./supabase.sql)。Data API 需开放 `public`，保持 `kittens_private` 未公开。
2. 在 Supabase 的 [GitHub 登录设置](https://supabase.com/docs/guides/auth/social-sign-in/auth-github)中复制 Callback URL。[创建 GitHub OAuth App](https://github.com/settings/applications/new)，名称和主页按自己的项目填写，回调地址使用刚复制的 URL。将 Client ID 和 Client secret 填回 Supabase，启用 GitHub 登录。
3. 在 Supabase 的 [Redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls) 中添加 `http://127.0.0.1:47821/kittens/*`。保留末尾的 `*`，以匹配每次登录生成的路径。
4. 复制项目 URL 和 Publishable key，按上面的说明配置插件。

登录超时时，请检查本机端口 `47821` 是否被占用。GitHub 回调指向 Supabase，Supabase 登录后的跳转指向本机。
