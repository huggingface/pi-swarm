// Turning the coordinator's swarm_plan call into a SwarmPlan bound to the session's model.
import type { HostedModel, PlanMember, SwarmPlan } from "./types.ts";

/** The parts of Pi's model object the swarm needs. */
export interface SessionModel {
	id: string;
	provider: string;
	contextWindow?: number;
	maxTokens?: number;
	cost?: { input?: number; output?: number };
}

export interface PlanInput {
	id: string;
	goal: string;
	members: { id: string; role: "worker" | "verifier"; brief: string; workspace?: "worktree" | "shared" | "readonly" }[];
}

const THINKING = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

/** Split an HF router id like `Qwen/Qwen3.8-27B:wafer` into model and provider pin. */
export function hostedModelFrom(m: SessionModel): HostedModel {
	const i = m.id.lastIndexOf(":");
	const suffix = i > 0 ? m.id.slice(i + 1) : "";
	const pinned = m.provider === "huggingface" && suffix && !THINKING.has(suffix) && !suffix.includes("/");
	return {
		provider: m.provider,
		model: pinned ? m.id.slice(0, i) : m.id,
		...(pinned ? { pin: suffix } : {}),
		route: m.provider === "huggingface" ? "HF router" : m.provider,
		contextWindow: m.contextWindow ?? 0,
		maxOutputTokens: m.maxTokens ?? 0,
		price: { input: m.cost?.input ?? 0, output: m.cost?.output ?? 0 },
	};
}

export const slug = (s: string): string =>
	s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32) || "swarm";

/** Rough planning estimate: ~60k input and ~8k output tokens per member over a run, at uncached rates. */
export function estimateCost(model: HostedModel, members: number): number {
	return (members * (60_000 * model.price.input + 8_000 * model.price.output)) / 1e6;
}

export function buildPlan(input: PlanInput, model: HostedModel): SwarmPlan {
	const id = slug(input.id || input.goal);
	const seen = new Set(["coordinator", "monitor"]);
	const members: PlanMember[] = [
		{
			id: "coordinator",
			role: "coordinator",
			workspace: { kind: "session" },
			brief: "Relays your instructions, answers questions and proposes the merge when @verifier signs off.",
		},
	];
	for (const m of input.members) {
		const mid = slug(m.id);
		if (seen.has(mid)) throw new Error(`Duplicate or reserved member id @${mid}`);
		seen.add(mid);
		const kind = m.workspace ?? (m.role === "verifier" ? "readonly" : "worktree");
		members.push({
			id: mid,
			role: m.role,
			workspace: kind === "worktree" ? { kind, branch: `swarm/${mid}` } : { kind },
			brief: m.brief.trim(),
		});
	}
	if (!members.some((m) => m.role === "worker")) throw new Error("A swarm needs at least one worker");
	members.push({
		id: "monitor",
		role: "monitor",
		workspace: { kind: "none" },
		brief: "Rule-based checks for stalls and missed wakes; no model calls.",
	});
	const children = members.filter((m) => m.role === "worker" || m.role === "verifier").length;
	return {
		id,
		goal: input.goal.trim(),
		model,
		members,
		boardPath: `.pi/swarms/${id}-…/`,
		estimatedCostUsd: estimateCost(model, children + 1),
	};
}

export const planningPrompt = (goal: string): string =>
	[
		`Plan a swarm for this goal: ${goal}`,
		"",
		"Look at the repository just enough to split the work. Then call swarm_plan once with a short id,",
		"the goal, and 2-4 members: workers that each own distinct files, and one verifier that runs the tests.",
		"Each brief names the owner's files, what done looks like, and who to @mention when finished.",
		"Do not start editing yourself.",
	].join("\n");
