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

### Schedule game tasks

Open **Agent tasks → New task** in the game footer. Describe your strategy, such as “Keep enough food for winter. Work toward Rocketry when supplies are stable. Stop once researched.” Choose a single time or a recurring interval. Select **Review permissions**, check your text and the scope, then select **Authorize and create**.

DSH creates a separate Standard session for each task on its first run. The plugin loads the [game Skill](./skills/kittens-game/SKILL.md) and three game tools only for verified task turns. The model reads your original strategy and live game state. It can read ten focused guides and decide how to manage production, jobs, construction, research, crafting, trade, religion and space. It can also inspect challenges, achievements, stats and the queue. A one-time task runs one turn. Each turn allows up to 20 actions. Recurring tasks stop after at most 200 actions.

**When a decision is needed**, open **Agent tasks** to review the action, cost and risks. Sales, stage changes, exclusive policies, leaving Iron Will, rare-resource spending, sacrifices, time skips, queue changes and resets require individual approval. Requests expire within ten minutes. Only the player can answer native game prompts. Declining blocks the action for this task. Resetting or replacing the save ends all tasks for that save. Recreate older tasks to opt into the expanded scope.

Each game turn has an isolated tool list. The model can only load the designated Skill and call three game tools. Shell, file, web, other skills, subagents, scheduling and approval tools are unavailable. The game tools cannot edit or wipe saves, change settings, access cloud accounts or run scripts.

Ordinary chats do not load the game Skill or tools. The plugin adds no preset. Manually created DSH schedules cannot authorize play. Strategies are stored locally and shared with the model in the task session at execution time. Keep sensitive information out of your strategy.

Pausing a schedule in DSH marks the game task as **Paused** and invalidates pending approvals. Resume to continue on the next delivery with the same strategy and remaining budget. Deleting the schedule revokes authorization and frees its slot. Cancelling under **Agent tasks** revokes authorization and pauses the matching DSH schedule. Re-enabling that schedule cannot restore a cancelled grant.

Keep DSH running. Each check may use model credits, even while waiting for resources. The action limit does not cap the number of checks. Scheduled play requires scheduling and per-turn tool support, tested on DSH 0.4.0-rc.1.

## Saves

The plugin and the web game keep separate saves. The plugin supports imports, exports, and local backups.

For **cloud saves**, sign in with GitHub from the toolbar and select **Create save**. On another device, sign in with the same account and select **↓ Load**.

## Network access

The plugin checks the official site for updates and syncs announcements by default. With HODL enabled, it requests XAU/USD quotes anonymously from [Gold API](https://gold-api.com/assets/gold). These requests contain no save data.

## Development

See the [contributing guide](./CONTRIBUTING.md) (Chinese).

## License

The [MIT License](./LICENSE) covers the plugin's own code, documentation, and icons. Neither the repository nor the package includes Kittens Game, created by bloodrizer and [contributors](https://github.com/nuclear-unicorn/kittensgame/graphs/contributors) under the [WET PAWS LICENSE](https://github.com/nuclear-unicorn/kittensgame/blob/d67497d5bf9306720825f9f255a687abbbdee59b/license.txt).
