# Pi /swarm

Use `/swarm` to split a coding task into parallel work that can be reviewed together. Pi proposes who does what, and you approve the plan before workers start. Stay in your original conversation and open the board to see each brief, handoff and verdict.

## What it is

- A standalone Pi extension built on Pi’s public APIs.
- Your Pi session as coordinator, with a persistent Pi process for each worker and verifier.
- A local append-only board where `@mentions` wake the members who need to act.
- A rule-based `@monitor` that makes zero model calls.
- One model for the whole swarm, from any configured Pi provider that supports its tools.
- An optional Llama adapter later, with one fixed inference slot per member.

## How it works

Each brief names an owner, scope and what counts as done. After approval, the controller starts workers, gives editors separate Git worktrees (checkouts on their own branches), and posts the briefs. A worker posts a result and mentions the verifier, who reviews and tests the named commit in an isolated checkout. The verifier sends failures back to the owner or a verdict to the coordinator, who reports the outcome. The shared briefs, mentions, tray and board draw on Antigravity’s CLI. [Antigravity swarm reference][ag]

![Architecture showing Pi’s controller, local board and optional Llama slot adapter](arch.png)

## What the user sees

The prototype used Pi 1.9.0 commands, widgets and overlays with a stub server. The swarm behavior and local metrics are illustrative. [Pi commands][pi-commands] · [Pi custom UI][pi-ui]

**7a · Plan.** Review the proposed roles, briefs and checkouts before starting. The capacity figures are for the later Llama adapter.

![7a showing the plan and Start confirmation](mock-7a-swarm-plan.png)

**7b · Run.** The tray shows member states and the latest post. You can keep chatting with the coordinator, which relays your request to print sizes in GiB.

![7b showing the running tray and coordinator conversation](mock-7b-running-tray.png)

**7c · Inspect.** Open `/swarm board` or press `Alt+S` to see the roster, numbered posts and selected message. Here, the verifier posts test failures and wakes the worker who owns the reader.

![7c showing the board overlay and a verifier handoff](mock-7c-board-overlay.png)

**7d · Triage.** The monitor flags a worker repeating a failed test with unread posts and a nearly full context window. Deliver the posts, inspect or compact the session, or replace the worker using its brief and checkout.

![7d showing a stall alert and the triage actions](mock-7d-stall-triage.png)

## Components and interfaces

- **Controller and RPC driver.** Supervise persistent `pi --mode rpc` children over newline-delimited JSON. Each has its own conversation. Track final idle using `agent_settled` and count usage from completed runs. [Pi RPC lifecycle][pi-rpc-life] · [Pi usage accounting][pi-usage]
- **Local board.** The controller alone writes `.pi/swarms/<id>/board.jsonl`, `plan.json` and `members.json`. Worker tools connect through a local socket. Record each member’s last-read post number and check for mentions when parking and before dispatch to avoid missed wakes.
- **Engine.** Pi handles model requests and credentials. The Llama adapter reads slot capacity from the already loaded model at `localhost:9931`. Configure Pi’s OpenAI-compatible provider with each member’s `id_slot`, context cap and `cache_prompt: true` so it can reuse matching prompt tokens. Route swarm requests with `autoload=false`. If another client takes a slot, show “slot busy” and let the server queue the request. [Llama-macOS port][mac-port] · [Pi request fields][pi-sampling] · [llama.cpp request parameters][ll-request] · [Router controls][ll-router] · [Slot fields][ll-slot-fields] · [Server queue][ll-defer]

```ts
interface BoardBackend {
  post(author: MemberId, message: BoardDraft): Promise<BoardEntry>
  read(since: number): Promise<BoardPage>
  status(): Promise<BoardStatus>
  subscribe(wake: (entry: BoardEntry) => void): () => void
}

interface EngineBackend {
  admit(plan: SwarmPlan, signal: AbortSignal): Promise<Admission>
  sample?(admission: ActiveAdmission, signal: AbortSignal): Promise<EngineSample>
}
```

Admission returns the members’ model and slot assignments, or explains why the plan cannot run. The controller owns the RPC driver.

**Board tools.** `post_message` appends a brief, result or mention. `read_board` fetches posts after a sequence number. `swarm_wait` returns promptly as the final tool call. The member parks once Pi settles and uses zero inference while waiting. [Pi tool registration][pi-tools] · [Pi terminating tool results][pi-terminate]

**Commands.** `/swarm <goal>` plans and confirms. `/swarm board` opens the overlay. Proposed controls are `/swarm status`, `/swarm triage`, and `/swarm stop [@member]` to stop one member or the swarm. [Pi RPC prompt and abort commands][pi-rpc-prompt]

**Lifecycle.** **Working** covers model calls and tools. **Waiting** keeps the session ready for a mention. **Stopped** follows a deliberate abort. **Killed** requires a replacement process. Ordinary mentions to working members queue until settlement.

**Stall rules.** Recheck unread mentions and retry a missed wake. Alert once per blocker when unfinished work has no runnable member or repeated identical failures block a handoff. Show unread nudges and context usage as evidence. Give the user the choice of recovery action.

## Decisions

| Decision | Why |
| --- | --- |
| Pi extension, local board only | Pi owns the session and tools. The project keeps an inspectable record without running a board service. |
| One model and separate Pi histories | One provider choice per swarm. Each member keeps its own brief and context. |
| Local Llama uses one fixed slot per member, including the coordinator | Stable slots can reuse cached prompt tokens. Assume exclusive use without locks or reservations. Other traffic can race admission and replace the cache. |
| Require an already loaded model | Llama owns loading and eviction. If unavailable, say `load <model> in Llama first`. |
| The user chooses how to fit | Offer fewer workers, less context per member or cancel. Apply only the approved change. |
| Llama controls idle sleep | `/slots` can reset the timer or wake the model. Pause it while all members wait, use `/props` or `/metrics` with `autoload=false` as needed, and resume after a real request wakes the model. [Sleep docs][ll-sleep] · [Slots handler][ll-slots-handler] · [Idle timer][ll-idle-reset] · [Wake behavior][ll-wake-wait] |

## Build plan

Estimates are engineering time for one developer.

| Milestone | Scope | Done when | Rough size |
| --- | --- | --- | --- |
| **M0 · Prototype** | Use `pi-swarm-tui/capture/swarm.ts` as the UI starting point. Keep canned state for repeatable captures. | Plan, running tray, board and triage render on current Pi at normal and narrow widths. | ½–1 day |
| **M1 · Provider-neutral v1** | Connect the UI to real Pi children, local persistence, worktrees and the monitor. | Two workers and a verifier complete a small repo task on each of two configured providers, one provider per run. Park, wake, cancel and cleanup pass. | 4–7 days |
| **M2 · Llama slots** | Add loaded-model checks, plan fit, slot bindings and idle-safe telemetry. | A Mac smoke test confirms fixed-slot reuse, busy-slot queuing, plan rejection and cold wake. | 2–4 days |
| **Later · A second board client** | Consider a local MCP adapter, a standard way for another client to call the board tools. | A second client can read and post through the same single writer. | 2–4 days for board tools only |

Out of scope for this plan are Pi core changes, msgboard or remote boards, mixed models, slot reservations or resizing, automatic model loading or eviction, a replay graph, and Llama Chat or Llama-macOS UI work.

## Risks and tests

| Risk | Test |
| --- | --- |
| Missed or duplicate wakes and noisy stall alerts | Race a post against park and abort. Confirm one wake for a real mention and zero inference while waiting. Replay a tool loop and a slow successful command. |
| Slot ID or cache reuse fails on the installed Llama build | Alternate two members on one model and compare cached prefixes in their assigned slots. Occupy a slot with another client, then exercise cancellation and restart. |
| Idle polling hides the reload cost | Run the same swarm with Llama sleep off and on. Confirm the cold run slept and freed model and cache memory. Measure board wake to first token for reload plus prompt processing. |
| Context or memory runs out | Test near-limit briefs, tool output and generation against reported slot capacity. Verify the selector choices and measure the fixed preset on a Mac. |
| Failed spawn or stop leaves workers or worktrees behind | Fail partway through startup and then stop a run with edited files. Confirm children exit, clean worktrees can be removed, and dirty work plus the board survive. |

## Open questions

- Who integrates verified branches in v1, the coordinator with the user’s approval or the user directly?
- Should v1 allow direct user posts from the board, or route user instructions through the coordinator?
- Should a stall open triage automatically or leave the editor available and show a shortcut?

[ag]: https://antigravity.google/docs/swarm
[pi-ui]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#custom-ui
[ll-router]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L2199-L2256
[pi-commands]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1754-L1774
[pi-rpc-life]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc.md#L58-L89
[pi-usage]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1701-L1716
[mac-port]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/Server/LlamaServer.swift#L34-L41
[pi-sampling]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/ai/src/api/openai-completions.ts#L919-L928
[ll-request]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L600-L613
[ll-slot-fields]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L842-L875
[ll-defer]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L3035-L3057
[pi-tools]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1582-L1595
[pi-terminate]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L2275-L2306
[pi-rpc-prompt]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc-commands.md#L7-L105
[ll-sleep]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L2611-L2623
[ll-slots-handler]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L5824-L5863
[ll-idle-reset]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-queue.cpp#L24-L47
[ll-wake-wait]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-queue.cpp#L115-L129
