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
