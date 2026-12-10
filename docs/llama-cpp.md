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

Serve the model with one slot per concurrent turn. A race swarm runs the coordinator, three workers and a verifier at once (`maxActiveTurns` 5), so the campaign uses 5 slots.

```sh
llama-server -hf unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M --alias qwen3.8-27b --jinja \
  -ngl 999 -c 327680 -np 5 --host 127.0.0.1 --port 8080
```

Qwen3.8-27B is a hybrid model: only 16 of its 64 layers use full attention, with 4 KV heads of dimension 256. Its f16 KV cache is about 64 KB per token, so 327,680 tokens take about 21 GB, beside 16.6 GB of `UD-Q4_K_M` weights. A 48 GB GPU fits it; the campaign uses an 80 GB A100 because it is the flavor with steady availability.

Pi's built-in `llama.cpp` provider (`/login llama.cpp`, the `llama serve` router on port 9931, `/llama` to load models) also works for interactive use. The campaign uses a fixed `llama-server` and the custom provider instead, so the model, quantization, context and slots are pinned for every run.

## HF Job

[scripts/jobs/llama-swarm.sh](../scripts/jobs/llama-swarm.sh) runs the llama.cpp leg of the [campaign](campaign.md) as one job in `ghcr.io/ggml-org/llama.cpp:server-cuda`. The job's command replaces the image's entrypoint. The image has `/app/llama-server` (not on `PATH`) and `python3`, but no git, Node or npm. The script:

1. installs git with apt, Node 22.19 from nodejs.org and a Python 3.12 venv with pytest (via uv);
2. starts `/app/llama-server` as above, which downloads the GGUF;
3. copies the pi-swarm source from `/src`, runs `npm ci` and installs `llama-cpp.models.json` as Pi's models;
4. waits for `/health`, then runs the steps in `STEPS` (default `smoke,race,e2e`) against `llamacpp/qwen3.8-27b`, priced at `USD_PER_HOUR`:
   - `smoke`: 10 trials;
   - `race`: solo, then swarm, on mini-coreutils for `RACE_MINUTES` each;
   - `e2e`: gguf-peek;
5. writes everything to `/out/llama-cpp-<UTC stamp>/`: smoke trials and summary, `mini-coreutils/…/race.json` per mode, `e2e.json`, `job.json` (setup and bench seconds, job cost), `job.log`, `llama-server.log` and `gpu.csv`.

Launch it from a checkout of the commit to measure. The source goes in as a clean `git archive` (synced to a bucket by `hf jobs` and mounted read-only), and results land in the private bucket `lewtun/pi-swarm-campaign`:

```sh
SRC=$(mktemp -d) && git archive HEAD | tar -x -C "$SRC"
hf buckets create lewtun/pi-swarm-campaign --private --exist-ok
hf jobs run --flavor a100-large --timeout 5h --detach --name pi-swarm-llama \
  --secrets HF_TOKEN \
  -e PI_SWARM_COMMIT=$(git rev-parse HEAD) -e USD_PER_HOUR=2.50 -e STEPS=smoke,race,e2e \
  -v "$SRC":/src -v hf://buckets/lewtun/pi-swarm-campaign:/out \
  ghcr.io/ggml-org/llama.cpp:server-cuda /bin/bash /src/scripts/jobs/llama-swarm.sh
hf buckets sync hf://buckets/lewtun/pi-swarm-campaign bench/results/   # afterwards
```

Expected time: about 10 minutes of setup and download, 30 to 60 minutes of smoke trials, two races of 63 minutes and up to 45 minutes of gguf-peek, so about 4 hours. The 5-hour timeout caps the job at $12.50 on a100-large ($2.50 per hour). For the smoke screen alone, use `-e STEPS=smoke` and `--timeout 2h` ($5 at most).
