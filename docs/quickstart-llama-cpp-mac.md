# Quickstart: a local swarm on a 32 GB Mac

From a clean Apple-silicon Mac to a finished swarm on a local model: Qwen3.5-9B served by `llama-server`, with a coordinator, two workers and a verifier. Use two terminals: **T1** runs the server, **T2** everything else. Background and memory sizing are in [llama-cpp.md](llama-cpp.md#local-llamacpp-on-a-32-gb-mac).

Steps marked 🍎 are macOS-specific: Homebrew, Metal, `sysctl`. Everything else was run as written on Linux with a smaller model.

## 1. Prerequisites 🍎

```sh
brew install node@22 llama.cpp jq
echo 'export PATH="$(brew --prefix node@22)/bin:$PATH"' >> ~/.zshrc && exec zsh
node -v                        # v22.19.0 or later
git config --global user.name  # members commit, so set user.name and user.email if empty
```

With nvm instead of Homebrew's Node: `nvm install 22 && nvm alias default 22`.

## 2. Install Pi

```sh
npm i -g @earendil-works/pi-coding-agent@1.8.0 --before=2026-12-06
pi --version                   # 1.8.0
```

`--before` keeps npm to versions published before that date, so a registry that refuses recent releases (`E451`) still serves every dependency.

## 3. Install pi-swarm

```sh
git clone https://github.com/huggingface/pi-swarm.git ~/pi-swarm
cd ~/pi-swarm && npm install
pi install ~/pi-swarm
pi list                        # shows ~/pi-swarm under "User packages"
```

When Pi starts it lists the extension under `[Extensions]` as `src`, and `/swarm` appears in the `/` command menu.

## 4. Serve the model (T1) 🍎

```sh
llama-server -hf unsloth/Qwen3.5-9B-GGUF:Q8_0 --alias qwen3.5-9b --jinja --no-mmproj \
  -ngl 999 -fa on -ctk q8_0 -ctv q8_0 -c 262144 -np 4 --ctx-checkpoints 4 \
  --host 127.0.0.1 --port 8080
```

The first run downloads 9.5 GB into `~/.cache/huggingface/hub`: about 13 minutes at 100 Mbit/s, under 2 at 1 Gbit/s. Later starts load from the cache in seconds. It is ready when it logs `listening on http://127.0.0.1:8080`. Leave T1 running.

## 5. Check the server (T2)

```sh
curl -s localhost:8080/health          # {"status":"ok"}
curl -s localhost:8080/v1/models | jq -r '.data[].id'   # qwen3.5-9b
curl -s localhost:8080/v1/chat/completions -H 'Content-Type: application/json' -d '{
  "model": "qwen3.5-9b",
  "messages": [{"role": "user", "content": "What is the weather in Paris? Use the tool."}],
  "tools": [{"type": "function", "function": {"name": "get_weather", "description": "Get the weather for a city",
    "parameters": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]}}}],
  "chat_template_kwargs": {"enable_thinking": false}
}' | jq '.choices[0] | {finish_reason, tool_calls: .message.tool_calls}'
```

`/health` answers `503 Loading model` until the weights are in memory. The last request proves tool calling works: it should print `"finish_reason": "tool_calls"` and a `get_weather` call with `"arguments": "{\"city\":\"Paris\"}"`. A plain-text answer instead means the chat template is not parsing tool calls (see [Troubleshooting](#troubleshooting)).

## 6. Point Pi at the server

```sh
f=~/.pi/agent/models.json; mkdir -p ~/.pi/agent; [ -f "$f" ] || echo '{}' > "$f"
cp "$f" "$f.bak" && jq -s '.[0] * .[1]' "$f.bak" ~/pi-swarm/docs/llama-cpp.models.json > "$f"
pi --list-models llamacpp              # lists qwen3.5-9b, lfm2.5-24b-a2b, qwen3.8-27b
```

The merge adds the `llamacpp` provider and keeps your other providers; the old file stays in `models.json.bak`. You pick the model when starting Pi, in step 8.

## 7. Make a throwaway project

```sh
mkdir -p ~/swarm-smoke && cd ~/swarm-smoke
git init -q && git commit -q --allow-empty -m init
mkdir -p .pi && echo '{ "maxActiveTurns": 4 }' > .pi/swarm.json
cp ~/pi-swarm/docs/smoke-plan.json .pi/
```

The smoke plan creates its own files, so the repository only needs a first commit. `maxActiveTurns` 4 lets all four members run a turn at once, one per `-np` slot. The plan is copied in because `/swarm plan` takes a path relative to the project and does not expand `~`.

## 8. Run the smoke swarm (T2)

```sh
export PI_SWARM_PI="$(realpath "$(which pi)")"   # temporary, see below
cd ~/swarm-smoke && pi --provider llamacpp --model qwen3.5-9b
```

`PI_SWARM_PI` is a temporary workaround: without it, members started from a global npm install of Pi exit with `node: bad option: --mode`.

In Pi:

```text
/swarm plan .pi/smoke-plan.json
```

SMOKE_RUN_PLACEHOLDER

## 9. Your own goal

In any git repository with the same `.pi/swarm.json`, start Pi as in step 8 and describe the task with a team that fits the server's slots: with `-np 4`, two workers and a verifier.

```text
/swarm Add a --json flag to the CLI that prints the report as JSON, with tests. Use two workers and a verifier.
```

Pi proposes members and briefs; review them, edit a brief if needed, and Start. With `-np 3`, ask for two workers and no verifier. More members than slots still works, but their requests queue in `llama-server`.

## Troubleshooting

| Symptom | Fix |
| ------- | --- |
| `npm ERR! code E451` … `too new` | Your registry refuses recent releases. Keep `--before=2026-12-06` and the exact version from step 2. In the repo, `npm install` uses the pinned lockfile and needs no flag. |
| `npm warn EBADENGINE` or a syntax error from Pi | Node is older than 22.19. Redo step 1, open a new terminal and check `node -v` and `which pi`. Global packages belong to one Node version, so reinstall Pi after switching. |
| `couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 8080` | Something else holds the port: `lsof -nP -iTCP:8080 -sTCP:LISTEN`. Stop it, or use another port in both `--port` and `baseUrl` in `~/.pi/agent/models.json`. Keep `--port 8080` explicit: `llama-server` now defaults to 9931. |
| Step 5 answers in prose, or the server says `tools param requires --jinja flag` | Tool calls are not being parsed. Start the server with `--jinja` exactly as in step 4, and don't pass `--chat-template`. In Pi this shows up as members printing tool calls as text and never posting. |
| `llama-server` fails to allocate, or macOS swaps | Use fewer or shorter slots, such as `-c 196608 -np 3` (three members, ~14.7 GB), and set `maxActiveTurns` to match. Or raise the GPU limit until reboot with `sudo sysctl iogpu.wired_limit_mb=24576` 🍎, leaving at least 8 GB for macOS. |
| The first reply takes a minute | Each member's first turn processes Pi's system prompt and tools (several thousand tokens) from scratch, four at once on one GPU. Later turns reuse the cached prefix and start fast. |
| A member shows `waiting` and nothing moves | It is parked until someone `@mention`s it. Open the board (`alt+s`), check who it waits on, and press `n` to nudge it or run `/swarm triage`. A 9B model sometimes forgets to post its SHA; tell the coordinator in Pi to ask for it. |
| Members exit with `node: bad option: --mode` | Export `PI_SWARM_PI` as in step 8. |

## Teardown

```sh
# T1: Ctrl+C stops llama-server
rm -rf ~/swarm-smoke
llama-server --cache-list                              # cached models
rm -rf ~/.cache/huggingface/hub/models--unsloth--Qwen3.5-9B-GGUF   # frees 9.5 GB
```
