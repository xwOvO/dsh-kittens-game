# dsh-kittens-game

English | [中文](README.zh.md)

An unofficial [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that adds a [Kittens Game](https://kittensgame.com/) tab to the conversation page.

## Installation

In DSH, open **Plugins → Add plugin → Install a third-party plugin**. Enter the package name or repository URL, then enable the plugin once it’s installed.

- [npm](https://www.npmjs.com/package/dsh-kittens-game) package name — `dsh-kittens-game`
- GitHub URL — `https://github.com/xwOvO/dsh-kittens-game`

You can also ask an agent in Creator mode to install it.

## First launch

Open the **kittens** tab. The plugin downloads the game files from the [original repository](https://github.com/nuclear-unicorn/kittensgame), verifies them, and runs them from a local cache.

New games use the DSH interface language. To switch an existing game to English, save first (**保存**), then choose **选项 → 语言 → English → 应用更改**. Changing language reloads your last save.

If the download fails, select **Download original ZIP**. Drop the ZIP into the game panel or select **Choose ZIP file**. The plugin extracts and verifies the files, installs them, and starts the game. Returning to the panel won't restart the download.

## Agent tasks

As long as **DSH is running**, the agent can look after your village even with the game panel closed.

Agent tasks **consume tokens**.

1. Select **Agent → New** in the bottom-right corner of the game.
2. In **Content**, describe what you want the agent to do. Under **Run**, choose when it should act.
3. Select **Review permissions**. Check the instructions, timing and permissions, then select **Authorize and create**.

[See available actions, limits and approval rules](./docs/dsh-automation.en.md)

## Saves

You can continue your progress from the original game, import and export saves, and back them up locally.

To use **cloud saves** powered by Supabase, sign in with GitHub from the top bar.

## Network access

The plugin checks the official site for updates and syncs announcements by default. When HODL is enabled, it anonymously requests XAU/USD quotes from [Gold API](https://gold-api.com/assets/gold).

## Development

See the [development and contribution guide](./CONTRIBUTING.md) (in Chinese).

## License

The [MIT License](./LICENSE) covers the plugin's own code, documentation, and icons. Neither the repository nor the package includes Kittens Game, created by bloodrizer and [contributors](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors) under the [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt).
