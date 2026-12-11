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

## 3. Connect Pi

Save this as `~/.pi/agent/models.json`. If you already have that file, add the `llamacpp` entry to its `providers`.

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
			"models": [{ "id": "nanbeige4.3-3b", "reasoning": true, "contextWindow": 32768, "maxTokens": 16384 }]
		}
	}
}
```

## 4. Run a swarm

Start Pi in a new, empty repository:

```sh
mkdir hello-swarm && cd hello-swarm && git init -q && git commit -q --allow-empty -m init
pi --provider llamacpp --model nanbeige4.3-3b
```

Then ask for a team in Pi:

```text
/swarm Two workers each commit one file to the team branch, using relative paths: hello.txt containing hello, and world.txt containing world. A verifier then checks both files on the team branch. Finish only after the verifier reports.
```

Pi proposes a team and asks `Start swarm …?`; press `Enter` to start. The tray above the editor tracks each member, and `alt+s` opens the board. Each worker posts a claim, commits its file on its own branch and lands it on the team branch, `swarm/<run-id>/main`. The verifier reports to the coordinator, and the coordinator calls `swarm_finish`. The files are then on the team branch, ready to merge:

```sh
git log --oneline --all
```

## More detail

The [llama.cpp guide](llama-cpp.md#local-llamacpp-on-a-32-gb-mac) explains the model choice and memory use, and has the rest:

- [installing Homebrew, Node and Pi from a clean Mac](llama-cpp.md#install-the-tools-), including behind an npm mirror that refuses new releases;
- [checking the server](llama-cpp.md#check-the-server) and its tool calls with `curl`;
- [Qwen3.5-9B](llama-cpp.md#serve-the-model), a stronger but slower fallback;
- a repeatable [smoke test](llama-cpp.md#smoke-test) and [what to expect](llama-cpp.md#what-to-expect) from a 3B model;
- [troubleshooting](llama-cpp.md#troubleshooting) and [teardown](llama-cpp.md#teardown).
