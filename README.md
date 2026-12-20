# dsh-kittens-game

English | [中文](README.zh.md)

Play [Kittens Game](https://github.com/nuclear-unicorn/kittensgame) on the conversation page of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

This is an unofficial DSH plugin. It adds a **kittens** tab beside Conversation and Trajectory and renders a local Kittens Game interface in native React. It uses the original game's resources, buildings, calendar, and save logic. All conversations, workspaces, and windows in the same host share one game.

> **The game is not included with the plugin.** This repository and package do not contain Kittens Game, nor will they download it. Prepare your own copy of the original Web source that you have the right to use, and read the [License](#license) first.

## What it does

- **A game tab beside the conversation** — in the same row as Conversation and Trajectory. Press <kbd>&#96;</kbd> alone to switch back to the current conversation; chat drafts are kept.
- **Original three-column layout** — resources and quick crafting on the left, actions in the middle, calendar, log, and queue on the right. Supports 960 × 608 windows, Chinese and English, the DSH theme, and the original light theme.
- **Local saves** — import saves exported from the original game. A backup is kept before an import, reset, or engine update.
- **Keeps running when you switch away** — while the host is running, production and autosave continue when you switch back to the conversation or minimize the window. They pause while the computer sleeps or the host exits, and resume using the [original offline progress rules](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/js/time.js#L233-L312). New games start with offline progress disabled; enable and save it in Options → More options when needed.
- **Optional Agent proposals** — other trusted host plugins can read state and propose actions; an action runs once only after you confirm. No background operations happen by default.

## Before you start

- **Kittens Game Web source**, in a separate directory. The plugin runs code from the selected directory, so use only a trusted source.

## Installation

Choose one method:

- **Use DSH's add-plugin UI** — open Plugins → Add plugin → Install a third-party plugin, enter this repository's GitHub URL or the absolute path of a local plugin directory, and install and enable it when prompted.
- **Install in a Creator mode conversation** — start a new Creator mode conversation, send this repository URL or local plugin directory to the agent, and ask it to install. For example: `Please install this DSH plugin: <repository URL or local path>`.

## Saves and data

The original web page and the plugin keep progress separately. To continue from your original game, export its save, then import the text or file from the plugin's Options, check "Replace the plugin save after making a backup", and confirm. When exporting, you can also copy the text or download a file.

## Contributing

Architecture, the Agent proposal interface, the test matrix, and contribution rules are in [CONTRIBUTING.md](./CONTRIBUTING.md) (in Chinese).

## License

This is an unofficial project. It is not affiliated with, authorized by, or endorsed by the developers or rights holders of Kittens Game or DeepSeek Harness. The [MIT License](./LICENSE) covers only the plugin's own code, documentation, and icon. Keep the copyright notice and license text when redistributing. All rights in the game and other third-party works and trademarks belong to their respective owners.

Kittens Game was created by bloodrizer and its [contributors](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors); see its [website](https://kittensgame.com/) and the [original Kittens Game repository](https://github.com/nuclear-unicorn/kittensgame). The [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt) permits code modification for personal or educational purposes and prohibits making money from or creating derivative works of the game code; hosted translations must keep all its links. The `license.txt` of the version you use is authoritative.

This repository and package only provide the adapter layer and React interface. The user must obtain the game from a trusted source; the plugin reads and runs scripts from the directory you select on your machine. Do not include original source code, language files, assets, saves, or screenshots in commits, attachments, or packages, and do not use the local preview as a public game site. Before distributing the plugin publicly, we recommend confirming with the original rights holders the authorization for reproducing the interface and integrating the runtime.
