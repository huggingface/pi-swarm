// Shared data model for the swarm UI and (later) the controller.
// The UI renders a SwarmSnapshot; it never reaches into processes or files directly.

export type MemberId = string;

export type MemberRole = "coordinator" | "worker" | "verifier" | "monitor";

/**
 * Lifecycle from PLAN.md: working during inference or tools, waiting once settled and
 * parked, stopped after a deliberate abort, killed once the process is terminated.
 * `tool` is a display sub-state of working; `starting` covers spawn; `rules` is the
 * monitor, which never runs inference.
 */
export type MemberState = "starting" | "working" | "tool" | "waiting" | "stopped" | "killed" | "rules";

export type WorkspaceKind = "session" | "worktree" | "shared" | "readonly" | "none";

export interface Workspace {
	kind: WorkspaceKind;
	/** Branch for a worktree, or the ref a read-only member checks. */
	branch?: string;
	path?: string;
}

export interface Usage {
	input: number;
	output: number;
	costUsd: number;
}

export interface MemberView {
	id: MemberId;
	role: MemberRole;
	state: MemberState;
	/** One-line description of what the member is doing now. */
	activity: string;
	workspace: Workspace;
	brief: string;
	usage: Usage;
	/** Tokens in the member's current Pi context. */
	contextTokens: number;
	/** Highest post number the member has read. */
	readCursor: number;
	lastPost?: number;
	lastPostAt?: number;
	wakes: number;
	toolErrors: number;
	/** Set by the monitor when it flags this member. */
	flagged?: boolean;
}

export type PostKind = "brief" | "result" | "message" | "system" | "alert";

export interface BoardEntry {
	seq: number;
	ts: number;
	from: MemberId | "system" | "user";
	to: MemberId[];
	kind: PostKind;
	text: string;
	/** Post this one answers or refers to. */
	ref?: number;
	/** Members the post wakes, when the board's wake rules reach beyond `to` (threads, channel). */
	wake?: MemberId[];
}

/** The single model binding every member shares. */
export interface HostedModel {
	/** Pi provider id, e.g. `huggingface`. */
	provider: string;
	/** Model id without the provider suffix, e.g. `Qwen/Qwen3.8-27B`. */
	model: string;
	/** HF Inference Providers pin, e.g. `wafer`. Empty means unpinned. */
	pin?: string;
	/** Human label for the route, e.g. `HF router`. */
	route: string;
	contextWindow: number;
	maxOutputTokens: number;
	/** USD per million tokens. */
	price: { input: number; output: number };
}

export interface StallAction {
	key: string;
	label: string;
	description: string;
}

export interface StallReport {
	member: MemberId;
	detectedAt: number;
	/** Time since the member last posted. */
	silentForMs: number;
	summary: string;
	/** Rules that fired, e.g. `same tool ≥ 3×`. */
	rules: string[];
	/** Who is waiting on whom. */
	waitingOn: Record<MemberId, string>;
	unread: number[];
	alertSeq: number;
	actions: StallAction[];
}

export interface PlanMember {
	id: MemberId;
	role: MemberRole;
	workspace: Workspace;
	brief: string;
}

export interface SwarmPlan {
	id: string;
	goal: string;
	model: HostedModel;
	members: PlanMember[];
	boardPath: string;
	estimatedCostUsd?: number;
}

export interface SwarmSnapshot {
	plan: SwarmPlan;
	phase: "planned" | "running" | "stalled" | "done" | "stopped";
	startedAt: number;
	now: number;
	members: MemberView[];
	posts: BoardEntry[];
	stall?: StallReport;
	/** Monitor's last check, for the tray. */
	monitorCheckedAt?: number;
}

export const fullModelId = (m: HostedModel): string => (m.pin ? `${m.model}:${m.pin}` : m.model);

export const totals = (members: readonly MemberView[]): Usage =>
	members.reduce(
		(acc, m) => ({
			input: acc.input + m.usage.input,
			output: acc.output + m.usage.output,
			costUsd: acc.costUsd + m.usage.costUsd,
		}),
		{ input: 0, output: 0, costUsd: 0 },
	);
