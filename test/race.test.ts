// bench/race.ts end to end against the local stub, in both modes: no paid calls. The stub's
// agents land a partial `head`, so the hidden scorer gives a small, nonzero score.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Script, StubModel, stubAgentEnv } from "./helpers/stub-model.ts";

const HEAD = readFileSync(resolve("test/fixtures/race/head.py"), "utf8");

const script: Script = (r) => {
	if (r.system.includes("working alone")) {
		if (r.turn > 0) return { text: "Nothing more to do." };
		if (r.step === 0) return { tool: "write", args: { path: "bin/head", content: HEAD } };
		if (r.step === 1)
			return { tool: "bash", args: { command: "chmod +x bin/head && git add -A && git commit -qm head" } };
		return { text: "Done." };
	}
	if (r.member === "coordinator") return { text: "ok" };
	if (r.step === 0) return { tool: "read_board" };
	const branch = /git push \. HEAD:(\S+?)`/.exec(r.system)?.[1];
	if (r.member === "worker-1" && r.turn === 0) {
		if (r.step === 1) return { tool: "write", args: { path: "bin/head", content: HEAD } };
		if (r.step === 2)
			return {
				tool: "bash",
				args: { command: `chmod +x bin/head && git add -A && git commit -qm head && git push . HEAD:${branch}` },
			};
		if (r.step === 3) return { tool: "post_message", args: { text: "landed head, @verifier" } };
	}
	return { tool: "swarm_wait" };
};

const stub = new StubModel(script);
let env: Record<string, string>;
beforeAll(async () => {
	env = stubAgentEnv(mkdtempSync(join(tmpdir(), "swarm-race-")), await stub.start());
});
afterAll(() => stub.stop());

const race = (mode: string, out: string) =>
	new Promise<Record<string, unknown>>((done, fail) => {
		const p = spawn(
			process.execPath,
			[
				"--experimental-transform-types",
				"--no-warnings",
				"bench/race.ts",
				"--mode",
				mode,
				"--minutes",
				"0.3",
				"--warn",
				"0.15",
				"--final",
				"0.1",
				"--snapshot",
				"0.05",
				"--keep-going-gap",
				"2",
				"--workers",
				"2",
				"--out",
				out,
			],
			{ env: { PATH: process.env.PATH, ...env } },
		);
		let log = "";
		p.stdout.on("data", (d) => {
			log += d;
		});
		p.stderr.on("data", (d) => {
			log += d;
		});
		p.on("exit", (code) => {
			if (code !== 0) return fail(new Error(`race ${mode} exited ${code}: ${log}`));
			const dir = join(out, "mini-coreutils", "huggingface-Qwen-Qwen3.8-27B-wafer");
			const run = readdirSync(dir).find((d) => d.startsWith(mode))!;
			done(JSON.parse(readFileSync(join(dir, run, "race.json"), "utf8")));
		});
	});

const hasGnu = (() => {
	try {
		return execFileSync("/usr/bin/head", ["--version"]).toString().includes("GNU");
	} catch {
		return false;
	}
})();

const score = (tree: string, ...flags: string[]) =>
	JSON.parse(execFileSync("python3", ["bench/tasks/coreutils/score.py", tree, ...flags], { encoding: "utf8" }));

describe.skipIf(!hasGnu)("coreutils scorer", () => {
	it("gives the reference itself full marks, and zero to code that runs it", () => {
		const tree = mkdtempSync(join(tmpdir(), "score-"));
		mkdirSync(join(tree, "bin"));
		for (const t of ["wc", "head", "tail", "cut", "sort", "uniq", "tr", "nl"]) {
			writeFileSync(join(tree, "bin", t), `#!/bin/sh\nexec /usr/bin/${t} "$@"\n`, { mode: 0o755 });
		}
		expect(score(tree, "--allow-shell")).toMatchObject({ score: 1, passed: 480, total: 480 });
		const dq = score(tree);
		expect(dq.score).toBe(0);
		expect(dq.disqualified).toMatch(/^bin\/(\w+): \/bin\/\1$/);
	}, 60_000);

	it("scores a partial Python head without disqualifying its shebang", () => {
		const tree = mkdtempSync(join(tmpdir(), "score-"));
		mkdirSync(join(tree, "bin"));
		writeFileSync(join(tree, "bin", "head"), HEAD, { mode: 0o755 });
		const r = score(tree);
		expect(r.disqualified).toBeUndefined();
		expect(r.perTool.head).toBeGreaterThan(0.1);
		expect(r.perTool.wc).toBe(0);
	}, 60_000);
});

describe.skipIf(!hasGnu)("race harness", () => {
	it("solo: snapshots the workspace over time and scores it", async () => {
		const r = await race("solo", mkdtempSync(join(tmpdir(), "race-out-")));
		const series = r.series as { minute: number; score: number }[];
		expect(series.length).toBeGreaterThan(2);
		expect(series[0]!.score).toBe(0);
		expect(r.finalScore).toBeGreaterThan(0);
		expect(r.finalScore).toBeLessThan(0.1);
		expect((r.finalPerTool as Record<string, number>).head).toBeGreaterThan(0.1);
		expect(r.costUsd).toBeGreaterThan(0);
		expect(r.requests).toBeGreaterThan(3);
	}, 120_000);

	it("swarm: scores the shared branch and stops at the time limit", async () => {
		const r = await race("swarm", mkdtempSync(join(tmpdir(), "race-out-")));
		expect(r).toMatchObject({ mode: "swarm", workers: 2, outcome: "stopped", summary: "Time limit reached" });
		expect(r.finalScore).toBeGreaterThan(0);
		expect((r.timeToTarget as Record<string, number | null>)["0.25"]).toBeNull();
		expect(r.silent).toEqual(["worker-2", "verifier"]);
		expect((r.members as Record<string, { posts: number }>)["worker-1"]!.posts).toBe(1);
		expect(r.userInput).toEqual([]);
	}, 180_000);
});
