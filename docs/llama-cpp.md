# llama.cpp backend

A swarm can run on a model served by `llama-server` instead of a hosted provider. Pi talks to it as a custom `openai-completions` provider, and members inherit the coordinator's provider and model like any other.

## Provider config

[llama-cpp.models.json](llama-cpp.models.json) adds a `llamacpp` provider for a `llama-server` at `http://127.0.0.1:8080/v1`. Merge it into Pi's `~/.pi/agent/models.json` (or `$PI_CODING_AGENT_DIR/models.json`), then select it with `--provider llamacpp --model qwen3.8-27b` or `/model`.

| Setting                 | Value                | Why                                                                                         |
| ----------------------- | -------------------- | ------------------------------------------------------------------------------------------- |
| `api`                   | `openai-completions` | `llama-server` serves the OpenAI chat API, with tool calls when started with `--jinja`      |
| `apiKey`                | `none`               | the server runs without `--api-key`, bound to 127.0.0.1                                     |
| `compat.thinkingFormat` | `qwen-chat-template` | Qwen's and Nanbeige's chat templates read `enable_thinking` from `chat_template_kwargs`     |
| `compat.maxTokensField` | `max_tokens`         | what `llama-server` reads                                                                   |
| `contextWindow`         | 65536 or 32768       | one slot's share of `-c` over `-np`: `-c 327680 -np 5` here, `-c 131072 -np 4` for Nanbeige |
| `cost`                  | 0                    | tokens are free; runs are priced by GPU time instead (`--usd-per-hour`)                     |

Serve the model with one slot per concurrent turn: up to `maxActiveTurns` turns run at once, your session's included. The command below gives 5 slots, enough for a coordinator, three workers and a verifier with `maxActiveTurns` 5.

```sh
llama-server -hf unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M --alias qwen3.8-27b --jinja \
  -ngl 999 -c 327680 -np 5 --host 127.0.0.1 --port 8080
```

Qwen3.8-27B is a hybrid model: only 16 of its 64 layers use full attention, with 4 KV heads of dimension 256. Its f16 KV cache is about 64 KB per token, so 327,680 tokens take about 21 GB, beside 16.6 GB of `UD-Q4_K_M` weights. A 48 GB GPU fits it.

Pi's built-in `llama.cpp` provider (`/login llama.cpp`, the `llama serve` router on port 9931, `/llama` to load models) also works for interactive use. A fixed `llama-server` with the custom provider instead pins the model, quantization, context and slots for every run, which suits benchmarks.

## Local: llama.cpp on a 32 GB Mac

To follow it step by step, from installing Node to a finished smoke run, use the [Mac quickstart](quickstart-llama-cpp-mac.md). This section explains the choices behind it.

This setup is for watching a small team coordinate on the board, not for the best possible code. It runs a coordinator, two workers and a verifier within the memory of a 32 GB Apple-silicon Mac.

### Model choice

| Model                                                                                    | Quant  | File    | Why                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Nanbeige4.3-3B](https://huggingface.co/Nanbeige/Nanbeige4.3-3B-GGUF) (`nanbeige4.3-3b`) | `Q8_0` | 4.43 GB | Default. Small and fast, trained for agentic tool use, and its `Q8_0` is verified with a `q8_0` KV cache. Its chat template asks for Qwen3-Coder XML tool calls, which llama.cpp parses with `--jinja`.                  |
| [Qwen3.5-9B](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF) (`qwen3.5-9b`)              | `Q8_0` | 9.53 GB | Fallback: stronger but slower. Its card reports BFCL-V4 66.1 and TAU2-Bench 79.1 (tool use, instruction following). llama.cpp parses its tool calls with the same Qwen3-Coder XML parser, and it uses the same `compat`. |

Others considered: LFM2.5-24B-A2B `UD-Q4_K_XL` (14.88 GB, `lfm2.5-24b-a2b` in the models file) fits and is fast, but always thinks before answering. Gemma 4 12B `Q8_0` (12.67 GB) fits, but llama.cpp's Gemma 4 tool-call grammar has open bugs where a call loops until `max_tokens` ([ggml-org/llama.cpp#32561](https://github.com/ggml-org/llama.cpp/issues/32561), [#32362](https://github.com/ggml-org/llama.cpp/issues/32362)). Gemma 4 26B-A4B `Q8_0` (26.86 GB), Qwen3.6-35B-A3B (22.66 GB at `UD-Q4_K_M`) and Flint (25.05 GB at `UD-Q4_K_XL`) leave too little room for the KV cache and macOS.

### Serve the model

Nanbeige needs a llama.cpp with the `nanbeige` architecture (v0.4.0 or later, from August 2026); Homebrew's `llama.cpp` 1.1.1 has it.

```sh
brew install llama.cpp
llama-server -hf Nanbeige/Nanbeige4.3-3B-GGUF:Q8_0 --alias nanbeige4.3-3b --jinja \
  -ngl 999 -fa on -ctk q8_0 -ctv q8_0 -c 131072 -np 4 \
  --temp 0.6 --top-p 0.95 --top-k 20 \
  --host 127.0.0.1 --port 8080
```

| Flag                                 | Why                                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `-hf …:Q8_0`                         | downloads the 8-bit GGUF from the Hub on first run and caches it                                                                            |
| `--alias nanbeige4.3-3b`             | the model id Pi sends, matching `nanbeige4.3-3b` in [llama-cpp.models.json](llama-cpp.models.json)                                          |
| `--jinja`                            | uses the model's own chat template, which is what turns tool calls into OpenAI `tool_calls` (on by default in recent builds; kept explicit) |
| `-ngl 999`                           | every layer on the GPU                                                                                                                      |
| `-fa on -ctk q8_0 -ctv q8_0`         | 8-bit KV cache, half the size of f16 and the cache the `Q8_0` was verified with; a quantized V cache needs flash attention                  |
| `-c 131072 -np 4`                    | 4 slots of 32,768 tokens: one per member of the smoke test (coordinator, 2 workers, verifier), matching `contextWindow` 32768               |
| `--temp 0.6 --top-p 0.95 --top-k 20` | the GGUF's own defaults, which Pi relies on because it sends no sampling settings (see below)                                               |
| `--host 127.0.0.1 --port 8080`       | local only, at the provider's `baseUrl` (`llama-server` now defaults to port 9931)                                                          |

The fallback, Qwen3.5-9B, has a much smaller KV cache, so it gets twice the context per slot. Pick `--model qwen3.5-9b` in Pi:

```sh
llama-server -hf unsloth/Qwen3.5-9B-GGUF:Q8_0 --alias qwen3.5-9b --jinja --no-mmproj \
  -ngl 999 -fa on -ctk q8_0 -ctv q8_0 -c 262144 -np 4 --ctx-checkpoints 4 \
  --host 127.0.0.1 --port 8080
```

`--no-mmproj` skips its vision projector (0.92 GB). Qwen3.5 is a hybrid model, so prompt-cache reuse rests on checkpoints of each slot's recurrent state (about 50 MB each); `--ctx-checkpoints 4` caps them, where the default of 32 per slot would hold up to 6.4 GB.

### Nanbeige caveats

- **Sampling.** The card recommends temperature 1.0 for agentic and tool-use tasks and 0.6 for reasoning and chat. The command pins 0.6, the GGUF's default: it is the setting our board tests measured (below), and a 3B model that drifts at 1.0 breaks the run for every member. Try `--temp 1.0` if members repeat the same failing call.
- **Reasoning history.** The template keeps earlier turns' reasoning in the context (`preserve_thinking`, which the card recommends for multi-turn tool use), so member sessions grow faster. With 32,768 tokens per slot, Pi compacts long sessions. `--no-reasoning-preserve` turns it off.
- **Server version.** An older llama.cpp fails to load the `nanbeige` architecture. `llama-server --version` prints the build.

### Memory

Nanbeige4.3-3B is small, but it is a looped transformer: its 22 layers run twice, and llama.cpp keeps a KV cache for each pass, so 44 layers of 8 KV heads of dimension 128. At `q8_0` that is about 94 KB per token, which is why each slot gets 32,768 tokens rather than 65,536 (4 × 64k would need 23.4 GiB of KV cache alone).

| Team                               | `-np` | `-c`   | Weights | KV cache | Total, with ~1 GB of compute buffers |
| ---------------------------------- | ----- | ------ | ------- | -------- | ------------------------------------ |
| coordinator + 2 workers            | 3     | 98304  | 4.4 GB  | 9.4 GB   | ~14.8 GB                             |
| coordinator + 2 workers + verifier | 4     | 131072 | 4.4 GB  | 12.5 GB  | ~17.9 GB                             |

Qwen3.5-9B has 32 layers, of which only 8 use full attention, with 4 KV heads of dimension 256; the rest are linear-attention layers with a fixed-size state per slot. At `q8_0` that is about 17 KB of KV cache per token: with 4 slots of 65,536 tokens, 9.5 GB of weights, 4.6 GB of KV cache and 1.0 GB of state and checkpoints, about 16.1 GB in all.

By default macOS lets the GPU wire roughly two-thirds to three-quarters of unified memory, about 21–24 GB on a 32 GB Mac. `llama-server` prints the exact figure at startup as `recommendedMaxWorkingSetSize`, and the sizes of its buffers after loading. Both setups above fit under it. Each slot is one member's context, so more members cost KV cache and nothing else; they also share one GPU, so each member's turns slow down as more run at once.

If a larger quant or more context does not fit, you can raise the limit until the next reboot:

```sh
sudo sysctl iogpu.wired_limit_mb=24576
```

`0` restores the default. Leave at least 8 GB for macOS and the Pi processes (one per member). Wired GPU memory cannot be paged out, so set too high, the rest of the system swaps or stalls. This is an undocumented tunable that may change between macOS releases.

### Run a swarm

1. Merge [llama-cpp.models.json](llama-cpp.models.json) into `~/.pi/agent/models.json`. It adds the `llamacpp` provider with `nanbeige4.3-3b`, `qwen3.5-9b`, `lfm2.5-24b-a2b` and `qwen3.8-27b`.
2. Let every slot run a turn at once with `.pi/swarm.json` in the project (the default is 2):

   ```json
   { "maxActiveTurns": 4 }
   ```

3. Start Pi on the local model with the extension, then plan as usual. Drop `-e /path/to/pi-swarm` if you ran `pi install` on it:

   ```sh
   pi -e /path/to/pi-swarm --provider llamacpp --model nanbeige4.3-3b
   ```

   `/swarm <goal>` asks the model for 2–4 members. With `-np 4`, ask for two workers and a verifier in the goal. With `-np 3`, ask for two workers and no verifier. Requests beyond the slot count wait in `llama-server`'s queue.

### Smoke test

[smoke-plan.json](smoke-plan.json) is a fixed team of a coordinator, two workers and a verifier with a two-file task, which you can run as often as you like in a throwaway repository. The [quickstart](quickstart-llama-cpp-mac.md#8-run-the-smoke-swarm-t2) has the commands and the lines a working run prints. In order: `@impl` and `@tests` claim their files; each lands a commit and posts its SHA, which wakes the members it mentions; `@verifier` runs `node --test` and reports to `@coordinator`; the coordinator calls `swarm_finish`.

In our board test (3 trials of this plan on llama.cpp on a GPU), Nanbeige4.3-3B got there in 1 of 3. In the other two, the coordinator did the work itself or the verifier lost track of which commits to test. A silent member, a tool call printed as plain text, or a member that never calls `swarm_wait` means the model is not following the tools; the monitor's alert and `/swarm triage` show which member. Re-run in a fresh repository, keep the plan this small, and use the board (`alt+s`) to see where it went wrong. Qwen3.5-9B is the stronger choice when Nanbeige keeps failing.
