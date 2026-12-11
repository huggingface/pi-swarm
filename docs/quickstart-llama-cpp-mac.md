# Quickstart: a local swarm on a 32 GB Mac

From a clean Apple-silicon Mac to a finished swarm on a local model: Nanbeige4.3-3B served by `llama-server`, with a coordinator, two workers and a verifier. Use two terminals: **T1** runs the server, **T2** everything else. Background, memory sizing and the fallback model are in [llama-cpp.md](llama-cpp.md#local-llamacpp-on-a-32-gb-mac).

Steps marked 🍎 are macOS-specific: Homebrew, Metal, `sysctl`. The rest was run as written on Linux, on CPU: steps 2, 3, 6, 7 and the teardown, the server and tool-call checks of steps 4 and 5 on Nanbeige4.3-3B, and the start of its smoke run in step 8, where all members started and made tool calls. On CPU that run was too slow to finish, so the step 8 excerpts come from a full run of the same steps on Qwen3.5-4B. On a GPU, our board test ran Nanbeige through the whole smoke test 3 times (see [What to expect](#what-to-expect)).

## 1. Prerequisites 🍎

Skip the first three lines if `brew --version` already works.

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile
eval "$(/opt/homebrew/bin/brew shellenv)"
brew install node@22 llama.cpp jq
echo 'export PATH="$(brew --prefix node@22)/bin:$PATH"' >> ~/.zshrc && exec zsh
node -v
git config --global user.name
```

`node -v` should print v22.19.0 or later. With nvm instead of Homebrew's Node: `nvm install 22 && nvm alias default 22`. Members commit their work, so if `git config` prints nothing, set `user.name` and `user.email`.

## 2. Install Pi

```sh
npm i -g @earendil-works/pi-coding-agent@1.8.0 --before=2026-12-06
pi --version
```

It prints `1.8.0`. `--before` keeps npm to versions published before that date, so a registry that refuses recent releases (`E451`) still serves every dependency.

## 3. Install pi-swarm

```sh
git clone https://github.com/huggingface/pi-swarm.git ~/pi-swarm
cd ~/pi-swarm && npm ci
pi install ~/pi-swarm
pi list
```

`pi list` shows `~/pi-swarm` under "User packages". When Pi starts, it lists the extension under `[Extensions]` as `src`, and `/swarm` appears in the `/` command menu.

## 4. Serve the model (T1) 🍎

```sh
llama-server -hf Nanbeige/Nanbeige4.3-3B-GGUF:Q8_0 --alias nanbeige4.3-3b --jinja \
  -ngl 999 -fa on -ctk q8_0 -ctv q8_0 -c 131072 -np 4 \
  --temp 0.6 --top-p 0.95 --top-k 20 \
  --host 127.0.0.1 --port 8080
```

The first run downloads 4.4 GB into `~/.cache/huggingface/hub`: about 6 minutes at 100 Mbit/s, under a minute at 1 Gbit/s. Later starts load from the cache in seconds. It is ready when it logs `listening on http://127.0.0.1:8080`. Leave T1 running.

## 5. Check the server (T2)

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

Expect `{"status":"ok"}` (or `503 Loading model` while the weights load), then `nanbeige4.3-3b`. The last request proves tool calling works: it prints `"finish_reason": "tool_calls"` and a `get_weather` call with `"arguments": "{\"city\":\"Paris\"}"`. A plain-text answer instead means the chat template is not parsing tool calls (see [Troubleshooting](#troubleshooting)).

## 6. Point Pi at the server

```sh
f=~/.pi/agent/models.json; mkdir -p ~/.pi/agent; [ -f "$f" ] || echo '{}' > "$f"
cp "$f" "$f.bak" && jq -s '.[0] * .[1]' "$f.bak" ~/pi-swarm/docs/llama-cpp.models.json > "$f"
pi --list-models llamacpp
```

The list includes `nanbeige4.3-3b` with a 32.8K context. The merge adds the `llamacpp` provider and keeps your other providers; the old file stays in `models.json.bak`. You pick the model when starting Pi, in step 8.

## 7. Make a throwaway project

```sh
SMOKE=$(mktemp -d "${TMPDIR:-/tmp}/swarm-smoke.XXXXXX") && echo "SMOKE=$SMOKE"
cd "$SMOKE" && git init -q && git commit -q --allow-empty -m init
mkdir -p .pi && echo '{ "maxActiveTurns": 4 }' > .pi/swarm.json
cp ~/pi-swarm/docs/smoke-plan.json .pi/
```

`mktemp` makes a new, empty directory, so nothing of yours is touched; the steps below use `$SMOKE`. In a new terminal, paste the `SMOKE=…` line it printed. The smoke plan creates its own files, so the repository only needs a first commit. `maxActiveTurns` 4 lets all four members run a turn at once, one per `-np` slot. The plan is copied in because `/swarm plan` takes a path relative to the project and does not expand `~`.

## 8. Run the smoke swarm (T2)

```sh
cd "$SMOKE" && pi --provider llamacpp --model nanbeige4.3-3b
```

In Pi:

```text
/swarm plan .pi/smoke-plan.json
```

Pi shows the plan card: the goal, `model nanbeige4.3-3b · llamacpp`, `@coordinator` (this session), `@impl` and `@tests` (a worktree each), `@verifier` (read-only) and `@monitor` (rule-based). Choose **Start**. A working run goes through the stages below. The first excerpt is from a Nanbeige4.3-3B run; the others are from a full run of this smoke test on Qwen3.5-4B, on CPU. Times, SHAs and wording will differ.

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

Watch from Pi. `/swarm` commands and shortcuts work while the coordinator is busy. With a subcommand typed out in full, the first `Enter` accepts the menu's suggestion and the second runs it.

```text
alt+s            board: roster, posts and the selected message (↑↓, enter, f follow, o open member, n nudge, esc back)
alt+t            stall triage, when the tray shows ⚠
/swarm status    members, tokens and cost in the transcript
/swarm stop      end the run early; the board and branches are kept
```

Inspect from T2. `results.json` appears when the run ends, and `git merge` takes the result, as the coordinator proposes:

```sh
cd "$SMOKE" && run=$(ls -t .pi/swarms | head -1)
jq -r '"#\(.seq) \(.from) → \(.to | join(", ")): \(.text)"' .pi/swarms/$run/board.jsonl
git log --oneline swarm/$run/main
jq '{outcome, wallMs, posts, stalls}' .pi/swarms/$run/results.json
git merge swarm/$run/main
```

### What to expect

Nanbeige4.3-3B is a 3B model. In our board test (3 trials of this smoke plan on llama.cpp on a GPU), it completed the full cycle of claims, commits, the verifier's sign-off and `swarm_finish` in 1 of 3. In the other two, the coordinator did the work itself or the verifier lost track of which commits to test. If a run goes wrong, open the board (`alt+s`) to see where, then make a fresh `$SMOKE` (step 7) and run it again. Keep plans this small. For a stronger but slower model, serve [Qwen3.5-9B](llama-cpp.md#serve-the-model) in T1 and start Pi with `--model qwen3.5-9b`.

## 9. Your own goal

In any git repository with the same `.pi/swarm.json`, start Pi as in step 8 and describe the task with a team that fits the server's slots: with `-np 4`, two workers and a verifier.

```text
/swarm Add a --json flag to the CLI that prints the report as JSON, with tests. Use two workers and a verifier.
```

Pi proposes members and briefs; review them, edit a brief if needed, and Start. With `-np 3`, ask for two workers and no verifier. More members than slots still works, but their requests queue in `llama-server`. A 3B model does best on small, well-separated tasks, so give each worker its own files.

## Troubleshooting

**`npm error code E451` … too new.** Your registry refuses releases younger than a few days. Install Pi exactly as in step 2, with the pinned version and `--before`. `npm ci` in the repo needs no flag: the lockfile only pins older versions.

**`npm warn EBADENGINE`, then `SyntaxError: … enableCompileCache` from `pi`.** Node is older than 22.19. Global packages belong to one Node version, so after switching, reinstall Pi and check which one runs:

```sh
node -v && which pi && pi --version
```

**`couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 8080`.** Something else holds the port. Stop it, or serve on another port and change `baseUrl` in `~/.pi/agent/models.json` to match. Keep `--port` explicit: `llama-server` now defaults to 9931, not 8080.

```sh
lsof -nP -iTCP:8080 -sTCP:LISTEN
```

**`unknown model architecture: 'nanbeige'`.** The llama.cpp build predates Nanbeige support (v0.4.0, August 2026). Run `brew upgrade llama.cpp` and check `llama-server --version`.

**Step 5 answers in prose, or says `tools param requires --jinja flag`.** The server is not parsing tool calls. Start it exactly as in step 4, with `--jinja` and no `--chat-template`. In Pi the same fault shows as members printing tool calls as text and never posting.

**`llama-server` fails to allocate memory, or macOS starts swapping.** 🍎 Serve three slots with `-c 98304 -np 3` (about 14.8 GB in all) and set `maxActiveTurns` to 3; one member then waits for a free slot. Or raise the GPU's share of memory until the next reboot, leaving at least 8 GB for macOS and the Pi processes (`0` restores the default):

```sh
sudo sysctl iogpu.wired_limit_mb=24576
```

**The first replies take a minute or more.** Each member's first turn reads Pi's system prompt and tools, about 3,000 tokens, with four members sharing one GPU. Later turns reuse the cached prefix and start quickly. `llama-server`'s log in T1 shows `prompt processing … progress` while it works.

**A member is `waiting` and nothing moves, or the tray shows `⚠ stalled`.** A waiting member is parked until someone `@mention`s it. Open the board with `alt+s` to see who it waits on. Then open triage with `alt+t` (`/swarm triage`) and press `d` to deliver its unread posts, `n` to nudge it, or `c` or `k` to compact or replace it.

**The verifier signed off, but the coordinator doesn't finish.** Posts for the coordinator wait until its current turn ends, and pressing `esc` mid-turn drops them. The board keeps every post, so tell the coordinator where to look:

```text
Read the board: @verifier signed off in #14. Propose the merge and call swarm_finish.
```

## Teardown

Stop `llama-server` in T1 with `Ctrl+C`. Then remove the throwaway project and, if you like, the cached model (4.4 GB); `--cache-list` shows what `-hf` has downloaded:

```sh
rm -rf "$SMOKE"
llama-server --cache-list
rm -rf ~/.cache/huggingface/hub/models--Nanbeige--Nanbeige4.3-3B-GGUF
```

To undo the Pi side too, run `pi remove ~/pi-swarm` and restore `~/.pi/agent/models.json.bak`.
