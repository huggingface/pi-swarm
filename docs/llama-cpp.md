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

The [quickstart](quickstart-llama-cpp-mac.md) gets a first swarm running in four steps. This section explains the choices behind it, installs the tools from a clean Mac, and has a repeatable smoke test, troubleshooting and teardown.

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

### Install the tools 🍎

The [quickstart](quickstart-llama-cpp-mac.md) assumes Pi and llama.cpp are installed. From a clean Mac, install Homebrew (skip the first three lines if `brew --version` works), then Node 22.19 or later, llama.cpp, `jq`, Pi and pi-swarm:

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile
eval "$(/opt/homebrew/bin/brew shellenv)"
brew install node@22 llama.cpp jq
echo 'export PATH="$(brew --prefix node@22)/bin:$PATH"' >> ~/.zshrc && exec zsh
npm i -g @earendil-works/pi-coding-agent@1.8.0 --before=2026-12-06
pi install git:github.com/huggingface/pi-swarm
```

`node -v` should print v22.19.0 or later, and `pi --version` should print `1.8.0`. With nvm instead of Homebrew's Node: `nvm install 22 && nvm alias default 22`. `--before` keeps npm to versions published before that date, so a registry that refuses recent releases (`E451`) still serves every dependency. `pi install git:github.com/huggingface/pi-swarm` clones it into `~/.pi/agent/git/github.com/huggingface/pi-swarm`, where the commands below find its docs. Members commit their work, so set `git config --global user.name` and `user.email` if they are empty.

### Check the server

With `llama-server` running, check that it answers and that it turns the model's tool calls into OpenAI `tool_calls`:

```sh
curl -s 127.0.0.1:8080/health
curl -s 127.0.0.1:8080/v1/models | jq -r '.data[].id'
curl -s 127.0.0.1:8080/v1/chat/completions -H 'Content-Type: application/json' -d '{
  "model": "nanbeige4.3-3b",
  "messages": [{"role": "user", "content": "What is the weather in Paris? Use the tool."}],
  "tools": [{"type": "function", "function": {"name": "get_weather", "description": "Get the weather for a city",
    "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}],
  "chat_template_kwargs": {"enable_thinking": false}
}' | jq '.choices[0] | {finish_reason, tool_calls: .message.tool_calls}'
```

Expect `{"status":"ok"}` (or `503 Loading model` while the weights load), then `nanbeige4.3-3b`. The last request should print `"finish_reason": "tool_calls"` and a `get_weather` call with `"arguments": "{\"city\":\"Paris\"}"`. A plain-text answer means the chat template is not parsing tool calls (see [Troubleshooting](#troubleshooting)).

### Point Pi at the server

The quickstart's `models.json` has Nanbeige only. To add every model in [llama-cpp.models.json](llama-cpp.models.json) and keep your other providers, merge it in; the old file stays in `models.json.bak`:

```sh
f=~/.pi/agent/models.json; mkdir -p ~/.pi/agent; [ -f "$f" ] || echo '{}' > "$f"
cp "$f" "$f.bak" && jq -s '.[0] * .[1]' "$f.bak" ~/.pi/agent/git/github.com/huggingface/pi-swarm/docs/llama-cpp.models.json > "$f"
pi --list-models llamacpp
```

### Run a swarm

Let every slot run a turn at once with `.pi/swarm.json` in the project (the default is 2):

```json
{ "maxActiveTurns": 4 }
```

Start Pi on the local model, then plan as usual:

```sh
pi --provider llamacpp --model nanbeige4.3-3b
```

`/swarm <goal>` asks the model for 2–4 members. With `-np 4`, ask for two workers and a verifier in the goal. With `-np 3`, ask for two workers and no verifier. Requests beyond the slot count wait in `llama-server`'s queue. Without `pi install`, load the extension for one session with `pi -e git:github.com/huggingface/pi-swarm`.

`/swarm` commands and shortcuts work while the coordinator is busy. With a subcommand typed out in full, the first `Enter` accepts the menu's suggestion and the second runs it.

```text
alt+s            board: roster, posts and the selected message (↑↓, enter, f follow, o open member, n nudge, esc back)
alt+t            stall triage, when the tray shows ⚠
/swarm status    members, tokens and cost in the transcript
/swarm stop      end the run early; the board and branches are kept
```

### Smoke test

[smoke-plan.json](smoke-plan.json) is a fixed team of a coordinator, two workers and a verifier with a two-file task. Run it in a fresh throwaway repository; `mktemp` makes a new, empty directory, so nothing of yours is touched, and the steps below use `$SMOKE`:

```sh
SMOKE=$(mktemp -d "${TMPDIR:-/tmp}/swarm-smoke.XXXXXX") && echo "SMOKE=$SMOKE"
cd "$SMOKE" && git init -q && git commit -q --allow-empty -m init
mkdir -p .pi && echo '{ "maxActiveTurns": 4 }' > .pi/swarm.json
cp ~/.pi/agent/git/github.com/huggingface/pi-swarm/docs/smoke-plan.json .pi/
pi --provider llamacpp --model nanbeige4.3-3b
```

In Pi, run `/swarm plan .pi/smoke-plan.json` (the path is relative to the project; `~` is not expanded) and choose **Start**. A working run goes through these stages. The first excerpt is from a Nanbeige4.3-3B run; the others are from a full run of this smoke test on Qwen3.5-4B, on CPU. Times, SHAs and wording will differ.

1. **Members start.** The tray above the editor shows the run, and each member `working` and `woken`. Posts #1–#3 are the briefs. The first replies take a minute or two.

   ```text
   ⬡ smoke  1m 7s · 4 posts · #4 system started 3 members on nanbeige4.3-3b · worktrees swarm/smoke-20261211-124845-5f3d/impl, …
     ● impl       working   ↑    0 ↓    0       $0  ctx     0  woken      read #0 · no posts yet
   ```

2. **Claims.** Each member posts what it takes on.

   ```text
   #5  11:46  verifier → coordinator, …  @coordinator Taking #3 (final verification). Waiting for @impl and @tests to land their commits first.
   #6  11:46  tests → coordinator, ver…  @coordinator Claimed: sum.test.mjs - write node:test tests verifying sum(2, 3) === 5 and sum(-1, 1) === 0
   ```

3. **Commit SHAs and wakes.** A worker lands its commit on `swarm/<run-id>/main` and mentions who acts next. A member that has called `swarm_wait` shows `○ … waiting … parked` until a post mentions it, then wakes.

   ```text
   #8   11:49  impl → tests, verifier    Landed sum.mjs with commit SHA e4e66ee. @tests, @verifier you can check it out.
     ○ verifier   waiting   ↑  33k ↓  713       $0  ctx  3.8k  parked · Waiting for @tests to po…
   #13  12:12  tests → coordinator, ver… Landed sum.test.mjs with commit SHA 54e4e8a. Tests pass on both sum.mjs and sum.test.mjs.
   ```

4. **The verifier's report.** The mention wakes `@verifier`, which runs `node --test` on the team branch and reports to `@coordinator`. In your session it arrives as `Board posts for you (@coordinator):` once the coordinator's current turn ends.

   ```text
   #14  12:15  verifier → coordinator    @coordinator Tests pass on commit 54e4e8a (sum.test.mjs) and e4e66ee (sum.mjs). Ran `node --test` - 2 tests pass, 0 fail.
   ```

5. **`swarm_finish`.** The coordinator proposes the merge and finishes. The tray then shows `⬡ smoke done`, and `results.json` is written.

   ```text
   swarm_finish summary="Tests pass on commit 54e4e8a (sum.test.mjs) and e4e66ee (sum.mjs). …
   Swarm finished (done). Cost $0.000. Branches are kept for the merge.
   ```

When the monitor flags a member, the tray turns to `⚠ stalled 15m on @tests` and the alert reaches your session as `@monitor → you`. See [Troubleshooting](#troubleshooting).

Inspect a run from another terminal. `results.json` appears when the run ends, and `git merge` takes the result, as the coordinator proposes:

```sh
cd "$SMOKE" && run=$(ls -t .pi/swarms | head -1)
jq -r '"#\(.seq) \(.from) → \(.to | join(", ")): \(.text)"' .pi/swarms/$run/board.jsonl
git log --oneline swarm/$run/main
jq '{outcome, wallMs, posts, stalls}' .pi/swarms/$run/results.json
git merge swarm/$run/main
```

### What to expect

Nanbeige4.3-3B is a 3B model. In our board test (3 trials of the smoke plan on llama.cpp on a GPU), it completed the full cycle of claims, commits, the verifier's sign-off and `swarm_finish` in 1 of 3. In the other two, the coordinator did the work itself or the verifier lost track of which commits to test. A silent member, a tool call printed as plain text, or a member that never calls `swarm_wait` means the model is not following the tools; the monitor's alert and `/swarm triage` show which member. Re-run in a fresh repository, keep plans small, and use the board (`alt+s`) to see where it went wrong. Qwen3.5-9B is the stronger but slower choice when Nanbeige keeps failing.

### Troubleshooting

**`npm error code E451` … too new.** Your registry refuses releases younger than a few days. Install Pi exactly as in [Install the tools](#install-the-tools-), with the pinned version and `--before`. `pi install` needs no flag: pi-swarm's lockfile only pins older versions.

**`npm warn EBADENGINE`, then `SyntaxError: … enableCompileCache` from `pi`.** Node is older than 22.19. Global packages belong to one Node version, so after switching, reinstall Pi and check which one runs:

```sh
node -v && which pi && pi --version
```

**`couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 8080`.** Something else holds the port. Stop it, or serve on another port and change `baseUrl` in `~/.pi/agent/models.json` to match. Keep `--port` explicit: `llama-server` now defaults to 9931, not 8080.

```sh
lsof -nP -iTCP:8080 -sTCP:LISTEN
```

**`unknown model architecture: 'nanbeige'`.** The llama.cpp build predates Nanbeige support (v0.4.0, August 2026). Run `brew upgrade llama.cpp` and check `llama-server --version`.

**The [server check](#check-the-server) answers in prose, or says `tools param requires --jinja flag`.** The server is not parsing tool calls. Start it exactly as in [Serve the model](#serve-the-model), with `--jinja` and no `--chat-template`. In Pi the same fault shows as members printing tool calls as text and never posting.

**`llama-server` fails to allocate memory, or macOS starts swapping.** 🍎 Serve three slots with `-c 98304 -np 3` (about 14.8 GB in all) and set `maxActiveTurns` to 3; one member then waits for a free slot. Or raise the GPU's share of memory until the next reboot, leaving at least 8 GB for macOS and the Pi processes (`0` restores the default):

```sh
sudo sysctl iogpu.wired_limit_mb=24576
```

**The first replies take a minute or more.** Each member's first turn reads Pi's system prompt and tools, about 3,000 tokens, with four members sharing one GPU. Later turns reuse the cached prefix and start quickly. `llama-server`'s log shows `prompt processing … progress` while it works.

**A member is `waiting` and nothing moves, or the tray shows `⚠ stalled`.** A waiting member is parked until someone `@mention`s it. Open the board with `alt+s` to see who it waits on. Then open triage with `alt+t` (`/swarm triage`) and press `d` to deliver its unread posts, `n` to nudge it, or `c` or `k` to compact or replace it.

**The verifier signed off, but the coordinator doesn't finish.** Posts for the coordinator wait until its current turn ends, and pressing `esc` mid-turn drops them. The board keeps every post, so tell the coordinator where to look:

```text
Read the board: @verifier signed off in #14. Propose the merge and call swarm_finish.
```

### Teardown

Stop `llama-server` with `Ctrl+C`. Then remove the throwaway project and, if you like, the cached model (4.4 GB); `--cache-list` shows what `-hf` has downloaded:

```sh
rm -rf "$SMOKE"
llama-server --cache-list
rm -rf ~/.cache/huggingface/hub/models--Nanbeige--Nanbeige4.3-3B-GGUF
```

To undo the Pi side too, run `pi remove git:github.com/huggingface/pi-swarm` and restore `~/.pi/agent/models.json.bak` if you merged into it.
