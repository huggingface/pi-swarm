# Pi /swarm with optional local Llama

- Ship a Pi extension that coordinates persistent Pi workers and a verifier through a local append-only board.
- Use Pi’s configured providers in v1. Put model selection and capacity behind a small `EngineBackend` interface.
- For local inference, use one model on Llama-macOS’s existing router and assign one stable slot to each member, including the coordinator.
- Check the already loaded preset against the plan. Keep slot bindings while members wait and let Llama manage idle sleep.
- Keep board tools native to Pi first. Add a stdio MCP adapter when a non-Pi client needs to join.

![Pi swarm architecture with an optional Llama backend](pi-swarm-llama-arch.png)

## Components and interfaces

**Controller.** The user’s Pi session runs the coordinator and owns the swarm. The extension registers `/swarm` and the three board tools. The controller validates the plan, supervises one persistent `pi --mode rpc` process per worker or verifier, and creates worktrees only for workers that need to edit. Each member keeps its own Pi conversation. Use a separate session directory per worker and pass the board channel and member identity explicitly so the worktree never determines which board a worker uses. Load the worker tools explicitly with `-e` and give the extension a worker entry point that cannot start a nested swarm. [Pi extension registration][pi-extension] · [Pi CLI flags][pi-cli] · [Pi RPC startup][pi-rpc]

**Board.** The controller owns a single `BoardBackend` and is the only writer to `.pi/swarms/<id>/board.jsonl`, `members.json` and `plan.json`. Host a small request/reply interface on a Unix domain socket in a private runtime directory. Child extensions forward tool calls over that socket. An in-process event wakes the controller after the append, and the controller delivers the mention to the right Pi session. The append log carries stable sequence numbers and per-member read cursors. Check for unseen addressed messages when parking and again before dispatch, so a post racing with park is still delivered. Wake prompts can reference the append sequence and let the member fetch the new tail with `read_board`.

**Waiting.** `swarm_wait` records a park request and returns promptly. Make it a standalone final tool call with `terminate: true`. Pi skips the automatic follow-up when every result in the batch is terminating. Transition to **waiting** only at `agent_settled`, and handle a mixed tool batch as still **working** until the run settles. A matching mention then starts a new prompt on the same process. The watchdog checks cursors and process/run state with ordinary timers and sends only a real, missed wake. It makes zero model calls. Disable Pi cache warming for swarm execution where supported so the waiting state makes zero inference requests. [Pi tool termination][pi-terminate] · [Pi settled event][pi-settled] · [Pi cache warming][pi-warm]

**Engine.** Keep the Pi RPC driver outside the backend. An ordinary provider backend binds the requested Pi models and respects the configured worker limit. A later Llama backend resolves one local model, validates capacity, and adds a fixed slot to each binding. Both return the same Pi-facing bindings. Pi still runs the agent loop, sends completions, executes tools, and handles authentication. The backend has no chat or streaming API.

```ts
type ModelRef = { provider: string; modelId: string }
type MemberBinding = {
  memberId: string
  model: ModelRef
  contextWindow?: number
  maxOutputTokens?: number
  slotId?: number
}

interface BoardBackend {
  post(author: MemberId, message: BoardDraft): Promise<BoardEntry>
  read(since: number): Promise<BoardPage>
  status(): Promise<BoardStatus>
  subscribe(wake: (entry: BoardEntry) => void): () => void
}

type Admission =
  | {
      ok: true
      members: readonly MemberBinding[]
      release(): Promise<void>
    }
  | {
      ok: false
      reason: "capacity" | "unavailable"
      availableMembers?: number
      detail: string
    }

interface EngineBackend {
  admit(plan: SwarmPlan, signal: AbortSignal): Promise<Admission>
  sample?(admission: Extract<Admission, { ok: true }>,
          signal: AbortSignal): Promise<EngineSample>
}
```

`SwarmPlan` includes the coordinator, requested roles and context per member. On a partial spawn failure, abort and reap the started children and clear the bindings. `release()` clears local state and stops polling. Repeat calls are safe. Re-admit after a controller restart because saved slot IDs could now point at a different server process.

## Local Llama sequence

1. **Plan.** Turn `/swarm <goal>` into roles, briefs, minimum context and the selected Llama preset. Count the coordinator and verifier if they will run inference. Start with a deterministic role template. If the coordinator drafts the plan using the local model, admit its slot before that first call and validate the whole plan before spawning workers.
2. **Admit.** Check `GET /models` for an already loaded model and its measured preset. If it is unavailable, stop with `load <model> in Llama first`. Read slot IDs, occupancy and `n_ctx` from `/slots?model=<id>&autoload=false`. If the plan exceeds capacity, the plan selector offers fewer workers, less context per member or cancel. Recheck the option the user picks. Use `autoload=false` on swarm requests, including chat, so an eviction race cannot start an unloaded model. Llama owns loading and eviction. [Router query and load behavior][ll-router] · [Router autoload check][ll-autoload] · [Chat routing][ll-autoload-post] · [Slots endpoint][ll-slots] · [Slot fields][ll-slot-fields]
3. **Spawn and bind.** Save the accepted plan and start the RPC children. Wait for each child to acknowledge its model before sending a brief. Use the existing Pi session for the coordinator and set its model with `pi.setModel()`. Register a swarm-only local Pi provider with `openai-completions`, the router’s `/v1` base URL and the exact router model ID. Set Pi’s `contextWindow` to the chosen context capped by the admitted slot size, and `maxTokens` to the output budget. Register the model separately in each Pi process with `samplingParams: { id_slot: binding.slotId, cache_prompt: true }`. Pi merges these fields into each chat request. Validate the binding because llama.cpp can wrap out-of-range IDs. Pause on a detected eviction, restart or unexpected model switch. Restore the coordinator’s prior model when the run ends. [Pi model switch][pi-set-model] · [Provider registration][pi-provider] · [Registered model fields][pi-composer] · [OpenAI request merge][pi-sampling] · [Chat parameter forwarding][ll-chat-parser] · [Slot selection][ll-slot-selection]
4. **Wake.** Append role briefs and `@mention` the members ready to act. Send `prompt` only to a settled member. Normal messages for a busy member stay on the board until it settles. Use RPC `steer` for an explicit mid-run change and `follow_up` for explicitly queued work at the next boundary. Keep one run in flight per member. Mark a deliberate stop as **stopped** after abort and settlement, and forced termination as **killed** after the process exits. Before recycling a slot after cancellation, verify that the server has drained it. [Pi RPC lifecycle][pi-rpc-life] · [Prompt, steer, follow-up and abort][pi-rpc-prompt] · [Pi RPC shutdown][pi-rpc-stop]
5. **Post.** Workers append results, artifact paths and `@mentions` through `post_message`. The verifier reads the handoff on wake and posts a verdict. The coordinator wakes for the verdict and clears the slot bindings at the end. Llama-macOS owns the server process, model presets, and idle and eviction policy. The extension retains its board and sessions if Llama goes away. [App startup and shutdown][mac-lifecycle] · [Router eviction][ll-router] · [Sleep behavior][ll-sleep]

### Slots and memory

Start with a **fixed, non-unified KV preset**. For four 16k slots a candidate is `--parallel 4 --ctx-size 65536 --no-kv-unified`. Four members means one coordinator, two workers and one verifier. Use actual `/slots[].n_ctx` after load and leave room for system instructions, tool output and generated tokens when planning a brief. Unified KV is possible later. Upstream supports `--kv-unified-per-slot` to cap a slot, and can size the pool from the slot count and cap when total context is unset. In non-unified mode llama.cpp divides total context across sequences with padding and applies the model’s training limit to the slot cap. [Server flags][ll-slot-flags] · [Context division][ll-context] · [Pool auto-sizing][ll-pool] · [Slot cap][ll-cap]

Pick the largest feasible premeasured preset for the requested per-member context. A useful planning estimate is `resident model + KV for the configured pool + compute and other runtime buffers`, compared with the budget available to the server after other loads. If the profile already includes compute or fixed cache, count those only once. For a fixed preset, starting fewer workers can free concurrency but leaves its configured KV allocation in place. Use a different preset to change allocation. Match each measurement to model and quantization, context and parallelism, KV type, batch parameters and any draft model. Include host memory and leave margin for unmeasured components. Use the router’s effective measurement and a workload check to validate the choice. The Qwen3-Coder-30B-A3B Q4_K_M mock’s **23.4 / 26.0 GB** at **4 × 16k** on a 36 GB Mac is planning input. Its actual footprint on this preset is unverified. Mock assumptions · [App affine memory profile][mac-profile] · [App memory budget][mac-budget] · [Router measurements and omissions][ll-router]

Treat live occupancy as a snapshot. Another client can use a slot before the member submits its pinned request, costing it the warm KV prefix. Show “slot busy” when the member’s slot is occupied by another request and let llama.cpp queue the member’s request. Keep the slot binding while the member waits. [Slot selection][ll-slot-selection] · [Server deferral][ll-defer] · [KV prefix reuse][ll-prefix]

### Idle sleep and benchmarking

Llama-macOS sets `--sleep-idle-seconds`. The controller stops polling `/slots` while every member is waiting because that endpoint resets the idle timer or wakes a sleeping model and waits for reload. If status is needed, use `/props` or `/metrics` with `autoload=false`. Resume slot polling once a real chat request wakes the model. [App launch flags][mac-launch] · [Sleep docs][ll-sleep] · [Slots handler][ll-slots-handler] · [Response sleep handling][ll-response-sleep] · [Idle timer reset][ll-idle-reset] · [Wake wait][ll-wake-wait] · [Router running states][ll-running]

Run the same swarm twice with the same preset, prompt and idle gap. Disable idle sleep in Llama for the warm run and enable it for the cold run. Confirm sleep with `/props` before the cold wake. Measure from the board wake to the first token to capture reload and re-prefill latency. Sleep frees model and KV memory, and wake allocates the same fixed KV pool again. Disable the optional host prompt cache in both runs to isolate slot reuse. [Context allocation][ll-context] · [Sleep behavior][ll-sleep] · [Cache flags][ll-cache-flags]

### Roster data

- **Per member:** derive lifecycle from Pi RPC and the board. Use `get_session_stats` and the coordinator’s `ctx.getContextUsage()` for conversation context. Show measured slot capacity and processing state from `/slots`. The slot’s prompt/cache counters describe the server task and may be missing or stale when idle, so keep them distinct from Pi’s conversation usage. If per-member tok/s is useful later, take `timings.predicted_per_second` from the last Llama completion via Pi’s raw `provider_stream_event` hook, or leave it blank when unavailable. [Pi session stats][pi-rpc-stats] · [Pi context usage][pi-context] · [Slot serialization][ll-slot-fields] · [Pi provider stream hook][pi-raw] · [Llama chat timing][ll-sse-timing] · [Timing fields][ll-timing-fields]
- **Per model:** sample `/metrics?model=<id>&autoload=false` if enabled for model-wide throughput, processing and deferred counts. Use Pi state and the last slot sample while slot polling is paused. For provider cost, aggregate completed worker usage once per run or record deltas with `pi.appendUsage()` so the coordinator footer counts them once. [Metrics flags][ll-monitor-flags] · [Metric fields][ll-metrics-fields] · [Pi usage accounting][pi-usage]

## V1 and later

| Stage | Scope |
| --- | --- |
| **V1** | One controller, a local board, Pi RPC workers, optional worktrees and a deterministic watchdog. Use any configured Pi chat provider with the tool support the assigned role needs. A Llama endpoint already configured as an ordinary Pi provider works through the same path, with the router handling slot selection. Keep roster data available for a later UI. |
| **Local v1 with slots** | One externally managed router and one already loaded, measured model preset. Test slot reuse, busy slots, idle sleep and rejected plans. |
| **When a second client needs the board** | Wrap the same tool handlers in a stdio MCP adapter. Bind a member identity when the process connects to the controller’s existing local socket. Start with read/post and a bounded wait or host-managed wake. Tool access alone gives a client neither automatic Pi-style wakeups nor a reserved inference slot. |

Defer multi-model swarms, dynamic model or slot resizing, KV snapshots, a remote board, and new TUI or Chat controls beyond the plan choices and roster status above.

**MCP and Llama Chat.** The upstream Chat web UI already supports remote MCP transports and server-hosted stdio commands. For stdio, `llama serve --mcp-servers-config` starts the command and exposes its tools via `/tools`. The browser connects to those tools through Llama. Have the MCP adapter forward to the controller’s single writer and enforce the assigned member identity. Keep a long-running wait or push wake out of the first Chat integration. Adding Chat as a full member needs a client-side wake loop and a model-slot binding through the same admission rules. [MCP stdio transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#stdio) · [Llama Chat MCP bridge][ll-chat-mcp] · [Server MCP flag][ll-mcp-flag]

## Decisions (Lewis, 2026-12-10)

- Assume the local v1 swarm has the model to itself. Skip locks and reservations. Contention shows “slot busy” and queues on the server. Racy admission and lost KV warmth are known limits.
- Start with an already loaded model. Otherwise stop with `load <model> in Llama first`. The extension leaves loading and eviction to Llama.
- When the plan cannot fit, the user chooses fewer workers, less context per member, or cancel. Apply only the choice the user makes.
- Let Llama control idle sleep. Pause slot polling while every member is waiting and change Llama’s sleep setting between benchmark runs.

## Source verification

Source review used [Pi 1.9.0 at `db2598c`][pi-rev], [llama.cpp at `758aae5`][ll-rev], and [Llama-macOS at `63da637`][mac-rev]. The app source pins the managed binary to **b12970** and allows unmanaged builds at **b11930** or higher. I checked the documented slot, context, metrics and router flags and endpoints at [the b11930 floor][ll-floor]. The app-managed b12970 binary, Metal memory numbers, tool calling for the proposed GGUF and end-to-end slot affinity remain unverified on a Mac. [App engine version policy][mac-build]

| Area | Verified behavior |
| --- | --- |
| Pi extension API | An extension registers slash commands with `pi.registerCommand()` and model-callable tools with `pi.registerTool()`. The interactive host exposes `ctx.ui.setStatus()` and `setWidget()`. Load worker code separately with the CLI extension flag. [Extension factory and UI][pi-extension] · [Tool registration][pi-tools] · [Command registration][pi-commands] · [Widgets][pi-widgets] · [CLI flags][pi-cli] |
| Pi RPC | `pi --mode rpc` uses LF-delimited JSON over stdin/stdout and request IDs for responses. Watch session and tool events separately. The `prompt` reply acknowledges acceptance and `agent_settled` marks final idle. `steer` queues before the next model call after the current turn’s tools, `follow_up` queues at the end of work, `abort` waits for idle, and `set_model` takes provider and model ID. Pi ships a typed `RpcClient`. [RPC framing][pi-rpc] · [RPC lifecycle][pi-rpc-life] · [Prompting][pi-rpc-prompt] · [RPC model switch][pi-rpc-model] · [Event stream][pi-events] |
| Pi custom and built-in providers | Put a provider in `~/.pi/agent/models.json` by default. For a compatible endpoint use `baseUrl` (for Llama, `http://127.0.0.1:9931/v1`), `api: "openai-completions"`, an `apiKey` or placeholder for a keyless server, and a model with the exact router ID. Set the advertised `contextWindow`, output `maxTokens` and compatibility fields for the target. Extensions can also call `pi.registerProvider(name, config)` or register a full provider. Pi already has a built-in `llama.cpp` provider with `/login llama.cpp`, `/llama` and `LLAMA_BASE_URL` / `LLAMA_API_KEY`. The swarm-only registration gives pinned mode explicit context and output caps. Pi’s built-in provider falls back to configured or catalog context when runtime metadata is missing. [Agent directory][pi-config] · [Endpoint example][pi-models] · [Model fields][pi-model-fields] · [Provider registration][pi-provider] · [Pi Llama setup][pi-llama] · [Built-in context selection][pi-llama-context] |
| llama.cpp chat requests | `-np` / `--parallel` controls server slots. `id_slot` selects a slot and `cache_prompt` enables common-prefix KV reuse (default true). The OpenAI chat route forwards additional fields to the completion handler, which reads `id_slot`. Pi’s `before_provider_request` transformation reaches its OpenAI chat request body. The hook is useful for inspection. Pi catches hook exceptions and proceeds, so admission and slot assignment belong outside the hook. [Slot flags][ll-slot-flags] · [Request parameters][ll-request] · [Chat route][ll-chat-route] · [Field forwarding][ll-chat-parser] · [Slot extraction][ll-chat-slot] · [Pi payload hook][pi-payload] · [Hook error handling][pi-hook-errors] · [Pi OpenAI send path][pi-openai] |
| llama.cpp monitoring and cache files | `GET /slots` is enabled by default and optionally returns 503 with `fail_on_no_slot=1` when all slots are occupied. `GET /metrics` needs `--metrics`. `POST /slots/{id_slot}?action=save\|restore\|erase` requires `--slot-save-path`. Save and restore use a server-side filename. These files are an optional cache optimization. Pi session history remains the source for resuming a conversation. [Monitoring flags][ll-monitor-flags] · [Slots endpoint][ll-slots] · [Metrics endpoint][ll-metrics] · [Save][ll-save] · [Restore and erase][ll-restore] |
| llama.cpp router | `GET /models` reports available models and lifecycle state. `POST /models/load` and `/models/unload` take a JSON `model` ID. Route model-specific GETs using the query parameter and chat requests using the JSON model field. Monitor with `autoload=false` where supported to avoid accidentally loading a model. With a memory margin the router uses measured per-device fit and unloads idle LRU instances, with documented fallback behavior when it cannot establish fit. [Router routing and memory][ll-router] · [Router list][ll-list] · [Load and unload][ll-load] |
| Llama-macOS launch and memory | The app starts and stops `llama serve` in router mode. Default OpenAI API is `http://localhost:9931/v1` with a port override. Its launch includes `--models-preset`, `--log-file`, `--port`, `--models-max 0`, `--models-memory-margin`, `--fit-target` and `--spec-default`. It adds optional host, idle sleep, custom WebUI and agent flags, then appends user extra arguments. Parallel and context settings can go in `~/.config/llama/models.user.ini`. The app generates `models.ini` with its selected context tier and merges overrides. Its budget is the smaller of Metal’s recommended working set minus 1 GiB of fit slack and physical RAM minus 4 GiB for macOS, floored at zero. An advanced override spends the fit slack. Its profiling runs `llama fit-params` at two context sizes and derives resident cost plus context cost. [App lifecycle][mac-lifecycle] · [Port][mac-port] · [API URL][mac-readme] · [Launch flags][mac-launch] · [Preset generation][mac-presets] · [Preset overrides][mac-overrides] · [Metal working set][mac-metal] · [Budget calculation][mac-budget] · [Memory profile][mac-profile] |

[pi-rev]: https://github.com/earendil-works/pi/commit/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8
[ll-rev]: https://github.com/ggml-org/llama.cpp/commit/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0
[mac-rev]: https://github.com/ggml-org/Llama-macOS/commit/63da637edc864cc514cf83643f2804d847d81e36
[pi-extension]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L180-L213
[pi-cli]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/cli.md#L193-L203
[pi-rpc]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc.md#L12-L56
[pi-rpc-life]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc.md#L58-L89
[pi-rpc-stop]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc.md#L91-L97
[pi-terminate]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L2275-L2306
[pi-settled]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L663-L695
[pi-warm]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L912-L929
[pi-set-model]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1957-L1969
[pi-composer]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/src/core/provider-composer.ts#L254-L276
[pi-sampling]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/ai/src/api/openai-completions.ts#L919-L928
[pi-hook-errors]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/src/core/extensions/runner.ts#L1381-L1409
[pi-provider]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/custom-provider.md#L19-L30
[pi-payload]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L864-L879
[pi-rpc-prompt]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc-commands.md#L7-L105
[pi-rpc-model]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc-commands.md#L210-L225
[pi-rpc-stats]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/rpc-commands.md#L526-L560
[pi-context]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1277-L1285
[pi-raw]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L899-L910
[pi-usage]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1701-L1716
[pi-tools]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1582-L1595
[pi-commands]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L1754-L1774
[pi-widgets]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/extensions.md#L2945-L2950
[pi-events]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/json.md#L29-L107
[pi-config]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/configuration.md#L3-L17
[pi-models]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/models.md#L45-L66
[pi-model-fields]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/models-configuration.md#L9-L58
[pi-llama]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/docs/llama-cpp.md#L63-L102
[pi-llama-context]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/coding-agent/src/extensions/llama/provider.ts#L81-L100
[pi-openai]: https://github.com/earendil-works/pi/blob/db2598c1dd7b026cf5b7d74e8acfe1883904dfa8/packages/ai/src/api/openai-completions.ts#L280-L305
[ll-router]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L2199-L2256
[ll-load]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L2401-L2441
[ll-slots]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L1098-L1122
[ll-slot-fields]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L842-L875
[ll-chat-parser]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-common.cpp#L1796-L1815
[ll-slot-selection]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-slot-sched.cpp#L345-L386
[ll-sleep]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L2611-L2623
[ll-response-sleep]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L5266-L5284
[ll-idle-reset]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-queue.cpp#L24-L47
[ll-wake-wait]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-queue.cpp#L115-L129
[ll-autoload]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-models.cpp#L2057-L2083
[ll-autoload-post]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-models.cpp#L2192-L2221
[ll-running]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-models.h#L95-L105
[ll-slot-flags]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L162-L180
[ll-pool]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server.cpp#L139-L160
[ll-cap]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L5052-L5061
[ll-cache-flags]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L164-L173
[ll-prefix]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L4112-L4118
[ll-defer]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L3035-L3057
[ll-sse-timing]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-task.cpp#L479-L515
[ll-timing-fields]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-common.cpp#L151-L162
[ll-monitor-flags]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L225-L239
[ll-metrics-fields]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-task.cpp#L1581-L1648
[ll-slots-handler]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L5824-L5863
[ll-mcp-flag]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L203-L213
[ll-request]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L600-L613
[ll-chat-route]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L6025-L6043
[ll-chat-slot]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/server-context.cpp#L5363-L5383
[ll-metrics]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L1246-L1270
[ll-save]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L1272-L1290
[ll-restore]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L1292-L1322
[ll-list]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/tools/server/README.md#L2259-L2293
[ll-context]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/src/llama-context.cpp#L405-L422
[ll-chat-mcp]: https://github.com/ggml-org/llama.cpp/blob/758aae5ae0839f5fffb3aafc3bfa3c1da98269b0/ui/apps/chat/README.md#L167-L183
[ll-floor]: https://github.com/ggml-org/llama.cpp/blob/85cc432e2c8b92925f17dfb8937742541312f1d4/tools/server/README.md
[mac-lifecycle]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/LlamaApp.swift#L160-L186
[mac-build]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/Engine/LlamaBinaries.swift#L69-L83
[mac-port]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/Server/LlamaServer.swift#L34-L41
[mac-readme]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/readme.md#L17-L23
[mac-launch]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/Server/LlamaServer.swift#L501-L564
[mac-presets]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/Downloads/ModelManager.swift#L593-L650
[mac-overrides]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/readme.md#L55-L68
[mac-metal]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/System/SystemMemory.swift#L21-L53
[mac-budget]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/Models/Model+Compatibility.swift#L11-L68
[mac-profile]: https://github.com/ggml-org/Llama-macOS/blob/63da637edc864cc514cf83643f2804d847d81e36/Llama/Server/MemProfile.swift#L15-L59
