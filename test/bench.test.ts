// The campaign harnesses (bench/) run end to end against the local stub: no paid calls.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Script, StubModel, stubAgentEnv } from "./helpers/stub-model.ts";

const last = (all: string, re: RegExp) => [...all.matchAll(re)].at(-1)?.[1];
const REF = resolve("test/fixtures/gguf-peek-reference");

// Smoke: worker-1 pings the verifier, the verifier pongs the coordinator, worker-1 acks on request.
const smoke: Script = (r) => {
	const all = JSON.stringify(r.messages);
	if (r.step === 0) return { tool: "read_board" };
	if (r.step === 1 && r.member === "worker-1") {
		const ack = r.turn > 0 ? last(all, /ack ([0-9a-f]{6})/g) : undefined;
		return ack
			? { tool: "post_message", args: { text: `@coordinator ack ${ack}` } }
			: { tool: "post_message", args: { text: `@verifier ping ${last(all, /ping ([0-9a-f]{6})/g)}` } };
	}
	if (r.step === 1)
		return { tool: "post_message", args: { text: `@coordinator pong ${last(all, /ping ([0-9a-f]{6})/g)}` } };
	return { tool: "swarm_wait" };
};

// End to end: the coordinator plans two workers and a verifier; the workers write and commit the
// reference implementation; the verifier signs off once both are posted; the coordinator finishes.
const e2e: Script = (r) => {
	const seen = JSON.stringify(r.messages);
	if (r.member === "coordinator") {
		if (r.turn === 0 && r.step === 0)
			return {
				tool: "swarm_plan",
				args: {
					id: "gguf-peek",
					goal: "gguf-peek",
					members: [
						{ id: "worker-1", role: "worker", brief: "reader" },
						{ id: "worker-2", role: "worker", brief: "cli" },
						{ id: "verifier", role: "verifier", brief: "verify" },
					],
				},
			};
		if (r.lastUser.includes("signed off:") && r.step === 0) return { tool: "swarm_finish", args: { summary: "Done." } };
		return { text: "ok" };
	}
	if (r.step === 0) return { tool: "read_board" };
	if (r.member.startsWith("worker") && r.turn === 0) {
		const file = r.member === "worker-1" ? "reader.py" : "__main__.py";
		if (r.step === 1)
			return { tool: "write", args: { path: `gguf_peek/${file}`, content: readFileSync(join(REF, file), "utf8") } };
		if (r.step === 2) return { tool: "bash", args: { command: "git add -A && git commit -qm work" } };
		if (r.step === 3) return { tool: "post_message", args: { text: `${file} ready, @verifier` } };
	}
	if (
		r.member === "verifier" &&
		r.step === 1 &&
		seen.includes("reader.py ready") &&
		seen.includes("__main__.py ready") &&
		!seen.includes("signed off")
	)
		return { tool: "post_message", args: { text: "@coordinator signed off: all tests pass." } };
	return { tool: "swarm_wait" };
};

let script: Script = smoke;
const stub = new StubModel((r) => script(r));
let env: Record<string, string>;

beforeAll(async () => {
	env = stubAgentEnv(mkdtempSync(join(tmpdir(), "swarm-bench-")), await stub.start());
});
afterAll(() => stub.stop());

const run = (file: string, args: string[]) =>
	new Promise<string>((done, fail) => {
		const p = spawn(process.execPath, ["--experimental-transform-types", "--no-warnings", file, ...args], {
			env: { PATH: process.env.PATH, ...env },
		});
		let out = "";
		p.stdout.on("data", (d) => {
			out += d;
		});
		p.stderr.on("data", (d) => {
			out += d;
		});
		p.on("exit", (code) => (code === 0 ? done(out) : fail(new Error(`${file} exited ${code}: ${out}`))));
	});

const hasPytest = (() => {
	try {
		execFileSync("python3", ["-m", "pytest", "--version"], { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
})();

describe("campaign harnesses", () => {
	it("smoke: a protocol-following model passes every check and costs are recorded", async () => {
		script = smoke;
		const out = mkdtempSync(join(tmpdir(), "swarm-smoke-out-"));
		await run("bench/smoke.ts", ["--trials", "1", "--quiet-ms", "2000", "--usd-per-hour", "2.5", "--out", out]);
		const dir = join(out, "huggingface-Qwen-Qwen3.8-27B-wafer");
		const trial = JSON.parse(readFileSync(join(dir, "trial-01.json"), "utf8"));
		expect(trial.outcome).toBe("pass");
		expect(Object.values(trial.checks).every(Boolean)).toBe(true);
		expect(trial.malformed + trial.missingWait).toBe(0);
		const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
		expect(summary).toMatchObject({ trials: 1, passed: 1, transportErrors: 0, malformedOrMissing: 0 });
		expect(summary.costUsd).toBeGreaterThan(0);
		expect(summary.gpuCostUsd).toBeGreaterThan(0);
	}, 120_000);

	it.skipIf(!hasPytest)(
		"e2e: merges the worker branches and passes the acceptance tests",
		async () => {
			script = e2e;
			const out = mkdtempSync(join(tmpdir(), "swarm-e2e-out-"));
			await run("bench/e2e.ts", ["--timeout", "2", "--out", out]);
			const r = JSON.parse(readFileSync(join(out, "huggingface-Qwen-Qwen3.8-27B-wafer", "e2e.json"), "utf8"));
			expect(r).toMatchObject({ outcome: "pass", finished: true, verifierSignedOff: true, userInput: 0 });
			expect(r.candidate).toEqual({ merged: ["worker-1", "worker-2"], conflicts: [], uncommitted: [] });
			expect(r.pytest.acceptance.ok).toBe(true);
			const results = JSON.parse(readFileSync(join(r.runDir, "results.json"), "utf8"));
			expect(results.bench.outcome).toBe("pass");
		},
		180_000,
	);
});
