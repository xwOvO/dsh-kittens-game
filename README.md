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

### Ask the agent to play

In supported Standard or PTC sessions, try “Kittens Game, research Calendar” or “In Kittens Game, build one Amphitheatre at 8 pm”. Game tools appear only on matching turns. If DSH misses a request, start a new conversation with the **Kittens Game** preset.

Once approved, scheduled actions use the shared save and return to the original conversation. Keep DSH running. Each wake-up may incur model costs. Check progress or cancel under **Agent tasks** in the game footer.

## Saves

The plugin and the web game keep separate saves. The plugin supports imports, exports, and local backups.

For **cloud saves**, sign in with GitHub from the toolbar and select **Create save**. On another device, sign in with the same account and select **↓ Load**.

## Network access

The plugin checks the official site for updates and syncs announcements by default. With HODL enabled, it requests XAU/USD quotes anonymously from [Gold API](https://gold-api.com/assets/gold). These requests contain no save data.

## Development

See the [contributing guide](./CONTRIBUTING.md) (Chinese).

## License

The [MIT License](./LICENSE) covers the plugin's own code, documentation, and icons. Neither the repository nor the package includes Kittens Game, created by bloodrizer and [contributors](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors) under the [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt).
