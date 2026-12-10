// Smoke matrix for one pinned model: N fresh two-member swarms on the real provider.
// Each trial checks the protocol, not coding skill: briefs are handled, the board is read,
// members park with swarm_wait as the sole final call, parked members make no requests,
// a repeated mention gives one wake, and mentions in code or of unknown names wake nobody.
//
//   node --experimental-transform-types bench/smoke.ts \
//     --provider huggingface --model Qwen/Qwen3.8-27B:wafer --trials 10 --out bench/results
//
// Trials whose JSON already exists are skipped (pass --force to rerun them).
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SwarmController } from "../src/controller/controller.ts";
import type { RpcEvent } from "../src/controller/rpc.ts";
import { DEFAULT_POLICY } from "../src/policy.ts";
import type { BoardEntry, MemberId, SwarmPlan } from "../src/types.ts";
import {
	args,
	commitOf,
	label,
	loadModel,
	MEMBER_EXT,
	median,
	PI_CLI,
	sleep,
	tmpRepo,
	until,
	writeJson,
} from "./lib.ts";

const opt = args();
const provider = opt.provider ?? "huggingface";
const modelId = opt.model ?? "Qwen/Qwen3.8-27B:wafer";
const trials = Number(opt.trials ?? 10);
const out = join(opt.out ?? "bench/results", label(provider, modelId));
const phaseMs = Number(opt["phase-timeout"] ?? 240) * 1000;
const quietMs = Number(opt["quiet-ms"] ?? 15_000);
const model = loadModel(provider, modelId);
// The commit the trials run, read before they start.
const commit = commitOf();
// Self-hosted runs pay for the GPU, not tokens: --usd-per-hour prices each trial by wall time.
const usdPerHour = Number(opt["usd-per-hour"] ?? 0);

interface Turn {
	tools: string[];
	finalTools: string[];
}

/** Counts requests, tool calls, tool errors and transport errors per member from RPC events. */
class Recorder {
	requests = new Map<MemberId, number>();
	turns = new Map<MemberId, Turn[]>();
	toolErrors: { member: MemberId; tool: string; text: string }[] = [];
	transport: { member: MemberId; error: string }[] = [];
	private current = new Map<MemberId, { tools: string[]; last: string[] }>();

	on = (member: MemberId, e: RpcEvent) => {
		const cur = this.current.get(member) ?? { tools: [], last: [] };
		this.current.set(member, cur);
		const msg = e.message as
			| { role?: string; content?: { type?: string; name?: string }[]; stopReason?: string; errorMessage?: string }
			| undefined;
		if (e.type === "message_start" && msg?.role === "assistant") {
			this.requests.set(member, (this.requests.get(member) ?? 0) + 1);
		} else if (e.type === "message_end" && msg?.role === "assistant") {
			const names = (msg.content ?? []).filter((c) => c.type === "toolCall").map((c) => c.name ?? "?");
			cur.tools.push(...names);
			cur.last = names;
			if (msg.stopReason === "error") this.transport.push({ member, error: msg.errorMessage ?? "error" });
		} else if (e.type === "tool_execution_end" && e.isError) {
			const result = e.result as { content?: { text?: string }[] } | undefined;
			this.toolErrors.push({ member, tool: String(e.toolName), text: result?.content?.[0]?.text?.slice(0, 300) ?? "" });
		} else if (e.type === "agent_settled") {
			const list = this.turns.get(member) ?? [];
			list.push({ tools: cur.tools, finalTools: cur.last });
			this.turns.set(member, list);
			this.current.set(member, { tools: [], last: [] });
		}
	};

	totalRequests = () => [...this.requests.values()].reduce((a, b) => a + b, 0);
	allTurns = () => [...this.turns.values()].flat();
}

function plan(token: string): SwarmPlan {
	return {
		id: "smoke",
		goal: "Protocol smoke test: pass a message along the board and park.",
		model,
		boardPath: ".pi/swarms/smoke/",
		members: [
			{ id: "coordinator", role: "coordinator", workspace: { kind: "session" }, brief: "the harness" },
			{
				id: "worker-1",
				role: "worker",
				workspace: { kind: "worktree", branch: "swarm/worker-1" },
				brief: `Smoke test, no coding. Call post_message once with a message that @mentions @verifier and contains the text "ping ${token}". Then call swarm_wait.`,
			},
			{
				id: "verifier",
				role: "verifier",
				workspace: { kind: "readonly" },
				brief: `Smoke test, no coding. When @worker-1 pings you, call post_message once with a message to @coordinator containing "pong ${token}". Then call swarm_wait.`,
			},
			{ id: "monitor", role: "monitor", workspace: { kind: "none" }, brief: "rules" },
		],
	};
}

async function trial(n: number): Promise<Record<string, unknown>> {
	const token = randomBytes(3).toString("hex");
	const token2 = randomBytes(3).toString("hex");
	const cwd = tmpRepo("swarm-smoke-");
	const rec = new Recorder();
	const toCoordinator: BoardEntry[] = [];
	const t0 = Date.now();
	const checks: Record<string, boolean> = {};
	let failure: string | undefined;
	const c: SwarmController = new SwarmController({
		cwd,
		plan: plan(token),
		policy: { ...DEFAULT_POLICY },
		pi: { command: process.execPath, args: [PI_CLI] },
		memberExtension: MEMBER_EXT,
		onMemberEvent: rec.on,
		// The harness is the coordinator: take the posts and settle the admitted turn at once.
		onCoordinatorMention: (e, o) => {
			toCoordinator.push(...e);
			if (o.triggerTurn) setTimeout(() => c.setCoordinatorBusy(false), 0);
		},
	});
	const member = (id: string) => c.snapshot().members.find((m) => m.id === id)!;
	const parked = () =>
		c.snapshot().members.every((m) => m.role === "coordinator" || m.role === "monitor" || m.state === "waiting");
	try {
		await c.start();
		// A: the brief goes worker-1 → verifier → coordinator.
		await until(
			() => toCoordinator.some((e) => e.from === "verifier" && e.text.includes(`pong ${token}`)),
			phaseMs,
			"pong",
		);
		const posts = c.board.entries;
		checks.briefHandled = posts.some(
			(p) => p.from === "worker-1" && p.to.includes("verifier") && p.text.includes(`ping ${token}`),
		);
		await until(parked, phaseMs, "park after brief");
		// Turn records land at agent_settled, so check reads only once both have parked.
		checks.boardRead = (rec.turns.get("verifier") ?? []).some((t) => t.tools.includes("read_board"));
		// B: parked members make no requests.
		let before = rec.totalRequests();
		await sleep(quietMs);
		checks.quietWhileParked = rec.totalRequests() === before;
		// C: a repeated mention gives one wake.
		const wakes = member("worker-1").wakes;
		const ask = `@worker-1 reply to @coordinator with "ack ${token2}" using post_message, then call swarm_wait.`;
		c.post({ text: ask });
		c.post({ text: ask });
		await until(
			() => toCoordinator.some((e) => e.from === "worker-1" && e.text.includes(`ack ${token2}`)),
			phaseMs,
			"ack",
		);
		await until(parked, phaseMs, "park after ack");
		await sleep(2000);
		checks.oneWakeForRepeat = member("worker-1").wakes === wakes + 1;
		// D: mentions in code and unknown names wake nobody.
		before = rec.totalRequests();
		const wakesBefore = c
			.snapshot()
			.members.map((m) => m.wakes)
			.join();
		c.post({ text: "Reference only, no action needed: `@worker-1` in code, and @nobody." });
		await sleep(quietMs);
		checks.noFalseWakes =
			rec.totalRequests() === before &&
			c
				.snapshot()
				.members.map((m) => m.wakes)
				.join() === wakesBefore;
		// Every turn ends with swarm_wait as its only tool call.
		checks.parkedWithSwarmWait = rec
			.allTurns()
			.every((t) => t.finalTools.length === 1 && t.finalTools[0] === "swarm_wait");
	} catch (err) {
		failure = (err as Error).message;
	}
	const results = await c.stop().catch(() => c.results);
	const turns = rec.allTurns();
	const toolCalls = turns.reduce((a, t) => a + t.tools.length, 0);
	const missingWait = turns.filter((t) => !t.finalTools.includes("swarm_wait")).length;
	const malformed = rec.toolErrors.filter(
		(e) =>
			["post_message", "read_board", "swarm_wait"].includes(e.tool) ||
			/unknown|not found|validat|invalid/i.test(e.text),
	).length;
	const outcome = rec.transport.length
		? "transport_error"
		: !failure && Object.values(checks).every(Boolean)
			? "pass"
			: "fail";
	return {
		trial: n,
		outcome,
		failure,
		checks,
		model: modelId,
		provider,
		wallMs: Date.now() - t0,
		requests: Object.fromEntries(rec.requests),
		turns: turns.length,
		toolCalls,
		expectedCalls: toolCalls + missingWait,
		malformed,
		missingWait,
		toolErrors: rec.toolErrors,
		transportErrors: rec.transport,
		costUsd: results?.totals.costUsd ?? 0,
		...(usdPerHour ? { gpuCostUsd: ((Date.now() - t0) / 3_600_000) * usdPerHour } : {}),
		usage: results?.members,
		runDir: c.runDir,
	};
}

const summary: Record<string, unknown>[] = [];
for (let n = 1; n <= trials; n++) {
	const file = join(out, `trial-${String(n).padStart(2, "0")}.json`);
	if (existsSync(file) && !opt.force) {
		summary.push(JSON.parse(readFileSync(file, "utf8")));
		console.log(`trial ${n}: kept ${file}`);
		continue;
	}
	const r = await trial(n);
	writeJson(file, r);
	summary.push(r);
	console.log(
		`trial ${n}: ${r.outcome}${r.failure ? ` (${r.failure})` : ""} · $${(r.costUsd as number).toFixed(4)} · ${Math.round((r.wallMs as number) / 1000)} s`,
	);
}

const pick = (k: string) => summary.map((r) => r[k] as number);
const agg = {
	model: modelId,
	provider,
	commit,
	date: new Date().toISOString(),
	trials: summary.length,
	passed: summary.filter((r) => r.outcome === "pass").length,
	failed: summary.filter((r) => r.outcome === "fail").length,
	transportErrors: summary.filter((r) => r.outcome === "transport_error").length,
	toolCalls: pick("toolCalls").reduce((a, b) => a + b, 0),
	expectedCalls: pick("expectedCalls").reduce((a, b) => a + b, 0),
	malformedOrMissing: pick("malformed").reduce((a, b) => a + b, 0) + pick("missingWait").reduce((a, b) => a + b, 0),
	medianWallS: Math.round(median(pick("wallMs")) / 1000),
	costUsd: pick("costUsd").reduce((a, b) => a + b, 0),
	...(usdPerHour ? { gpuCostUsd: pick("gpuCostUsd").reduce((a, b) => a + (b ?? 0), 0), usdPerHour } : {}),
};
writeJson(join(out, "summary.json"), agg);
console.log(
	`${modelId}: ${agg.passed}/${agg.trials} passed, ${agg.transportErrors} transport errors, ${agg.malformedOrMissing}/${agg.expectedCalls} malformed or missing tool calls, $${agg.costUsd.toFixed(4)}`,
);
