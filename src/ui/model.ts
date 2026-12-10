// The hosted-model line that replaces the mocks' local slot columns.
import type { SwarmPolicy } from "../policy.ts";
import { fullModelId, type HostedModel, promptTokens, type SwarmSnapshot, totals } from "../types.ts";
import { clip, type Th, tokens, usd } from "./format.ts";

export function routeLabel(m: HostedModel): string {
	return m.pin ? `${m.route} · pinned to ${m.pin}` : `${m.route} · unpinned`;
}

/** e.g. `Qwen/Qwen3.8-27B:wafer · HF router · pinned to wafer · ≤2 turns at once · ↑151k ↓11k · $0.031 of $2.00` */
export function modelLine(t: Th, snap: SwarmSnapshot, policy: SwarmPolicy, width: number): string {
	const m = snap.plan.model;
	const u = totals(snap.members);
	const spend = policy.budgetUsd ? `${usd(u.costUsd)} of ${usd(policy.budgetUsd)}` : usd(u.costUsd);
	const parts = [
		fullModelId(m),
		routeLabel(m),
		`≤${policy.maxActiveTurns} turns at once`,
		`↑${tokens(promptTokens(u))} ↓${tokens(u.output)}`,
		spend,
	];
	return clip(t.fg("dim", parts.join(" · ")), width);
}

/** Short form for title bars: model id, route and spend. */
export function modelSummary(snap: SwarmSnapshot, policy: SwarmPolicy): string {
	const u = totals(snap.members);
	const spend = policy.budgetUsd ? `${usd(u.costUsd)} of ${usd(policy.budgetUsd)}` : usd(u.costUsd);
	return `${fullModelId(snap.plan.model)} · ${snap.plan.model.route} · ${spend}`;
}
