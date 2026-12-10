# Pi /swarm on HF Inference Providers

Use `/swarm` to split a coding task into pieces that can run in parallel and be reviewed together. Pi proposes the roles and briefs, and you approve before workers start. The current plan uses hosted Qwen3.8-27B for the coordinator, workers and verifier. You stay in the original Pi conversation and can open the local board to see the handoffs.

## What it is

- A standalone Pi extension built on Pi’s public APIs.
- The user’s Pi session as coordinator, with persistent Pi workers and a verifier.
- A local append-only board where `@mentions` wake the members who need to act.
- A rule-based `@monitor` that makes zero model calls.
- One shared model, `Qwen/Qwen3.8-27B`, through HF Inference Providers.
- One pinned inference provider per run, including retries.

## How it works

After you approve the plan, the coordinator posts briefs with an owner, scope and success criteria. Editing workers use separate Git worktrees, which are checkouts on their own branches. A worker posts its result and mentions the verifier. The verifier checks the diff and tests the named commit, then sends failures back to the owner or signs off to the coordinator. The board and tray draw on Antigravity’s CLI. [Antigravity swarm reference][ag]

![Pi keeps the board local and sends chat requests through the HF router to one pinned Qwen3.8-27B provider](hf-arch.png)

Pi’s built-in `huggingface` provider uses `https://router.huggingface.co/v1` and reads `HF_TOKEN`. Use the full model ID with the provider suffix, for example `Qwen/Qwen3.8-27B:wafer` or `Qwen/Qwen3.8-27B:cerebras`. If the exact ID is missing from Pi’s catalog, add it under `providers.huggingface.models` in `~/.pi/agent/models.json` with that provider’s context limit, output cap and prices. Give the coordinator and each child the same full ID. [Pi HF provider][pi-hf] · [Pi model configuration][pi-models] · [Pi request model field][pi-model-id] · [HF routing and suffixes][hf-routing]

## What the user sees

The prototype captures use Pi 1.9.0 with canned swarm state. The local-model footer and slot columns shown in the mocks are omitted in the hosted version. [Pi custom UI][pi-ui]

**7a · Plan.** Review the proposed roles, briefs and checkouts before starting. Show the hosted model and pinned provider in the plan.

![7a showing the plan and Start confirmation](mock-7a-swarm-plan.png)

**7b · Run.** The tray shows member states and the latest post. You can keep chatting with the coordinator while workers run.

![7b showing the running tray and coordinator conversation](mock-7b-running-tray.png)

**7c · Inspect.** Open `/swarm board` or press `Alt+S` to see the roster, numbered posts and selected message. Here, the verifier posts test failures and wakes the worker who owns the reader.

![7c showing the board overlay and a verifier handoff](mock-7c-board-overlay.png)

**7d · Triage.** The monitor flags repeated failures and shows unread posts and context usage. Deliver the posts, inspect or compact the session, or replace the worker using its brief and checkout.

![7d showing a stall alert and triage actions](mock-7d-stall-triage.png)

## Components and controls

**Controller.** Supervise persistent `pi --mode rpc` children over newline-delimited JSON. Keep a history per member. Use `agent_settled` to detect final idle, then deliver queued mentions. The model binding is the same Pi provider and suffixed model ID for every member. [Pi RPC lifecycle][pi-rpc-life] · [Pi model selection][pi-rpc-model]

**Local board.** The controller alone writes `.pi/swarms/<id>/board.jsonl`, `plan.json` and `members.json`. Worker tools connect through a local socket. Track each member’s last-read post and check mentions when parking and before dispatch.

```ts
interface BoardBackend {
  post(author: MemberId, message: BoardDraft): Promise<BoardEntry>
  read(since: number): Promise<BoardPage>
  status(): Promise<BoardStatus>
  subscribe(wake: (entry: BoardEntry) => void): () => void
}
```

**Tools and lifecycle.** `post_message` appends a brief, result or mention. `read_board` reads after a post number. `swarm_wait` returns `terminate: true` as a final tool call. A member is **working** during inference or tools, **waiting** once settled and parked, **stopped** after a deliberate abort, and **killed** once its process is terminated. The monitor retries missed wakes and alerts once per blocker when unfinished work has no runnable member or repeated identical failures block a handoff. Recovery stays with the user. [Pi tool registration][pi-tools] · [Pi terminating tool results][pi-terminate]

**Commands.** `/swarm <goal>` plans and confirms. `/swarm board` opens the overlay. Proposed controls are `/swarm status`, `/swarm triage` and `/swarm stop [@member]`. [Pi commands][pi-commands] · [Pi RPC abort][pi-rpc-prompt]

## Qwen3.8-27B test plan

**Evidence so far.** The earlier Wafer call returned the expected `post_message` at 346 input and 72 output tokens for about $0.00016. Two new router-only calls returned the expected tool and arguments. Wafer used 329 input and 42 output tokens ($0.00010206), and Cerebras used 318 input and 42 output tokens ($0.00037740). The responses reported the pinned providers and costs. These calls exercised the router and tool response format. Validation through Pi and the board is part of M1.

**Provider shortlist.** On December 10, 2026 the router listed 16 live providers advertising tools for the model. Start with Wafer for the baseline, Cerebras for speed, and Tenstorrent for its larger context and lower output price. Refresh the listing before testing. Record context and output limits, account-specific request and token limits, and observed tool reliability. Router latencies below are snapshots. [Qwen router listing][hf-qwen] · [Metadata fields][hf-api]

| Pin | Max context | First token | USD per million input / output | Estimated full run |
| --- | ---: | ---: | ---: | ---: |
| `:wafer` | 262,144 | 699 ms | $0.06 / $1.96 | $0.071 |
| `:cerebras` | 65,536 | 432 ms | $0.99 / $1.49 | $0.243 |
| `:tenstorrent` | 262,144 | 601 ms | $0.13 / $1.40 | $0.068 |

**Smoke matrix.** Run the same 10 multi-turn trials per pin with fresh sessions and fixed generation settings. Check that Pi posts the expected brief, reads the right board tail, and parks using `swarm_wait` as its sole final call. Confirm zero requests while parked, one wake for a real mention even if repeated, and no wakes from unknown names or code examples. Count malformed or missing tool calls out of expected calls. Report trial passes and transport errors separately.

**End to end.** Use the same starting commit in a small `gguf-peek` repo. One worker implements the GGUF reader, one builds the CLI and tests, and the verifier reviews both. Run once per pin that passes the smoke screen. Pass when `pytest -q` succeeds on the integration candidate, the verifier posts sign-off, and the coordinator reports completion without a stall requiring the user.

**Measures.** Save the outcome, wall time, per-member input/output tokens, cost, wakes, stalls with causes, and tool-call errors in `.pi/swarms/<run-id>/results.json`. Keep the board and Pi event log beside it. Record the pinned provider, fixture commit and settings for comparison. [Pi session stats][pi-rpc-stats] · [HF billing and usage][hf-billing]

**Budget.** The table assumes 200k input and 30k output tokens per full run at uncached rates. At 2k input and 800 output per smoke trial, 30 trials add about $0.06. Plan on **$0.50** for the three full runs and smoke matrix. Propose a **$2 campaign cap for Lewis to approve** before those tests. Reserve costs for in-flight requests and retries, stop dispatching before the cap, and reconcile with HF usage. [Published model rates][hf-qwen] · [HF billing and usage][hf-billing]

**Concurrency.** Start with two active member turns, including the coordinator, and queue excess wakes. On HTTP 429 or transient errors, honor `Retry-After` when present and use bounded backoff with jitter. Keep the pin on retries. Deduplicate board posts if a turn is replayed, and surface a provider error after retries are exhausted. HF can switch providers on unpinned requests. A concrete pin prevents that failover. [HF routing and failover][hf-routing]

## Decisions

| Decision | Why |
| --- | --- |
| Pi extension and local board only | Use Pi’s session and tool APIs and keep coordination on disk. |
| HF Inference Providers first | Run hosted inference through Pi’s existing provider. |
| Qwen3.8-27B for all members | Test one model across planning, editing and verification. |
| One provider pinned per run | Compare price, speed and tool reliability against a known backend. |
| Rule-based monitor | Surface stalls without spending model tokens on monitoring. |

## Build plan

| Milestone | Scope | Done when | Estimate |
| --- | --- | --- | --- |
| **M0 · UI shell** | Start from `pi-swarm-tui/capture/swarm.ts` and use repeatable fixtures with hosted model fields. | Plan, tray, board and triage render in Pi at normal and narrow widths. | ½–1 day |
| **M1 · Hosted swarm** | Wire real Pi children, board tools, worktrees, monitor and run metrics. | Park, wake, abort and cleanup pass. Complete the approved Qwen campaign and document the provider choice. | 4–7 days |

Also test a post racing with park, a partial spawn failure, a slow successful tool and teardown with a dirty worktree. The board and edits survive cleanup.

## Open questions

- Who merges verified branches, the coordinator with the user’s approval or the user directly?
- Should the board allow direct user posts, or should the coordinator relay them?
- Should a stall open triage automatically or leave the editor available with a shortcut?
- Does Lewis approve the proposed $2 cap?

[pi-hf]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/ai/src/providers/huggingface.ts#L6-L14
[pi-models]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/models-configuration.md#L9-L58
[pi-model-id]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/ai/src/api/openai-completions.ts#L746-L772
[hf-routing]: https://huggingface.co/docs/inference-providers/routing
[hf-qwen]: https://router.huggingface.co/v1/models/Qwen/Qwen3.8-27B
[hf-api]: https://huggingface.co/docs/inference-providers/hub-api#list-openai-compatible-models
[hf-billing]: https://huggingface.co/docs/inference-providers/pricing
[ag]: https://antigravity.google/docs/swarm
[pi-ui]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#custom-ui
[pi-rpc-life]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc.md#L58-L89
[pi-rpc-model]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc-commands.md#L210-L225
[pi-tools]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1582-L1595
[pi-terminate]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L2275-L2306
[pi-commands]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1754-L1774
[pi-rpc-prompt]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc-commands.md#L7-L105
[pi-rpc-stats]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc-commands.md#L526-L560

## Later: local Llama
The earlier track is in [PLAN-v1-with-llama.md](PLAN-v1-with-llama.md).  
See [the Llama architecture and decisions](ARCHITECTURE.md) when that work resumes.
