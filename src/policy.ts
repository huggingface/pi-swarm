// Product decisions that PLAN.md left open, kept in one place so they are easy to change.
// Override any field in `~/.pi/agent/swarm.json` (personal) or `.pi/swarm.json` (project).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface SwarmPolicy {
	/**
	 * Who merges verified branches. `user`: the coordinator proposes the merge and the
	 * user runs it. `coordinator`: the coordinator merges after the user approves.
	 */
	merge: "user" | "coordinator";
	/**
	 * How user instructions reach the board. `via-coordinator`: the user talks to the
	 * coordinator, which relays. `direct`: the board overlay also lets the user post.
	 */
	userPosts: "via-coordinator" | "direct";
	/** On a stall: show an alert plus a shortcut (`shortcut`), or open triage (`auto-open`). */
	stallTriage: "shortcut" | "auto-open";
	/** Most member turns in flight at once, coordinator included. Excess wakes queue. */
	maxActiveTurns: number;
	/** Stop dispatching new turns once the run's cost reaches this many USD. */
	budgetUsd?: number;
}

export const DEFAULT_POLICY: Readonly<SwarmPolicy> = Object.freeze({
	merge: "user",
	userPosts: "via-coordinator",
	stallTriage: "shortcut",
	maxActiveTurns: 2,
});

const ENUMS: Partial<Record<keyof SwarmPolicy, readonly string[]>> = {
	merge: ["user", "coordinator"],
	userPosts: ["via-coordinator", "direct"],
	stallTriage: ["shortcut", "auto-open"],
};

/** Merge validated overrides into a policy. Unknown keys and bad values are reported, not applied. */
export function applyPolicy(base: SwarmPolicy, raw: unknown, source: string, warn: (m: string) => void): SwarmPolicy {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		warn(`${source}: expected a JSON object`);
		return base;
	}
	const out: SwarmPolicy = { ...base };
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		const key = k as keyof SwarmPolicy;
		if (key in ENUMS) {
			if (typeof v === "string" && ENUMS[key]?.includes(v)) (out as unknown as Record<string, unknown>)[key] = v;
			else warn(`${source}: ${k} must be one of ${ENUMS[key]?.join(", ")}`);
		} else if (key === "maxActiveTurns") {
			if (Number.isInteger(v) && (v as number) >= 1) out.maxActiveTurns = v as number;
			else warn(`${source}: maxActiveTurns must be an integer ≥ 1`);
		} else if (key === "budgetUsd") {
			if (typeof v === "number" && v > 0) out.budgetUsd = v;
			else warn(`${source}: budgetUsd must be a positive number`);
		} else if (k !== "$schema") {
			warn(`${source}: unknown key ${k}`);
		}
	}
	return out;
}

export function loadPolicy(cwd: string, warn: (m: string) => void = () => {}, home = homedir()): SwarmPolicy {
	let policy: SwarmPolicy = { ...DEFAULT_POLICY };
	for (const file of [join(home, ".pi", "agent", "swarm.json"), join(cwd, ".pi", "swarm.json")]) {
		let text: string;
		try {
			text = readFileSync(file, "utf8");
		} catch {
			continue;
		}
		try {
			policy = applyPolicy(policy, JSON.parse(text), file, warn);
		} catch (e) {
			warn(`${file}: ${(e as Error).message}`);
		}
	}
	return policy;
}
