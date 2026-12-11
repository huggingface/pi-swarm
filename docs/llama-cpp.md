# llama.cpp backend

A swarm can run on a model served by `llama-server` instead of a hosted provider. Pi talks to it as a custom `openai-completions` provider, and members inherit the coordinator's provider and model like any other.

## Provider config

[llama-cpp.models.json](llama-cpp.models.json) adds a `llamacpp` provider for a `llama-server` at `http://127.0.0.1:8080/v1`. Merge it into Pi's `~/.pi/agent/models.json` (or `$PI_CODING_AGENT_DIR/models.json`), then select it with `--provider llamacpp --model qwen3.8-27b` or `/model`.

| Setting                 | Value                | Why                                                                                    |
| ----------------------- | -------------------- | -------------------------------------------------------------------------------------- |
| `api`                   | `openai-completions` | `llama-server` serves the OpenAI chat API, with tool calls when started with `--jinja` |
| `apiKey`                | `none`               | the server runs without `--api-key`, bound to 127.0.0.1                                |
| `compat.thinkingFormat` | `qwen-chat-template` | Qwen's chat template reads `enable_thinking` from `chat_template_kwargs`               |
| `compat.maxTokensField` | `max_tokens`         | what `llama-server` reads                                                              |
| `contextWindow`         | 65536                | one slot's share: `-c 327680` split over `-np 5`                                       |
| `cost`                  | 0                    | tokens are free; runs are priced by GPU time instead (`--usd-per-hour`)                |

Serve the model with one slot per concurrent turn: up to `maxActiveTurns` turns run at once, your session's included. The command below gives 5 slots, enough for a coordinator, three workers and a verifier with `maxActiveTurns` 5.

```sh
llama-server -hf unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M --alias qwen3.8-27b --jinja \
  -ngl 999 -c 327680 -np 5 --host 127.0.0.1 --port 8080
```

Qwen3.8-27B is a hybrid model: only 16 of its 64 layers use full attention, with 4 KV heads of dimension 256. Its f16 KV cache is about 64 KB per token, so 327,680 tokens take about 21 GB, beside 16.6 GB of `UD-Q4_K_M` weights. A 48 GB GPU fits it.

Pi's built-in `llama.cpp` provider (`/login llama.cpp`, the `llama serve` router on port 9931, `/llama` to load models) also works for interactive use. A fixed `llama-server` with the custom provider instead pins the model, quantization, context and slots for every run, which suits benchmarks.

## Local: llama.cpp on a 32 GB Mac

To follow it step by step, from installing Node to a finished smoke run, use the [Mac quickstart](quickstart-llama-cpp-mac.md). This section explains the choices behind it.

This setup is for watching a small team coordinate on the board, not for the best possible code. It optimises for reliable tool calls and instruction following within the memory of a 32 GB Apple-silicon Mac.

### Model choice

| Model                                                                                   | Quant        | File     | Why                                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------- | ------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Qwen3.5-9B](https://huggingface.co/unsloth/Qwen3.5-9B-GGUF) (`qwen3.5-9b`)             | `Q8_0`       | 9.53 GB  | Recommended. 8-bit with room to spare. Its card reports BFCL-V4 66.1 and TAU2-Bench 79.1 (tool use, instruction following). llama.cpp parses its tool calls with the Qwen3-Coder XML parser, and it uses the same `compat` as the 27B.     |
| [LFM2.5-24B-A2B](https://huggingface.co/unsloth/LFM2.5-24B-A2B-GGUF) (`lfm2.5-24b-a2b`) | `UD-Q4_K_XL` | 14.88 GB | Fallback. Only 2B parameters are active per token, so it is faster, and its card puts it well ahead on agentic coding (SWE-Bench Verified with OpenCode: 51.0). Its `Q8_0` (25.49 GB) does not fit, and it always thinks before answering. |

Others considered: Gemma 4 12B `Q8_0` (12.67 GB) fits, but llama.cpp's Gemma 4 tool-call grammar has open bugs where a call loops until `max_tokens` ([ggml-org/llama.cpp#32561](https://github.com/ggml-org/llama.cpp/issues/32561), [#32362](https://github.com/ggml-org/llama.cpp/issues/32362)). Gemma 4 26B-A4B `Q8_0` (26.86 GB), Qwen3.6-35B-A3B (22.66 GB at `UD-Q4_K_M`) and Flint (25.05 GB at `UD-Q4_K_XL`) leave too little room for the KV cache and macOS.

### Serve the model

```sh
brew install llama.cpp
llama-server -hf unsloth/Qwen3.5-9B-GGUF:Q8_0 --alias qwen3.5-9b --jinja --no-mmproj \
  -ngl 999 -fa on -ctk q8_0 -ctv q8_0 -c 262144 -np 4 --ctx-checkpoints 4 \
  --host 127.0.0.1 --port 8080
```

| Flag                           | Why                                                                                                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-hf …:Q8_0`                   | downloads the 8-bit GGUF from the Hub on first run and caches it                                                                                                            |
| `--alias qwen3.5-9b`           | the model id Pi sends, matching `qwen3.5-9b` in [llama-cpp.models.json](llama-cpp.models.json)                                                                              |
| `--jinja`                      | uses the model's own chat template, which is what turns tool calls into OpenAI `tool_calls` (on by default in recent builds; kept explicit)                                 |
| `--no-mmproj`                  | skips the vision projector that `-hf` would also load (0.92 GB); members only send text                                                                                     |
| `-ngl 999`                     | every layer on the GPU                                                                                                                                                      |
| `-fa on -ctk q8_0 -ctv q8_0`   | 8-bit KV cache, half the size of f16; a quantized V cache needs flash attention                                                                                             |
| `-c 262144 -np 4`              | 4 slots of 65,536 tokens: one per member of the smoke test below (coordinator, 2 workers, verifier), matching `contextWindow` 65536                                         |
| `--ctx-checkpoints 4`          | Qwen3.5 is a hybrid model, so prompt-cache reuse rests on checkpoints of each slot's recurrent state (about 50 MB each); the default of 32 per slot would hold up to 6.4 GB |
| `--host 127.0.0.1 --port 8080` | local only, at the provider's `baseUrl` (`llama-server` now defaults to port 9931)                                                                                          |

For the fallback, serve `-hf unsloth/LFM2.5-24B-A2B-GGUF:UD-Q4_K_XL --alias lfm2.5-24b-a2b` with the same remaining flags. Pick `--model lfm2.5-24b-a2b` in Pi.

### Memory

Qwen3.5-9B has 32 layers, of which only 8 use full attention, with 4 KV heads of dimension 256. The rest are linear-attention layers with a fixed-size state per slot. At `q8_0` that is about 17 KB of KV cache per token.

| Team                               | `-np` | `-c`   | Weights | KV cache | State and checkpoints | Total, with ~1 GB of compute buffers |
| ---------------------------------- | ----- | ------ | ------- | -------- | --------------------- | ------------------------------------ |
| coordinator + 2 workers            | 3     | 196608 | 9.5 GB  | 3.4 GB   | 0.8 GB                | ~14.7 GB                             |
| coordinator + 2 workers + verifier | 4     | 262144 | 9.5 GB  | 4.6 GB   | 1.0 GB                | ~16.1 GB                             |
| coordinator + 3 workers + verifier | 5     | 327680 | 9.5 GB  | 5.7 GB   | 1.3 GB                | ~17.5 GB                             |

LFM2.5-24B-A2B has 10 attention layers (8 KV heads of dimension 64) and 30 short-convolution layers, so its KV cache is about 11 KB per token at `q8_0`. With 4 slots of 65,536 tokens that is 14.9 GB of weights and 2.9 GB of KV cache, about 19 GB in all.

By default macOS lets the GPU wire roughly two-thirds to three-quarters of unified memory, about 21–24 GB on a 32 GB Mac. `llama-server` prints the exact figure at startup as `recommendedMaxWorkingSetSize`, and the sizes of its buffers after loading. All the rows above fit under it. Each slot is one member's context, so more members cost KV cache and nothing else; they also share one GPU, so each member's turns slow down as more run at once. Fewer, longer slots suit long sessions; Pi compacts a member's session as it nears `contextWindow`.

If a larger quant or more context does not fit, you can raise the limit until the next reboot:

```sh
sudo sysctl iogpu.wired_limit_mb=24576   # 24 GB for the GPU; 0 restores the default
```

Leave at least 8 GB for macOS and the Pi processes (one per member). Wired GPU memory cannot be paged out, so set too high, the rest of the system swaps or stalls. This is an undocumented tunable that may change between macOS releases.

### Run a swarm

1. Merge [llama-cpp.models.json](llama-cpp.models.json) into `~/.pi/agent/models.json`. It adds the `llamacpp` provider with `qwen3.5-9b` and `lfm2.5-24b-a2b`, using the same `compat` as `qwen3.8-27b`.
2. Let every slot run a turn at once with `.pi/swarm.json` in the project (the default is 2):

   ```json
   { "maxActiveTurns": 4 }
   ```

3. Start Pi on the local model, then plan as usual:

   ```sh
   pi -e /path/to/pi-swarm --provider llamacpp --model qwen3.5-9b
   ```

   `/swarm <goal>` asks the model for 2–4 members. With `-np 4`, ask for two workers and a verifier in the goal. With `-np 3`, ask for two workers and no verifier. Requests beyond the slot count wait in `llama-server`'s queue.

### Smoke test

[smoke-plan.json](smoke-plan.json) is a fixed team of a coordinator, two workers and a verifier with a two-file task. You can run it as often as you like in a throwaway repository:

```sh
mkdir -p /tmp/swarm-smoke && cd /tmp/swarm-smoke
git init -q && git commit -q --allow-empty -m init
mkdir -p .pi && echo '{ "maxActiveTurns": 4 }' > .pi/swarm.json
pi -e /path/to/pi-swarm --provider llamacpp --model qwen3.5-9b
```

In Pi, run `/swarm plan /path/to/pi-swarm/docs/smoke-plan.json`, approve it, and open the board with `alt+s`. A working run shows, in roughly this order:

1. `@impl` and `@tests` each post a one-line claim of their file.
2. `@impl` posts a commit SHA mentioning `@tests` and `@verifier`; the roster shows the mentioned members waking.
3. `@tests` posts its commit SHA to `@verifier`.
4. `@verifier` posts the `node --test` result and the commit it ran on to `@coordinator`. The post arrives in your session.
5. The coordinator calls `swarm_finish`.

Afterwards, `git log swarm/<run-id>/main` has both commits, and `.pi/swarms/<run-id>/results.json` counts each member's posts and wakes. A silent member, a tool call printed as plain text, or a member that never calls `swarm_wait` shows that the model is not following the tools. The monitor's alert and `/swarm triage` show which member.
