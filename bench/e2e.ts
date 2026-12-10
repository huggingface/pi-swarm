// End-to-end gguf-peek run for one pinned model: a coordinator Pi in RPC mode plans the swarm
// with /swarm, the harness approves the plan, and the swarm builds the tool from the same starting
// commit. Afterwards the harness merges the worker branches into a candidate, adds the hidden
// acceptance tests and runs pytest -q.
//
//   node --experimental-transform-types bench/e2e.ts \
//     --provider huggingface --model Qwen/Qwen3.8-27B:wafer --out bench/results
//
// Pass: the coordinator calls swarm_finish within --timeout minutes with no user input beyond
// approving the plan, the verifier signs off, and pytest -q passes on the candidate (with the
// acceptance tests). The measures go to .pi/swarms/<run-id>/results.json (key "bench") and
// <out>/<model>/e2e.json. An existing e2e.json is kept unless --force.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardEntry } from "../src/types.ts";
import { args, commitOf, INDEX_EXT, label, loadModel, PI_CLI, ROOT, sleep, tmpRepo, writeJson } from "./lib.ts";

const opt = args();
const provider = opt.provider ?? "huggingface";
const modelId = opt.model ?? "Qwen/Qwen3.8-27B:wafer";
const out = join(opt.out ?? "bench/results", label(provider, modelId));
const timeoutMs = Number(opt.timeout ?? 45) * 60_000;
const python = opt.python ?? "python3";
const outFile = join(out, "e2e.json");
// Self-hosted runs pay for the GPU, not tokens: --usd-per-hour prices the run by wall time.
const usdPerHour = Number(opt["usd-per-hour"] ?? 0);
loadModel(provider, modelId); // fail early when models.json lacks the pin

const GOAL =
	"Implement gguf-peek as specified in TASK.md. Use two workers from the same starting commit: one implements the GGUF reader in gguf_peek/reader.py with its unit tests, the other implements the CLI in gguf_peek/__main__.py with its tests. The verifier reviews both branches, runs pytest -q on them merged together, and signs off to the coordinator. Finish when the verifier has signed off.";

if (existsSync(outFile) && !opt.force) {
	console.log(`kept ${outFile} (pass --force to rerun)`);
	process.exit(0);
}

const repo = tmpRepo("swarm-e2e-", join(ROOT, "bench/fixtures/gguf-peek"));
const t0 = Date.now();
const env = { ...process.env, PI_SWARM_PI: PI_CLI };
const child = spawn(
	process.execPath,
	[
		PI_CLI,
		"--mode",
		"rpc",
		"--no-session",
		"--no-extensions",
		"-e",
		INDEX_EXT,
		"--provider",
		provider,
		"--model",
		modelId,
	],
	{ cwd: repo, env, stdio: ["pipe", "pipe", "pipe"] },
);
const uiRequests: { method: string; title?: string }[] = [];
let settled = 0;
let active = false;
let stderr = "";
let buf = "";
child.stderr.on("data", (d) => {
	stderr = (stderr + d).slice(-4000);
});
const send = (o: unknown) => child.stdin.write(`${JSON.stringify(o)}\n`);
child.stdout.on("data", (d) => {
	buf += d;
	for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
		const line = buf.slice(0, i);
		buf = buf.slice(i + 1);
		let rec: { type?: string; method?: string; id?: string; title?: string; options?: string[] };
		try {
			rec = JSON.parse(line);
		} catch {
			continue;
		}
		if (rec.type === "agent_start") active = true;
		if (rec.type === "agent_settled") {
			settled++;
			active = false;
		}
		// Only dialogs expect an answer; notify, setStatus and the like are fire-and-forget.
		if (rec.type !== "extension_ui_request" || !["select", "confirm", "input", "editor"].includes(rec.method ?? ""))
			continue;
		uiRequests.push({ method: rec.method ?? "", title: rec.title });
		// Approve the plan; anything else would need the user, so it is answered empty and recorded.
		const approve = rec.method === "select" && rec.title?.startsWith("Start swarm");
		send({
			type: "extension_ui_response",
			id: rec.id,
			...(approve ? { value: rec.options?.[0] } : { cancelled: true }),
		});
	}
});

const runDir = (): string | undefined => {
	const dir = join(repo, ".pi", "swarms");
	if (!existsSync(dir)) return undefined;
	const run = readdirSync(dir).find((r) => existsSync(join(dir, r, "plan.json")));
	return run ? join(dir, run) : undefined;
};
const results = () => {
	const d = runDir();
	return d && existsSync(join(d, "results.json"))
		? JSON.parse(readFileSync(join(d, "results.json"), "utf8"))
		: undefined;
};

send({ id: "1", type: "prompt", message: `/swarm ${GOAL}` });
let timedOut = false;
// Wait for swarm_finish and for the finishing turn to settle, so its last reply is counted.
while (!(results()?.outcome && settled > 0 && !active)) {
	if (child.exitCode !== null) break;
	if (Date.now() - t0 > timeoutMs) {
		timedOut = true;
		break;
	}
	await sleep(1000);
}
if (timedOut) {
	// Let the extension tear the swarm down and record what it has.
	send({ id: "2", type: "abort" });
	send({ id: "3", type: "prompt", message: "/swarm stop" });
	await sleep(15_000);
}
child.stdin.end();
child.kill("SIGTERM");
await sleep(2000);

const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, stdio: "pipe" }).toString().trim();
const res = results();
const dir = runDir();
const board: BoardEntry[] = dir
	? readFileSync(join(dir, "board.jsonl"), "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l))
	: [];
const plan = dir ? JSON.parse(readFileSync(join(dir, "plan.json"), "utf8")) : undefined;

// The integration candidate: main plus every worker branch. Uncommitted work left in a kept
// worktree is committed first and counted, since a member should have committed it.
const workers: { id: string; branch: string }[] = (plan?.members ?? [])
	.filter((m: { role: string }) => m.role === "worker")
	.map((m: { id: string; workspace: { branch: string } }) => ({ id: m.id, branch: m.workspace.branch }));
const uncommitted: string[] = [];
for (const w of workers) {
	const wt = dir ? join(dir, "worktrees", w.id) : "";
	if (wt && existsSync(wt) && execFileSync("git", ["status", "--porcelain"], { cwd: wt }).toString().trim()) {
		execFileSync("git", ["add", "-A"], { cwd: wt });
		execFileSync("git", ["commit", "-qm", "bench: uncommitted work left by the member"], { cwd: wt });
		uncommitted.push(w.id);
	}
}
g("checkout", "-q", "-b", "candidate", "main");
const conflicts: string[] = [];
const merged: string[] = [];
for (const w of workers) {
	try {
		g("merge", "-q", "--no-edit", w.branch);
		merged.push(w.id);
	} catch {
		g("merge", "--abort");
		conflicts.push(w.id);
	}
}
const pytest = (extra: string[]) => {
	const r = spawnSync(python, ["-m", "pytest", "-q", ...extra], { cwd: repo, encoding: "utf8", timeout: 300_000 });
	// Exit status 5 means pytest collected no tests.
	return {
		ok: r.status === 0,
		status: r.status,
		tail: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim().split("\n").slice(-15).join("\n"),
	};
};
const memberTests = pytest(["-p", "no:cacheprovider"]);
copyFileSync(
	join(ROOT, "bench/fixtures/gguf-peek-acceptance/test_zz_acceptance.py"),
	join(repo, "tests/test_zz_acceptance.py"),
);
const acceptance = pytest(["-p", "no:cacheprovider"]);

const signedOff = board.some(
	(e) =>
		e.from === "verifier" && e.to.includes("coordinator") && /sign(ed)?[ -]?off|approv|lgtm|all .*pass/i.test(e.text),
);
const finished = res?.outcome === "done" && !timedOut;
const userInput = uiRequests.filter((u) => !u.title?.startsWith("Start swarm")).length;
const bench = {
	model: modelId,
	provider,
	harnessCommit: commitOf(),
	date: new Date().toISOString(),
	outcome: finished && signedOff && acceptance.ok && userInput === 0 ? "pass" : "fail",
	finished,
	timedOut,
	verifierSignedOff: signedOff,
	userInput,
	pytest: { memberTests, acceptance },
	candidate: { merged, conflicts, uncommitted },
	stalls: res?.stalls?.length ?? 0,
	posts: board.length,
	wallMs: Date.now() - t0,
	costUsd: res?.totals?.costUsd ?? 0,
	...(usdPerHour ? { gpuCostUsd: ((Date.now() - t0) / 3_600_000) * usdPerHour } : {}),
	tokens: res?.totals ?? {},
	members: res?.members ?? {},
	repo,
	runDir: dir,
	stderrTail: child.exitCode && child.exitCode !== 0 ? stderr : undefined,
};
if (dir && res) writeJson(join(dir, "results.json"), { ...res, bench });
writeJson(outFile, { ...bench, plan, board });
console.log(
	`${modelId}: ${bench.outcome} · finished ${finished} · signed off ${signedOff} · acceptance ${acceptance.ok} · member tests ${memberTests.ok} · $${bench.costUsd.toFixed(4)} · ${Math.round(bench.wallMs / 60000)} min`,
);
