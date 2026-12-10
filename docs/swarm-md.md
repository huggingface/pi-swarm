# SWARM.md

SWARM.md is the prompt layer of a swarm. Its sections make up each member's prompt, the message that wakes a member, the run's keep-going, time-warning and final messages, and the descriptions of the board tools. The extension ships a default, [src/prompts/SWARM.md](../src/prompts/SWARM.md), adapted from the team's [aops-math prompt](https://github.com/huggingface/legion/blob/61db7a0e3ff286648971bf15ba2963336cb37978/experiments/aops-math/team.md) for coding work.

## Where it comes from

A project overrides the default the way it adds an AGENTS.md:

1. `$PI_SWARM_MD`: one or more files separated by `:`, laid over each other in order (the campaign harness uses it for A/B runs);
2. otherwise `.pi/SWARM.md`;
3. otherwise `SWARM.md` at the repository root.

The project's file is laid over the bundled one section by section. A section it leaves out keeps the default, and a section it leaves empty is switched off. `results.json` and `plan.json` record the files used and a hash of their text.

## Format

Each `## name` heading starts a section. Text before the first heading is a comment. Unknown sections, tools and placeholders are errors, so a typo fails when the swarm starts rather than silently.

| Section                                                      | Used for                                                                                                              |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `team`                                                       | Every member's prompt: who it is, the team, its workspace, the shared branch, and how the team works                  |
| `board`                                                      | Every member's prompt: how to use the board tools                                                                     |
| `role: coordinator`, `role: worker`, `role: verifier`        | The role's part of the prompt. The coordinator gets its prompt when the swarm starts                                  |
| `wake`                                                       | Sent with the post numbers each time a post wakes a member                                                            |
| `keep-going`                                                 | Sent to the coordinator when every member is parked and time is left (policy `keepGoing`)                             |
| `time-warning`                                               | Posted to everyone `warnMinutes` before a timed run ends (policy `timeLimitMinutes`)                                  |
| `final`                                                      | Posted to everyone when a timed run ends; members then get `finalMinutes` to land work                                |
| `solo`, `solo-keep-going`, `solo-time-warning`, `solo-final` | The solo baseline in `bench/race.ts`                                                                                  |
| `tool: post_message`, `tool: read_board`, `tool: swarm_wait` | The tool's description; optional `### snippet` (its line in the tool list) and `### guidelines` (one bullet per line) |

A member's prompt is `team`, `board` and its `role:` section, in that order, appended to Pi's system prompt. Tool sections apply to members' tools; the coordinator's tools keep their built-in text.

Placeholders, written `{{name}}`:

| Placeholder                          | Value                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `id`, `role`, `brief`                | The member, its role and its brief                                                             |
| `n`, `others`, `example`             | Team size (coordinator included), the other members as `@id (role)`, and one other member's id |
| `goal`                               | The swarm's goal                                                                               |
| `workspace`                          | Where the member works, generated from its workspace kind                                      |
| `branch`, `own_branch`               | The run's shared branch, and the member's own worktree branch                                  |
| `coordinator`, `verifier`, `workers` | Those members' ids (`workers` as `@a, @b`)                                                     |
| `minutes`                            | Minutes left, in `time-warning` and `solo-time-warning`                                        |

## Board rules

The board's limits live in the policy (`.pi/swarm.json`) next to the run's timing, so the same SWARM.md can be tried under different rules:

```json
{
	"board": { "maxLen": 4000, "minPostGapS": 5, "maxPosts": 40, "wake": ["mention", "thread", "channel"] },
	"timeLimitMinutes": 60,
	"warnMinutes": 10,
	"finalMinutes": 3,
	"keepGoing": true
}
```

`post_message` refuses a post over `maxLen`, a second post within `minPostGapS` seconds, or a post past `maxPosts`. It returns a tool error that says what to do, for example `Post not sent: wait 3s; the board allows one post every 5s per member.` `wake` sets who a post wakes: `mention` (the default) wakes the members it @mentions, `thread` also wakes everyone in the thread of the post it replies to (`ref`), and `channel` wakes every member.

## Measuring it

Loubna's aops-math runs found that tool presentation alone moved the score from 71 to 78: one runtime's board-tool descriptions left many agents silent. So `results.json` counts each member's posts and `read_board` calls and lists the members that never posted (`silent`). `bench/race.ts` takes `--swarm-md` (prompt variants) and `--tools-md` (a file with only tool sections) to A/B both. `bench/variants/` has a flat SwarmChat-style team prompt and bare tool descriptions to start from.
