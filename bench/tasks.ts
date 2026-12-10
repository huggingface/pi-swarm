// Campaign tasks for bench/race.ts: a fixture repo, the goal, a fixed team plan and a scorer.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import type { PlanInput } from "../src/plan.ts";
import { ROOT } from "./lib.ts";

export interface Task {
	id: string;
	fixture: string;
	goal: string;
	/** The fixed team for swarm runs: `workers` workers and one verifier. */
	plan(workers: number): PlanInput;
	/** Score a checkout of the submission, from 0 to 1. */
	score(tree: string, python: string): Score;
}

export interface Score {
	score: number;
	passed: number;
	total: number;
	perTool?: Record<string, number>;
	disqualified?: string;
}

const COREUTILS = ["wc", "head", "tail", "cut", "sort", "uniq", "tr", "nl"];

/** Deal the tools out to workers round-robin, so every worker owns some and none owns all. */
export function dealTools(workers: number): string[][] {
	const out: string[][] = Array.from({ length: workers }, () => []);
	COREUTILS.forEach((t, i) => {
		out[i % workers]!.push(t);
	});
	return out;
}

export const TASKS: Record<string, Task> = {
	coreutils: {
		id: "mini-coreutils",
		fixture: join(ROOT, "bench/tasks/coreutils/fixture"),
		goal: "Reimplement the eight GNU coreutils programs in TASK.md (wc, head, tail, cut, sort, uniq, tr, nl) in Python so their output and exit status match the reference programs byte for byte under LC_ALL=C. Hidden differential tests against the reference score the result.",
		plan: (workers) => ({
			id: "mini-coreutils",
			goal: TASKS.coreutils!.goal,
			members: [
				...dealTools(workers).map((tools, i) => ({
					id: `worker-${i + 1}`,
					role: "worker" as const,
					brief: `Suggested start: ${tools.join(", ")}. Agree with the others on the shared argument-parsing code and the test runner that compares bin/<tool> with the reference, then claim tools on the board before you build them.`,
				})),
				{
					id: "verifier",
					role: "verifier" as const,
					brief:
						"Run every tool on the shared branch against the reference on cases the workers did not try, and report each difference to its owner with the exact command and both outputs.",
				},
			],
		}),
		score: (tree, python) =>
			JSON.parse(
				execFileSync(python, [join(ROOT, "bench/tasks/coreutils/score.py"), tree], {
					encoding: "utf8",
					maxBuffer: 16 << 20,
				}),
			) as Score,
	},
};
