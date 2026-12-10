# Qwen3.8-27B campaign

The campaign measures whether one model can run a whole swarm through the board protocol, on three Hugging Face Inference Provider pins and on llama.cpp. It has two harnesses in `bench/`. Both run the extension's real code and real Pi children; they only replace the user.

| Backend                | Model                                                 | Route                                                                 |
| ---------------------- | ----------------------------------------------------- | --------------------------------------------------------------------- |
| HF Inference Providers | `Qwen/Qwen3.8-27B:wafer`, `:cerebras`, `:tenstorrent` | Pi's `huggingface` provider and `HF_TOKEN`                            |
| llama.cpp              | `unsloth/Qwen3.8-27B-GGUF`, `UD-Q4_K_M`               | custom `llamacpp` provider, one HF Job ([llama-cpp.md](llama-cpp.md)) |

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

A pin **passes the smoke screen** with at least 8 passes out of the trials that had no transport error.

## End to end: `bench/e2e.ts`

The harness copies `bench/fixtures/gguf-peek` (the task spec in `TASK.md`, a package stub and a test-only GGUF writer) into a fresh repo and starts a coordinator Pi in RPC mode with the extension. It sends `/swarm <goal>` asking for two workers (reader, and CLI with tests) and a verifier, and approves the plan. It answers any other dialog with a cancel and counts it as user input.

When the coordinator calls `swarm_finish` (or `--timeout`, 45 min by default, runs out), the harness:

1. commits any work a member left uncommitted in its kept worktree, and counts it;
2. merges every worker branch into a `candidate` branch from the starting commit, recording conflicts;
3. runs `pytest -q` on the members' own tests, then again with `bench/fixtures/gguf-peek-acceptance/test_zz_acceptance.py` added (hidden from members: 10 tests on every metadata type, tensor info, versions and the CLI).

The run **passes** when the coordinator finished in time with no user input beyond approval, the verifier posted a sign-off to @coordinator, and the acceptance run of `pytest -q` passes. The measures go to the run's `.pi/swarms/<run-id>/results.json` under `bench`, and to `bench/results/<provider>-<model>/e2e.json` with the plan and the full board.

## Running it

Requirements: Node 22.19+, `npm ci`, the pins in Pi's `models.json` (copy [models.example.json](models.example.json) into `~/.pi/agent/models.json` or merge it), `HF_TOKEN`, and a Python with pytest for the end-to-end run.

```sh
for pin in wafer cerebras tenstorrent; do
  node --experimental-transform-types bench/smoke.ts \
    --provider huggingface --model Qwen/Qwen3.8-27B:$pin --trials 10 --out bench/results
done
# Then once per pin that passes the smoke screen:
node --experimental-transform-types bench/e2e.ts \
  --provider huggingface --model Qwen/Qwen3.8-27B:$pin --out bench/results --python .venv/bin/python
```

Every run records its cost: token cost from the provider's published rates for hosted pins, and wall time at the GPU's hourly price (`--usd-per-hour`) for llama.cpp.

## Results

To be filled in from `bench/results/*/summary.json` and `e2e.json`.

| Backend                             | Smoke passes | Transport errors | Malformed or missing calls | Smoke cost | E2E | E2E cost | E2E wall time |
| ----------------------------------- | ------------ | ---------------- | -------------------------- | ---------- | --- | -------- | ------------- |
| `:wafer`                            |              |                  |                            |            |     |          |               |
| `:cerebras`                         |              |                  |                            |            |     |          |               |
| `:tenstorrent`                      |              |                  |                            |            |     |          |               |
| llama.cpp `UD-Q4_K_M` on a100-large |              |                  |                            |            |     |          |               |
