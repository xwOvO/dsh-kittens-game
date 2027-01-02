# Agent task guide

English | [中文](./dsh-automation.md)

Open **Agent → New** in the bottom-right corner of the game. Describe your goal and when to stop, choose a schedule, then review and authorize the task. The game names it automatically. Keep **DSH running** if you close the game panel.

## Choose a schedule

| Run | When the agent acts | Example instructions |
| --- | --- | --- |
| Run once | One turn at a specific time | Build one hut if there’s enough wood. |
| Repeat | At a set interval, such as every 15 minutes | Expand to 10 catnip fields. Keep at least 500 catnip in reserve. |
| Custom rule | On a DSH schedule using RRULE or cron | Check food supplies every 20 minutes, three times in total. |
| Resource condition | When any watched resource meets its condition | Hunt when catpower is full, craft beams when wood reaches 95% capacity, and praise the sun when faith is full. |

## Set resource conditions

Choose **Resource condition**. In **Content**, describe when to act and what to do for each resource. One task can monitor **1 to 8 resources** independently. For resources without a storage limit, specify an amount.

> Hunt when catpower is full and praise the sun when faith is full. Craft beams when wood reaches 95% capacity. Wait for wood to fall to 70% before watching again, and leave at least 10 minutes between batches.

On the first turn, the agent sets up the conditions. The task list shows each resource’s status. If several conditions trigger together, the agent checks each one again and acts only on those that still hold. By default, monitoring resumes when the condition clears.

Local monitoring uses no model credits. DSH also schedules a weekly backup check. Each time the agent wakes up, it may use credits.

## Set an end time or run count

Choose **Custom rule** and paste a two-line DSH rule. Edit the first line to set your start time. This example runs three times, 20 minutes apart, starting at 9 am in Shanghai.

```text
DTSTART;TZID=Asia/Shanghai:20270115T090000
RRULE:FREQ=MINUTELY;INTERVAL=20;COUNT=3
```

To end at 10 am in Shanghai that day, replace `COUNT=3` with `UNTIL=20270115T020000Z`. Use only one of these options. The task ends automatically. DSH handles missed runs, so the agent may run fewer times than scheduled.

## Actions and approvals

The agent can gather resources, assign jobs, build, research, craft, trade, develop religion and explore space. Bulk crafting or trading can use up your supplies. Specify how much to keep in reserve.

Selling buildings, spending rare resources, making sacrifices, editing the queue and resetting the game require **approval each time**. When a dot appears next to **Agent**, open the task list to review costs and risks. Requests expire within 10 minutes. The agent skips expired actions. You still handle the game’s own prompts.

Only tasks you authorize in the game can act on this save. Ordinary chats and tasks you create directly in DSH have no game access. The model receives your instructions and game state, so leave out sensitive information.

## Action limits and model usage

Each save supports up to **8 authorized tasks**. Each task can perform up to **20 actions per turn**. Tasks using **Repeat**, **Custom rule** or **Resource condition** have a lifetime limit of **200 actions** each.

The agent can check and perform several routine actions in one model call. For example, crafting a batch of beams counts as one action and sending all hunters counts as another. If costs or quantities change, completed actions stand and the agent must check the rest again.

Action limits do not cap model calls. Even checking the game state can use credits.

## Manage tasks

- Use **Agent → Edit** to change instructions, timing or resource conditions. Review the changes and save. Schedule changes for timed tasks also sync with DSH **Automations**.
- When you edit a resource task’s instructions, the agent sets up the conditions again. If the task is paused, setup waits until you resume it.
- You can pause, resume or delete tasks in either place. Editing or pausing clears pending approvals and keeps the action count. Resume a paused task manually after editing.
- Change instructions in the game. Editing the prompt in DSH, switching the target session or converting a one-time task to a recurring task in DSH revokes game access.

Resetting the game or switching saves ends all tasks for the current save. Exported saves and cloud saves include your game progress and exclude tasks and permissions.
