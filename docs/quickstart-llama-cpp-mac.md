# Quickstart: a local swarm with llama.cpp

Run a small pi-swarm team on your own machine: a coordinator, two workers and a verifier, all on Nanbeige4.3-3B served by `llama-server`. This assumes [Pi](https://github.com/earendil-works/pi) 1.8 or later and a recent [llama.cpp](https://github.com/ggml-org/llama.cpp) are installed (`brew install llama.cpp` on a Mac). [More detail](#more-detail) covers the rest.

## 1. Install pi-swarm

```sh
pi install git:github.com/huggingface/pi-swarm
```

If you installed pi-swarm from a local clone before, remove that copy first: `pi list` shows its path, and `pi remove` takes it. Two copies register the same tools and conflict.

## 2. Start the server

In a terminal of its own:

```sh
llama-server -hf Nanbeige/Nanbeige4.3-3B-GGUF:Q8_0 --alias nanbeige4.3-3b --jinja \
  -ngl 999 -fa on -ctk q8_0 -ctv q8_0 -c 131072 -np 4 \
  --temp 0.6 --top-p 0.95 --top-k 20 \
  --host 127.0.0.1 --port 8080
```

The first start downloads the model (4.4 GB). The server is ready when it prints `listening on http://127.0.0.1:8080`. It serves 4 members at once, with 32k tokens of context each, in about 18 GB of memory.

Qwen3.5-9B is stronger but slower, with 64k tokens per member in about 16 GB (a 9.5 GB download):

```sh
llama-server -hf unsloth/Qwen3.5-9B-GGUF:Q8_0 --alias qwen3.5-9b --jinja --no-mmproj \
  -ngl 999 -fa on -ctk q8_0 -ctv q8_0 -c 262144 -np 4 --ctx-checkpoints 4 \
  --host 127.0.0.1 --port 8080
```

`llama-server` serves one model at a time: start the one you want, and pick the same id in Pi with `--model` or `/model`.

## 3. Connect Pi

Create `~/.pi/agent/models.json` (Pi doesn't create it; it sits next to `settings.json`) with:

```json
{
	"providers": {
		"llamacpp": {
			"baseUrl": "http://127.0.0.1:8080/v1",
			"api": "openai-completions",
			"apiKey": "none",
			"compat": {
				"supportsDeveloperRole": false,
				"supportsReasoningEffort": false,
				"supportsUsageInStreaming": true,
				"maxTokensField": "max_tokens",
				"thinkingFormat": "qwen-chat-template"
			},
			"models": [
				{ "id": "nanbeige4.3-3b", "reasoning": true, "contextWindow": 32768, "maxTokens": 16384 },
				{ "id": "qwen3.5-9b", "reasoning": true, "contextWindow": 65536, "maxTokens": 16384 }
			]
		}
	}
}
```

If the file already exists, add the `llamacpp` entry under its `providers` instead.

## 4. Run a swarm

pi-swarm needs to run inside a git repository with at least one commit, since each member works on its own branch.

Start Pi there on the model:

```sh
pi --provider llamacpp --model nanbeige4.3-3b
```

Then type:

```text
/swarm Build a tiny word-count tool in Python. One worker writes wordcount.py with a function count(text) that returns (lines, words, chars), plus a command-line entry point that prints them for a file. Another worker writes test_wordcount.py with three unittest tests for count(). Use paths relative to the project folder. A verifier then runs python3 -m unittest -v and reports whether the tests pass. Finish only after the verifier reports.
```

Press `Enter` to start the team Pi proposes. The tray above the editor shows each member working, and `alt+s` opens the board. When the verifier has reported, the coordinator finishes the run, and the tool and its tests are on the branch `swarm/<run-id>/main`. Your own checkout is left as it was.

Nanbeige is a 3B model, and its coordinator sometimes finishes before the work is done: run the prompt again, or start the Qwen3.5-9B server from step 2 and pick `qwen3.5-9b`. This excerpt is from a run of a simpler prompt (two workers each committing one file, `hello.txt` and `world.txt`) that went the full cycle, 1 of 3 Nanbeige trials on a GPU in 4.6 minutes. worker-1 has committed and worker-2 is still working. The verifier then signs off, and the team branch holds both commits:

```text
⬡ team-branch-files  1m 45s · 10 posts · #10 coordinator → verifier verifier: worker-1 reports hello.txt committed
  ○ worker-1   waiting   ↑  47k ↓ 1.9k       $0  ctx  6.3k  parked · hello.txt committed (532…
  ● worker-2   working   ↑    0 ↓    0       $0  ctx     0  bash: {"command":"git rebase swar…
  ○ verifier   waiting   ↑    0 ↓    0       $0  ctx     0  ready

#17 verifier → coordinator: ✅ hello.txt: PASS … ✅ world.txt: PASS … Overall: PASS.
#20 system: done · $0.000 · worktrees removed 3

$ git log --oneline --all
b07ac32 Add world.txt with 'world'
532da69 Add hello.txt with 'hello'
a600280 init
```

[What to expect](llama-cpp.md#what-to-expect) has more on how often a small model gets there.

## More detail

The [llama.cpp guide](llama-cpp.md#local-llamacpp-on-a-32-gb-mac) explains the model choice and memory use, and has the rest:

- [installing Homebrew, Node and Pi from a clean Mac](llama-cpp.md#install-the-tools-), including behind an npm mirror that refuses new releases;
- [checking the server](llama-cpp.md#check-the-server) and its tool calls with `curl`;
- why [Nanbeige and Qwen3.5-9B](llama-cpp.md#model-choice), and what each server flag does;
- [what to expect](llama-cpp.md#what-to-expect) from a 3B model;
- [troubleshooting](llama-cpp.md#troubleshooting) and [teardown](llama-cpp.md#teardown).
