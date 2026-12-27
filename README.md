# dsh-kittens-game

English | [中文](README.zh.md)

Play [Kittens Game](https://github.com/nuclear-unicorn/kittensgame) on the conversation page of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

This is an unofficial DSH plugin. It adds a **kittens** tab beside Conversation and Trajectory and renders a local Kittens Game interface in native React. It uses the original game's resources, buildings, calendar, and save logic.

> **After installation, just open the kittens tab.** Neither this repository nor the plugin package includes Kittens Game. Please read the [License](#license) first.

## What it does

- **A game tab beside the conversation** — in the same row as Conversation and Trajectory. Press <kbd>&#96;</kbd> on its own to return to the current conversation. Your draft stays intact.
- **Original three-column layout** — resources and quick crafting on the left, actions in the middle, calendar, log, and queue on the right. Supports small windows, Chinese and English, the DSH theme, and the original light theme.
- **Local saves** — import saves exported from the original game. A backup is kept before an import, reset, or engine update.
- **Optional cloud saves** — after [Supabase setup](./CLOUD.md), sign in with GitHub from the toolbar. Each account has three slots with ten versions each. Save and load manually or enable backups every 15 minutes.
- **Blackcoin market** — toggle HODL mode in Options → More. When enabled, the [Gold API](https://gold-api.com/assets/gold) spot gold price (XAU/USD) sets the relic cost of one blackcoin directly. Turn it off for the original simulated market. New games start with HODL on. Existing saves keep their setting.
- **Keeps running when you switch away** — while the host is running, production and autosave continue when you switch back to the conversation or minimize the window. They pause when the computer sleeps or the host exits. When you return, the [original offline progress rules](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/js/time.js#L233-L312) apply. Offline progress is off by default in new games. To turn it on, go to Options → More options, enable it, and save.
- **Optional Agent proposals** — other trusted host plugins can read the game state and suggest actions. Each action runs once, only after you confirm it. Background automation is off by default.

## Before you start

- **Kittens Game Web source** — verified game files are cached in the user data directory. The plugin downloads them from the original Kittens Game repository on first use. Because the plugin executes code from that directory, use only trusted sources.

## Installation

Choose either installation method.

- **Use DSH's Add plugin menu** — open Plugins → Add plugin → Install a third-party plugin. Enter this repository's GitHub URL or the absolute path to the local plugin directory, then follow the prompts to install and enable the plugin.
- **Install in Creator mode** — start a new Creator mode conversation and ask the agent to install the plugin using this repository's URL or the path to the local plugin directory. For example, send `Please install the DSH plugin at <repository URL or local path>.`

## Saves and data

The original web page and the plugin keep progress separately. To continue from your original game, export its save, then import the text or file from the plugin's Options, check "Replace the plugin save after making a backup", and confirm. When exporting, you can also copy the text or download a file.

**Watch for a price change when moving blackcoins between games.** Web HODL tracks Bitcoin and plugin HODL tracks gold. Importing preserves holdings and the saved quote. The first successful refresh can change the price substantially. Toggling HODL sells all blackcoins at the pre-switch price.

With HODL on, the game's own timer requests a quote from `api.gold-api.com` every five minutes at normal speed. Requests are anonymous and carry no save data or API key. If a request fails, the game keeps the last price or its built-in starting value. Turn HODL off and save to disable price requests.

Cloud saves are unconfigured by default. Signing in lists your saves. Creating or saving a slot uploads your progress to the configured Supabase project. Restoring creates a local backup first. Sign in and enable automatic backups again after restarting DSH. See the [setup guide in Chinese](./CLOUD.md).

## Contributing

Architecture, the Agent proposal interface, the test matrix, and contribution rules are in [CONTRIBUTING.md](./CONTRIBUTING.md) (in Chinese).

## License

The [MIT License](./LICENSE) covers only the plugin's own code, documentation, and icons. Keep the copyright notice and license text when redistributing. All rights in the game and other third-party works and trademarks belong to their respective owners.

Kittens Game was created by bloodrizer and the game's [contributors](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors). See the [official website](https://kittensgame.com/) and the [original Kittens Game repository](https://github.com/nuclear-unicorn/kittensgame). The [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt) permits code modification for personal or educational purposes and prohibits making money from or creating derivative works of the game code. Hosted translations must retain all original links. The `license.txt` of the version you use is authoritative.

This repository and package only provide the adapter layer and React interface. The plugin runs game scripts locally. Use only trusted sources you have the right to use. Do not include original source code, language files, assets, saves, or screenshots in commits, attachments, or packages, and do not use the local preview as a public game site. Before distributing the plugin publicly, we recommend confirming with the original rights holders the authorization for reproducing the interface and integrating the runtime.
