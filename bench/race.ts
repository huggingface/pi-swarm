// Solo against swarm on one task, model and pin, with the same wall-clock budget.
//
//   node --experimental-transform-types bench/race.ts --mode solo|swarm --task coreutils \
//     --provider huggingface --model Qwen/Qwen3.8-27B:wafer --minutes 60 --out bench/results
//
// solo: one Pi agent with the SWARM.md solo sections, sent back to work with solo-keep-going
// whenever it stops early, warned `--warn` minutes before the end and given the final message at
// the deadline. Its submission is its workspace (committed or not).
// swarm: a coordinator Pi with the extension starts the task's fixed plan (`--workers` workers and
// a verifier) with /swarm plan, under a policy with the time limit, warning and keep-going. Its
// submission is the run's shared branch.
// Both get `--final` minutes (default 3) after the deadline to land work. Every `--snapshot` minutes the harness
// records the submission's commit; afterwards it scores each snapshot with the task's hidden scorer.
//
// A/B: `--swarm-md a.md[,b.md]` lays SWARM.md files over the bundled one (PI_SWARM_MD), and
// `--tools-md t.md` adds one with only tool sections on top. `--label` names the variant;
// `--policy p.json` adds swarm.json keys (board rules, maxActiveTurns).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { RpcChild, type RpcEvent } from "../src/controller/rpc.ts";
import { loadPrompts, section } from "../src/prompts.ts";
import { args, commitOf, INDEX_EXT, label, loadModel, PI_CLI, sleep, tmpRepo, writeJson } from "./lib.ts";
import { type Score, TASKS } from "./tasks.ts";

const opt = args();
const mode = opt.mode;
if (mode !== "solo" && mode !== "swarm") throw new Error("--mode solo|swarm is required");
const task = TASKS[opt.task ?? "coreutils"];
if (!task) throw new Error(`unknown --task ${opt.task}; tasks: ${Object.keys(TASKS).join(", ")}`);
const provider = opt.provider ?? "huggingface";
const modelId = opt.model ?? "Qwen/Qwen3.8-27B:wafer";
const minutes = Number(opt.minutes ?? 60);
const warn = Number(opt.warn ?? 10);
const snapshotMs = Number(opt.snapshot ?? 5) * 60_000;
const workers = Number(opt.workers ?? 3);
const python = opt.python ?? "python3";
const variant = opt.label ?? "default";
const usdPerHour = Number(opt["usd-per-hour"] ?? 0);
const targets = (opt.targets ?? "0.25,0.5,0.75,0.9").split(",").map(Number);
const finalMinutes = Number(opt.final ?? 3);
const keepGoingGapMs = Number(opt["keep-going-gap"] ?? 20) * 1000;
const graceMs = finalMinutes * 60_000;
const mdFiles = [...(opt["swarm-md"]?.split(",") ?? []), ...(opt["tools-md"] ? [opt["tools-md"]] : [])].map((f) =>
	resolve(f),
);
loadModel(provider, modelId);

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "");
const runOut = resolve(opt.out ?? "bench/results", task.id, label(provider, modelId), `${mode}-${variant}-${stamp}`);
const repo = tmpRepo(`race-${mode}-`, task.fixture);
const env: NodeJS.ProcessEnv = {
	...process.env,
	PI_SWARM_PI: PI_CLI,
	...(mdFiles.length ? { PI_SWARM_MD: mdFiles.join(delimiter) } : {}),
};
const prompts = loadPrompts(repo, env);
const g = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8", env: { ...process.env } }).trim();

const t0 = Date.now();
const deadline = t0 + minutes * 60_000;
const minuteOf = (t: number) => Math.round(((t - t0) / 60_000) * 100) / 100;
const snapshots: { minute: number; commit: string }[] = [];
const counters = { requests: 0, toolErrors: 0, transport: [] as string[] };
const count = (e: RpcEvent) => {
	const msg = e.message as { role?: string; stopReason?: string; errorMessage?: string } | undefined;
	if (e.type === "message_start" && msg?.role === "assistant") counters.requests++;
	if (e.type === "message_end" && msg?.stopReason === "error") counters.transport.push(msg.errorMessage ?? "error");
	if (e.type === "tool_execution_end" && e.isError) counters.toolErrors++;
};

/** The workspace as a commit, untracked files included, without touching the agent's index. */
function snapshotWorkspace(): string {
	const index = join(mkdtempSync(join(tmpdir(), "race-index-")), "index");
	const genv = { ...process.env, GIT_INDEX_FILE: index };
	const run = (...a: string[]) => execFileSync("git", a, { cwd: repo, encoding: "utf8", env: genv }).trim();
	run("read-tree", "HEAD");
	run("add", "-A", "--", ".", ":!.pi");
	const tree = run("write-tree");
	const commit = execFileSync("git", ["commit-tree", tree, "-p", "HEAD", "-m", "bench snapshot"], {
		cwd: repo,
		encoding: "utf8",
		env: {
			...genv,
			GIT_AUTHOR_NAME: "bench",
			GIT_AUTHOR_EMAIL: "bench@example.com",
			GIT_COMMITTER_NAME: "bench",
			GIT_COMMITTER_EMAIL: "bench@example.com",
		},
	}).trim();
	run("update-ref", `refs/bench/${snapshots.length}`, commit);
	return commit;
}

async function runSolo(): Promise<Record<string, unknown>> {
	const vars = { goal: task!.goal, workspace: `your git repository at ${repo}.` };
	const system = section(prompts, "solo", vars) ?? "";
	let busy = false;
	let exited = false;
	const child = new RpcChild({
		command: process.execPath,
		args: [
			PI_CLI,
			"--mode",
			"rpc",
			"--no-extensions",
			"--no-skills",
			"--no-prompt-templates",
			"--no-themes",
			"--provider",
			provider,
			"--model",
			modelId,
			"--session-dir",
			join(runOut, "session"),
			"--append-system-prompt",
			system,
		],
		cwd: repo,
		env,
		timeoutMs: 120_000,
		onEvent: (e) => {
			count(e);
			if (e.type === "agent_start") busy = true;
			if (e.type === "agent_settled") busy = false;
		},
		onExit: () => {
			exited = true;
		},
	});
	child.start();
	await child.send({ type: "get_state" });
	const say = async (text: string) => {
		if (busy) await child.send({ type: "prompt", message: text, streamingBehavior: "steer" });
		else {
			busy = true;
			await child.prompt(text);
		}
	};
	await say(`${task!.goal}\n\nRead TASK.md first.`);
	let warned = false;
	let lastNudge = Date.now();
	let finalAt: number | undefined;
	let nextSnap = t0;
	for (;;) {
		const now = Date.now();
		if (now >= nextSnap) {
			snapshots.push({ minute: minuteOf(now), commit: snapshotWorkspace() });
			nextSnap += snapshotMs;
		}
		if (exited) break;
		if (finalAt !== undefined) {
			if (!busy || now - finalAt >= graceMs) break;
		} else if (now >= deadline) {
			finalAt = now;
			const text = section(prompts, "solo-final", vars);
			if (text) await say(text);
		} else if (!warned && now >= deadline - warn * 60_000) {
			warned = true;
			const text = section(prompts, "solo-time-warning", { ...vars, minutes: Math.round((deadline - now) / 60_000) });
			if (text) await say(text);
		} else if (!busy && now - lastNudge >= keepGoingGapMs) {
			// Back to work, but at most once per gap, so a model that stops at once cannot spin.
			lastNudge = now;
			const text = section(prompts, "solo-keep-going", vars);
			if (text) await say(text);
		}
		await sleep(1000);
	}
	if (busy) await child.abort().catch(() => {});
	const stats = await child.stats().catch(() => undefined);
	await child.stop(3000);
	snapshots.push({ minute: minuteOf(Date.now()), commit: snapshotWorkspace() });
	return {
		tokens: stats?.tokens,
		costUsd: stats?.cost ?? 0,
		requests: counters.requests,
		toolErrors: counters.toolErrors,
		transportErrors: counters.transport,
	};
}

async function runSwarm(): Promise<Record<string, unknown>> {
	const extra = opt.policy ? JSON.parse(readFileSync(resolve(opt.policy), "utf8")) : {};
	writeJson(join(repo, ".pi", "swarm.json"), {
		maxActiveTurns: workers + 2,
		timeLimitMinutes: minutes,
		warnMinutes: warn,
		finalMinutes,
		keepGoing: true,
		...extra,
	});
	const planFile = join(runOut, "team.json");
	writeJson(planFile, task!.plan(workers));
	const child = spawn(
		process.execPath,
		[
			PI_CLI,
			"--mode",
			"rpc",
			"--session-dir",
			join(runOut, "coordinator-session"),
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
	let settled = 0;
	let busy = false;
	let stderr = "";
	let buf = "";
	const userInput: string[] = [];
	child.stderr.on("data", (d) => {
		stderr = (stderr + d).slice(-4000);
	});
	const send = (o: unknown) => child.stdin.write(`${JSON.stringify(o)}\n`);
	child.stdout.on("data", (d) => {
		buf += d;
		for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
			const line = buf.slice(0, i);
			buf = buf.slice(i + 1);
			let rec: RpcEvent & { method?: string; id?: string; title?: string; options?: string[] };
			try {
				rec = JSON.parse(line);
			} catch {
				continue;
			}
			count(rec);
			if (rec.type === "agent_start") busy = true;
			if (rec.type === "agent_settled") {
				busy = false;
				settled++;
			}
			if (rec.type !== "extension_ui_request" || !["select", "confirm", "input", "editor"].includes(rec.method ?? ""))
				continue;
			const approve = rec.method === "select" && rec.title?.startsWith("Start swarm");
			if (!approve) userInput.push(rec.title ?? rec.method ?? "");
			send({
				type: "extension_ui_response",
				id: rec.id,
				...(approve ? { value: rec.options?.[0] } : { cancelled: true }),
			});
		}
	});
	send({ id: "plan", type: "prompt", message: `/swarm plan ${planFile}` });
	const runDir = () => {
		const dir = join(repo, ".pi", "swarms");
		const run = existsSync(dir) ? readdirSync(dir).find((r) => existsSync(join(dir, r, "plan.json"))) : undefined;
		return run ? join(dir, run) : undefined;
	};
	const results = () => {
		const d = runDir();
		return d && existsSync(join(d, "results.json"))
			? JSON.parse(readFileSync(join(d, "results.json"), "utf8"))
			: undefined;
	};
	let branch: string | undefined;
	let nextSnap = t0;
	let stopSent = false;
	for (;;) {
		const now = Date.now();
		if (!branch && runDir()) branch = JSON.parse(readFileSync(join(runDir()!, "plan.json"), "utf8")).branch;
		if (branch && now >= nextSnap) {
			snapshots.push({ minute: minuteOf(now), commit: g("rev-parse", branch) });
			nextSnap += snapshotMs;
		}
		if (results()?.outcome && settled > 0 && !busy) break;
		if (child.exitCode !== null) break;
		if (!stopSent && now > deadline + graceMs + 5 * 60_000) {
			stopSent = true;
			send({ id: "abort", type: "abort" });
			send({ id: "stop", type: "prompt", message: "/swarm stop" });
		}
		if (now > deadline + graceMs + 10 * 60_000) break;
		await sleep(1000);
	}
	if (branch) snapshots.push({ minute: minuteOf(Date.now()), commit: g("rev-parse", branch) });
	child.stdin.end();
	child.kill("SIGTERM");
	const res = results();
	const dir = runDir();
	if (dir)
		for (const f of ["board.jsonl", "results.json", "plan.json"])
			if (existsSync(join(dir, f))) writeFileSync(join(runOut, f), readFileSync(join(dir, f)));
	return {
		branch,
		outcome: res?.outcome,
		summary: res?.summary,
		tokens: res?.totals,
		costUsd: res?.totals?.costUsd ?? 0,
		members: res?.members,
		silent: res?.silent,
		posts: res?.posts,
		stalls: res?.stalls?.length,
		coordinatorRequests: counters.requests,
		coordinatorToolErrors: counters.toolErrors,
		transportErrors: counters.transport,
		userInput,
		stderrTail: child.exitCode ? stderr : undefined,
	};
}

const run: Record<string, unknown> & { costUsd?: number } = mode === "solo" ? await runSolo() : await runSwarm();
const end = Date.now();

// Score every snapshot; identical commits share one score.
const scored = new Map<string, Score>();
const series = snapshots.map((s) => {
	let sc = scored.get(s.commit);
	if (!sc) {
		const tree = mkdtempSync(join(tmpdir(), "race-tree-"));
		execFileSync("sh", ["-c", `git -C '${repo}' archive '${s.commit}' | tar -x -C '${tree}'`]);
		sc = task.score(tree, python);
		rmSync(tree, { recursive: true, force: true });
		scored.set(s.commit, sc);
	}
	return { ...s, score: sc.score, passed: sc.passed, ...(sc.disqualified ? { disqualified: sc.disqualified } : {}) };
});
const final = series.at(-1);
const timeToTarget = Object.fromEntries(targets.map((t) => [t, series.find((s) => s.score >= t)?.minute ?? null]));
const out = {
	task: task.id,
	mode,
	variant,
	provider,
	model: modelId,
	minutes,
	warnMinutes: warn,
	finalMinutes,
	...(mode === "swarm" ? { workers } : {}),
	prompts: { sources: prompts.sources, hash: prompts.hash },
	harnessCommit: commitOf(),
	startedAt: new Date(t0).toISOString(),
	wallMs: end - t0,
	finalScore: final?.score ?? 0,
	finalPerTool: final ? scored.get(final.commit)?.perTool : undefined,
	timeToTarget,
	series,
	...run,
	...(usdPerHour ? { gpuCostUsd: ((end - t0) / 3_600_000) * usdPerHour } : {}),
	repo,
};
writeJson(join(runOut, "race.json"), out);
console.log(
	`${task.id} ${mode} (${variant}) on ${modelId}: final ${(out.finalScore * 100).toFixed(1)}% · time to ${targets.map((t) => `${t}: ${timeToTarget[t] ?? "–"}`).join(", ")} min · $${(run.costUsd ?? 0).toFixed(4)} · ${runOut}`,
);
