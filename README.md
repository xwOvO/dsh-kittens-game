# dsh-kittens-game

English | [中文](README.zh.md)

An unofficial [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) plugin that adds a [Kittens Game](https://kittensgame.com/) tab to the conversation page.

## Installation

In DSH, open **Plugins → Add plugin → Install a third-party plugin**. Enter either value and enable the plugin.

- [npm](https://www.npmjs.com/package/dsh-kittens-game) package — `dsh-kittens-game`
- GitHub URL — `https://github.com/xwOvO/dsh-kittens-game`

You can also ask an agent in Creator mode to install it.

## First launch

Open the **kittens** tab. The plugin downloads the game files from the [original repository](https://github.com/nuclear-unicorn/kittensgame), verifies them, and runs them from a local cache.

## Agent tasks

An agent can look after your village while you’re away. **Keep DSH running** even if you close the game panel.

1. Select **Agent → New** in the bottom-right corner of the game and give your task a name.
2. Under **Content**, describe what you want the agent to do. Choose a schedule under **Run**.
3. Select **Review permissions**. Check the instructions, timing and permissions, then select **Authorize and create**.

[See what the agent can do, action limits and approval rules](./docs/dsh-automation.md) (Chinese).

## Saves

The plugin and the web game keep separate saves. To move progress between matching versions, export from **Options** in one game and import the text or file in the other. Keep the local `current.json` and `before-change.json` files for plugin recovery.

Resources gathered, buildings constructed and research completed by an agent travel with your progress. Manual exports and cloud saves use the original web export format and exclude task instructions, schedule bindings and permissions. Importing a save or loading a cloud save ends the current tasks.

For **cloud saves**, sign in with GitHub from the toolbar and select **Create save**. On another device, sign in with the same account and select **↓ Load**.

## Network access

The plugin checks the official site for updates and syncs announcements by default. With HODL enabled, it requests XAU/USD quotes anonymously from [Gold API](https://gold-api.com/assets/gold) and uses the full quote as the price of one blackcoin in relics. These requests contain no save data.

## Development

See the [contributing guide](./CONTRIBUTING.md) (Chinese).

## License

The [MIT License](./LICENSE) covers the plugin's own code, documentation, and icons. Neither the repository nor the package includes Kittens Game, created by bloodrizer and [contributors](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors) under the [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt).
