# pi-swarm

A [Pi](https://github.com/earendil-works/pi) extension that splits a coding task across a coordinator, workers and a verifier who hand off work on a local board. Pi proposes the roles and briefs, you approve before anything starts, and you stay in your normal Pi conversation while the swarm runs. Every member uses the same hosted model, `Qwen/Qwen3.8-27B`, pinned to one HF Inference Provider.

The design is in [docs/PLAN.md](docs/PLAN.md).

> **Status: M0 UI shell.** `/swarm` and its four screens work in Pi, driven by fixture data. Nothing is spawned and no model is called by the extension yet. The controller, board and workers arrive in M1.

![The running tray above the editor](docs/screens/7b-running.png)

## Quickstart

Requires Node.js 22.19 or later and Pi 1.9.0 (`npm i -g @earendil-works/pi-coding-agent`).

```bash
git clone https://github.com/huggingface/pi-swarm.git
cd pi-swarm && npm install

# Try it for one session
pi -e /path/to/pi-swarm

# Or install it for every session
pi install /path/to/pi-swarm
```

To run on hosted Qwen3.8-27B, set `HF_TOKEN` and add the pinned model IDs to `~/.pi/agent/models.json`; [docs/models.example.json](docs/models.example.json) has entries for the `:wafer`, `:cerebras` and `:tenstorrent` pins. Then start Pi on one pin:

```bash
pi -e /path/to/pi-swarm --provider huggingface --model Qwen/Qwen3.8-27B:wafer
```

## Commands

| Command                                     | Does                                                                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `/swarm <goal>`                             | Shows the plan (members, workspaces, model, merge policy, cost) and asks to start, edit a brief or switch to a shared checkout |
| `/swarm board` or `alt+s`                   | Opens the board: roster, numbered posts and the selected message                                                               |
| `/swarm status`                             | Prints members, tokens and cost into the transcript                                                                            |
| `/swarm triage` or `alt+t`                  | Opens stall triage when the monitor has flagged a member                                                                       |
| `/swarm stop [@member]`                     | Stops the swarm, or one member; the board and worktrees are kept                                                               |
| `alt+w`                                     | Hides or shows the tray                                                                                                        |
| `/swarm demo <plan\|running\|board\|stall>` | Loads a fixture scene                                                                                                          |

In the board: `↑↓` select, `enter` expand, `f` follow, `p` filter by member, `tab` switch to the roster, `o` open a member, `n` nudge, `esc` back.

## Policy

Three product decisions are settings, so they are easy to change. Put overrides in `~/.pi/agent/swarm.json` or `.pi/swarm.json` (project wins):

```json
{
	"merge": "user",
	"userPosts": "via-coordinator",
	"stallTriage": "shortcut",
	"maxActiveTurns": 2,
	"budgetUsd": 2
}
```

- `merge`: `user` (the coordinator proposes, you merge) or `coordinator` (it merges after you approve).
- `userPosts`: `via-coordinator` (you talk to the coordinator, which relays) or `direct` (the board also lets you post).
- `stallTriage`: `shortcut` (an alert plus `alt+t`) or `auto-open`.
- `maxActiveTurns`: member turns in flight at once, coordinator included.
- `budgetUsd`: optional cost cap shown in the tray; M1 stops dispatching at it.

## Screens

| Plan                              | Board                               | Stall triage                          |
| --------------------------------- | ----------------------------------- | ------------------------------------- |
| ![Plan](docs/screens/7a-plan.png) | ![Board](docs/screens/7c-board.png) | ![Triage](docs/screens/7d-triage.png) |

These are real Pi 1.9.0 captures. `npm run capture` regenerates them: it runs Pi in a pseudo-terminal with a stub router standing in for `router.huggingface.co`, so it makes no network calls. It needs `node-pty`, `@xterm/headless` and `playwright-core` installed where you run it (`npm i --no-save node-pty @xterm/headless playwright-core`) and a Chromium (`CHROMIUM_PATH` or `PLAYWRIGHT_BROWSERS_PATH`).

## Development

```bash
npm run lint       # biome
npm run typecheck  # tsc
npm test           # vitest, including a load check in real Pi (RPC mode, no model calls)
```

Source layout: `src/index.ts` registers the command, shortcuts and renderers; `src/ui/` holds the screens as pure functions of a `SwarmSnapshot`; `src/source.ts` is the seam where the M1 controller replaces the fixtures in `src/fixtures/`; `src/policy.ts` holds the settings above.
