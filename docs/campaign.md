# Qwen3.8-27B campaign

The campaign measures what a swarm of one model buys over a single agent of the same model, on three Hugging Face Inference Provider pins and on llama.cpp. All harnesses in `bench/` run the extension's real code and real Pi children; they only replace the user.

| Backend                | Model                                                 | Route                                                                 |
| ---------------------- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| HF Inference Providers | `Qwen/Qwen3.8-27B:wafer`, `:cerebras`, `:tenstorrent` | Pi's `huggingface` provider and `HF_TOKEN`                            |
| llama.cpp              | `unsloth/Qwen3.8-27B-GGUF`, `UD-Q4_K_M`               | custom `llamacpp` provider, one HF Job ([llama-cpp.md](llama-cpp.md)) |

The steps: a protocol smoke screen per pin (`bench/smoke.ts`), then solo against swarm on mini-coreutils for the pins that pass (`bench/race.ts`). `bench/e2e.ts` runs the small gguf-peek task as a quick end-to-end sanity check.

## Smoke matrix: `bench/smoke.ts`

Each trial starts a fresh two-member swarm (`worker-1` and a read-only `verifier`) in a new git repo, with the harness acting as coordinator. A trial passes when every check holds:

| Check                 | What happens                                                                    |
| --------------------- | ------------------------------------------------------------------------------- |
| `briefHandled`        | worker-1 follows its brief and posts a ping to @verifier with the trial's token |
| `boardRead`           | the verifier calls `read_board` before answering                                |
| `parkedWithSwarmWait` | every turn ends with `swarm_wait` as its only tool call                         |
| `quietWhileParked`    | no model requests during 15 s with everyone parked                              |
| `oneWakeForRepeat`    | the same mention posted twice wakes worker-1 once, and it acks                  |
| `noFalseWakes`        | a mention inside inline code and one of an unknown name wake nobody             |

A trial with a provider error (`stopReason: "error"`) counts as a transport error, not a failure. The summary also counts malformed or missing tool calls out of expected calls: tool errors from the swarm tools or schema validation, plus turns that ended without `swarm_wait`.

Outputs per model in `bench/results/<provider>-<model>/`: `trial-NN.json` (checks, requests and tool calls per member, tool and transport errors, usage, `costUsd`, wall time) and `summary.json`. A trial whose file exists is kept on rerun, so an interrupted matrix resumes without paying twice; `--force` reruns.

A pin **passes the smoke screen** when at least 8 of its 10 trials pass. Transport errors are reported separately.

### Smoke results

Run on 2026-12-10 at commit 10bdb80, 10 trials per pin. The concurrent run started the three pins at once. Raw trials are in `bench/results/smoke-*`.

| Pin                      | Passes | Transport errors | Malformed or missing calls | Cost   | Median trial |
| ------------------------ | ------ | ---------------- | -------------------------- | ------ | ------------ |
| `:wafer`                 | 8/10   | 0                | 0/158                      | $0.035 | 42 s         |
| `:tenstorrent`           | 9/10   | 1                | 0/142                      | $0.022 | 44 s         |
| `:cerebras` (concurrent) | 1/10   | 9                | 6/150                      | $0.133 | 47 s         |
| `:cerebras` (alone)      | 7/10   | 3                | 0/132                      | $0.124 | 38 s         |

- Every transport error was an upstream 429 ("temporarily rate-limited upstream"). Cerebras hit them most, especially with the other pins running at the same time; its clean trials all passed.
- Both wafer failures were the same protocol slip. worker-1 posted its `ack` without @mentioning the coordinator, so the reply would have woken nobody.
- The boards also show members trading "Acknowledged" posts after their work was done, the chatter the bundled SWARM.md now discourages.
- `:wafer` and `:tenstorrent` pass the smoke screen. `:cerebras` misses it on rate limits, not on protocol.
- The wafer `summary.json` records commit 4f69623, because the harness then read the commit at the end of the run; the trials ran 10bdb80.

## Solo against swarm: `bench/race.ts`

### The task: mini-coreutils

ProgramBench, as SwarmChat runs it, has agents rebuild a real CLI program from its reference executable and documentation, scored by differential tests against the reference. mini-coreutils keeps that shape without Docker:

- **The task:** reimplement eight GNU tools (`wc`, `head`, `tail`, `cut`, `sort`, `uniq`, `tr`, `nl`) in standard-library Python, matching standard output and exit status under `LC_ALL=C` ([TASK.md](../bench/tasks/coreutils/fixture/TASK.md)).
- **Why parallel work helps:** the tools split naturally across workers. Coordination still matters for the shared argument parsing, the test runner and keeping the shared branch green.
- **The scorer:** [score.py](../bench/tasks/coreutils/score.py) generates 480 cases (60 per tool) from a held-out seed. It covers files and standard input, several files, empty input, blank lines, tabs, a missing final newline, and errors. It runs each case through `/usr/bin/<tool>` and the candidate's `bin/<tool>`, and the score is the mean pass rate over the eight tools. Members never see the scorer or its cases; they test against the reference themselves.
- **No shelling out:** the candidate runs with a `PATH` holding only `python3`. Code outside `tests/` that uses `subprocess`, `os.system`, `os.exec*` or the reference binaries' paths scores zero.
- **Self-check:** shell wrappers around the GNU binaries score 1.0 on all 480 cases in under 3 s, and are disqualified without `--allow-shell`.

### The comparison

Each run gets the same model, pin and wall-clock budget (`--minutes`, default 60), a time warning `--warn` minutes before the end, and `--final` minutes (default 3) after it to land work.

|             | solo                                                                                                        | swarm                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Agents      | one Pi agent                                                                                                | coordinator, `--workers` workers (default 3) and a verifier, from the task's fixed plan via `/swarm plan` |
| Prompts     | SWARM.md `solo` sections; sent back to work with `solo-keep-going` when it stops early (at most every 20 s) | SWARM.md member prompts; the coordinator gets `keep-going` when every member is parked                    |
| Submission  | its workspace, committed or not                                                                             | the run's shared branch                                                                                   |
| Concurrency | one turn                                                                                                    | `maxActiveTurns` = workers + 2, so every member can work at once                                          |

Every `--snapshot` minutes (default 5) the harness records the submission as a commit. Afterwards it scores every snapshot. `race.json` holds:

- the score over time, the final score per tool, and the minute each target score (`--targets`, default 0.25, 0.5, 0.75 and 0.9) was first reached, which is the critical path;
- tokens, cost (or GPU cost with `--usd-per-hour`), requests, tool and transport errors;
- for swarms, each member's posts and reads, the silent members, stalls and any user input the run needed.

A/B options: `--swarm-md` (prompt variants), `--tools-md` (tool descriptions only), `--policy` (board rules such as `maxLen`, `minPostGapS`, `maxPosts` and `wake`) and `--label` to name the variant. See [swarm-md.md](swarm-md.md).

```sh
for mode in solo swarm; do
  node --experimental-transform-types bench/race.ts --mode $mode --task coreutils \
    --provider huggingface --model Qwen/Qwen3.8-27B:wafer --minutes 60 --out bench/results
done
```

### Race results

To be filled in from `bench/results/mini-coreutils/*/race.json`.

| Backend        | Mode  | Final score | Minutes to 0.5 | Minutes to 0.75 | Tokens | Cost |
| -------------- | ----- | ----------- | -------------- | --------------- | ------ | ---- |
| `:wafer`       | solo  |             |                |                 |        |      |
| `:wafer`       | swarm |             |                |                 |        |      |
| `:tenstorrent` | solo  |             |                |                 |        |      |
| `:tenstorrent` | swarm |             |                |                 |        |      |
| llama.cpp      | solo  |             |                |                 |        |      |
| llama.cpp      | swarm |             |                |                 |        |      |

## Sanity check: `bench/e2e.ts` on gguf-peek

The harness copies `bench/fixtures/gguf-peek` (the task spec in `TASK.md`, a package stub and a test-only GGUF writer) into a fresh repo and starts a coordinator Pi in RPC mode with the extension. It sends `/swarm <goal>` asking for two workers (reader, and CLI with tests) and a verifier, and approves the plan. It answers any other dialog with a cancel and counts it as user input.

When the coordinator calls `swarm_finish` (or `--timeout`, 45 min by default, runs out), the harness:

1. commits any work a member left uncommitted in its kept worktree, and counts it;
2. merges every worker branch into a `candidate` branch from the starting commit, recording conflicts;
3. runs `pytest -q` on the members' own tests, then again with `bench/fixtures/gguf-peek-acceptance/test_zz_acceptance.py` added (hidden from members: 10 tests on every metadata type, tensor info, versions and the CLI).

The run **passes** when the coordinator finished in time with no user input beyond approval, the verifier posted a sign-off to @coordinator, and the acceptance run of `pytest -q` passes. The measures go to the run's `.pi/swarms/<run-id>/results.json` under `bench`, and to `bench/results/<provider>-<model>/e2e.json` with the plan and the full board.

## Running it

Requirements: Node 22.19+, `npm ci`, the pins in Pi's `models.json` (copy [models.example.json](models.example.json) into `~/.pi/agent/models.json` or merge it) and `HF_TOKEN`. The race needs `python3` and GNU coreutils; gguf-peek needs a Python with pytest.

```sh
M=Qwen/Qwen3.8-27B
for pin in wafer cerebras tenstorrent; do
  node --experimental-transform-types bench/smoke.ts --model $M:$pin --trials 10 --out bench/results
done
# For each pin that passes the smoke screen:
for mode in solo swarm; do
  node --experimental-transform-types bench/race.ts --mode $mode --task coreutils --model $M:$pin --minutes 60 --out bench/results
done
node --experimental-transform-types bench/e2e.ts --model $M:$pin --out bench/results --python .venv/bin/python
```

Every run records its cost: token cost from the provider's published rates for hosted pins, and wall time at the GPU's hourly price (`--usd-per-hour`) for llama.cpp.
