import { randomUUID } from "node:crypto";
// Pi /swarm extension: coordinator-side entry point.
// M0 drives every screen from fixtures; the controller (M1) plugs in behind SwarmSource.
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { type AutocompleteItem, Box, Markdown, type TUI } from "@earendil-works/pi-tui";
import { SCENES, type Scene } from "./fixtures/gguf-peek.ts";
import { DEFAULT_POLICY, loadPolicy, type SwarmPolicy } from "./policy.ts";
import { FixtureSource } from "./source.ts";
import type { SwarmPlan, SwarmSnapshot } from "./types.ts";
import { BoardView } from "./ui/board.ts";
import { defaultClock, type RenderKit } from "./ui/format.ts";
import { plainKit } from "./ui/plain.ts";
import { planLines, startChoices, toggleWorkspaces } from "./ui/plan.ts";
import { statusText, trayLines } from "./ui/tray.ts";
import { TriageView } from "./ui/triage.ts";

const WIDGET = "swarm-tray";
const STATUS = "swarm";

export const SUBCOMMANDS: readonly { name: string; description: string }[] = [
	{ name: "board", description: "Open the swarm board (alt+s)" },
	{ name: "status", description: "Show members, tokens and cost" },
	{ name: "triage", description: "Open stall triage (alt+t)" },
	{ name: "stop", description: "Stop the swarm, or one member: /swarm stop @worker-1" },
	{ name: "demo", description: `Load a fixture scene: ${SCENES.join(", ")}` },
];

export function kitFor(theme: Theme): RenderKit {
	return {
		theme,
		markdown: (text, width, indent) => [...new Markdown(text, indent, 0, getMarkdownTheme()).render(width)],
		clock: defaultClock,
	};
}

interface PlanDetails {
	plan: SwarmPlan;
	/** Identifies this card. Plan ids repeat across runs, so started state is keyed by card. */
	cardId: string;
}

export default function swarmExtension(pi: ExtensionAPI): void {
	let policy: SwarmPolicy = { ...DEFAULT_POLICY };
	const source = new FixtureSource();
	const startedCards = new Set<string>();
	let trayHidden = false;
	let trayTui: TUI | undefined;
	let uiCtx: ExtensionContext | undefined;

	const snapshot = (): SwarmSnapshot | undefined => source.snapshot();
	const active = (): SwarmSnapshot | undefined => {
		const s = snapshot();
		return s && s.phase !== "planned" ? s : undefined;
	};

	// Keep the tray and footer status in step with the source.
	source.subscribe(() => {
		const ctx = uiCtx;
		if (!ctx?.hasUI) return;
		const snap = active();
		if (!snap) {
			ctx.ui.setWidget(WIDGET, undefined);
			ctx.ui.setStatus(STATUS, undefined);
			return;
		}
		ctx.ui.setStatus(STATUS, statusText(ctx.ui.theme, snap));
		trayTui?.requestRender();
	});

	const showTray = (ctx: ExtensionContext) => {
		if (trayHidden || snapshot()?.phase === "stopped") {
			ctx.ui.setWidget(WIDGET, undefined);
			return;
		}
		ctx.ui.setWidget(WIDGET, (tui, theme) => {
			trayTui = tui;
			return {
				render: (width: number) => {
					const snap = active();
					return snap ? trayLines(kitFor(theme), snap, policy, width) : [];
				},
				invalidate() {},
			};
		});
	};

	const requireSwarm = (ctx: ExtensionContext): SwarmSnapshot | undefined => {
		const snap = active();
		if (!snap)
			ctx.ui.notify(
				"No swarm is running. Start one with /swarm <goal>, or load a fixture with /swarm demo running.",
				"info",
			);
		return snap;
	};

	pi.on("session_start", (_event, ctx) => {
		uiCtx = ctx;
		policy = loadPolicy(ctx.cwd, (m) => ctx.hasUI && ctx.ui.notify(`swarm policy: ${m}`, "warning"));
	});
	pi.on("session_shutdown", () => {
		trayTui = undefined;
		uiCtx = undefined;
	});

	// 7a: plan card, drawn as a tool-style box. Collapses to one line once started.
	pi.registerMessageRenderer<PlanDetails>("swarm-plan", (message, options, theme) => {
		const plan = message.details?.plan;
		if (!plan) return undefined;
		const cardId = message.details?.cardId ?? "";
		const started = startedCards.has(cardId);
		const box = new Box(1, 1, (s: string) => theme.bg(started ? "toolSuccessBg" : "toolPendingBg", s));
		box.addChild({
			render: (width: number) =>
				planLines(
					kitFor(theme),
					plan,
					policy,
					{ expanded: options.expanded, started: startedCards.has(cardId) },
					width,
				),
			invalidate() {},
		});
		return box;
	});

	const runPlan = async (goal: string, ctx: ExtensionContext) => {
		let plan = source.setScene("plan", { goal }).plan;
		let cardId = "";
		for (;;) {
			const text = planLines(plainKit, plan, policy, { expanded: true, started: false }, 200).join("\n");
			cardId = `${plan.id}-${randomUUID().slice(0, 8)}`;
			pi.sendMessage<PlanDetails>({
				customType: "swarm-plan",
				content: text,
				display: true,
				details: { plan, cardId },
			});
			const choices = startChoices(plan);
			const choice = await ctx.ui.select(`Start swarm ${plan.id}?`, choices, { blockedKind: "permission" });
			if (choice === choices[0]) break;
			if (choice === choices[1]) {
				const editable = plan.members.filter((m) => m.role !== "monitor");
				const who = await ctx.ui.select(
					"Edit whose brief?",
					editable.map((m) => `@${m.id}`),
				);
				const target = editable.find((m) => `@${m.id}` === who);
				if (!target) continue;
				const brief = await ctx.ui.editor(`Brief for @${target.id}`, target.brief);
				if (brief?.trim()) {
					plan = {
						...plan,
						members: plan.members.map((m) => (m.id === target.id ? { ...m, brief: brief.trim() } : m)),
					};
				}
				continue;
			}
			if (choice === choices[2]) {
				plan = toggleWorkspaces(plan);
				continue;
			}
			source.clear();
			ctx.ui.notify(`Swarm ${plan.id} cancelled`, "info");
			return;
		}
		startedCards.add(cardId);
		const snap = source.setScene("running", { plan });
		trayHidden = false;
		showTray(ctx);
		const worktrees = plan.members.filter((m) => m.workspace.kind === "worktree").map((m) => m.workspace.branch);
		const briefs = snap.posts.filter((p) => p.kind === "brief").map((p) => p.seq);
		pi.sendMessage({
			customType: "swarm",
			content: `**Started ${plan.id}** (fixture) · ${plan.members.filter((m) => m.role === "worker" || m.role === "verifier").length} members on \`${plan.model.model}:${plan.model.pin}\` · ${worktrees.length ? `worktrees ${worktrees.join(", ")}` : "shared checkout"} · briefs posted as #${briefs[0]}–#${briefs[briefs.length - 1]}. Open the board with alt+s.`,
			display: true,
		});
	};

	const openBoard = async (ctx: ExtensionContext) => {
		const snap = requireSwarm(ctx);
		if (!snap) return;
		const view = new BoardView(snap, policy);
		const action = await ctx.ui.custom<ReturnType<BoardView["handleInput"]>>(
			(tui, theme, _kb, done) => {
				const unsubscribe = source.subscribe(() => {
					const s = active();
					if (s) view.update(s);
					tui.requestRender();
				});
				return {
					render: (width: number) => view.render(kitFor(theme), width, tui.terminal.rows),
					handleInput: (data: string) => {
						const result = view.handleInput(data);
						if (result) {
							unsubscribe();
							done(result);
						}
						tui.requestRender();
					},
					invalidate() {},
				};
			},
			{ overlay: true, overlayOptions: { anchor: "top-left", width: "100%", maxHeight: "100%" } },
		);
		if (!action || action.type === "close") return;
		if (action.type === "post") {
			const text = await ctx.ui.input("Post to the board as you", "@worker-1 …");
			if (text?.trim()) ctx.ui.notify("Fixture mode: posting to the board arrives with the controller (M1).", "info");
			return;
		}
		ctx.ui.notify(
			action.type === "open"
				? `Fixture mode: opening @${action.member}'s session arrives with the controller (M1).`
				: `Fixture mode: would nudge @${action.member} with an @monitor post.`,
			"info",
		);
	};

	const openTriage = async (ctx: ExtensionContext) => {
		const snap = requireSwarm(ctx);
		if (!snap) return;
		if (!snap.stall) {
			ctx.ui.notify("No stall right now. The monitor will alert you if one appears.", "info");
			return;
		}
		const view = new TriageView(snap);
		const result = await ctx.ui.custom<ReturnType<TriageView["handleInput"]>>((tui, theme, _kb, done) => ({
			render: (width: number) => view.render(kitFor(theme), width),
			handleInput: (data: string) => {
				const r = view.handleInput(data);
				if (r) done(r);
				tui.requestRender();
			},
			invalidate() {},
		}));
		if (!result || result.type === "later") return;
		if (result.type === "board") return openBoard(ctx);
		ctx.ui.notify(`Fixture mode: would run "${result.action.label}" (${result.action.description}).`, "info");
	};

	const showStatus = (ctx: ExtensionContext) => {
		const snap = requireSwarm(ctx);
		if (!snap) return;
		pi.appendEntry("swarm-status", { at: snap.now });
	};
	pi.registerEntryRenderer("swarm-status", (_entry, _options, theme) => ({
		render: (width: number) => {
			const snap = active();
			return snap ? trayLines(kitFor(theme), snap, policy, width) : [theme.fg("muted", "no swarm running")];
		},
		invalidate() {},
	}));

	const loadScene = async (scene: Scene, ctx: ExtensionContext) => {
		if (scene === "plan") return runPlan("", ctx);
		const snap = source.setScene(scene);
		trayHidden = false;
		showTray(ctx);
		if (scene === "board") return openBoard(ctx);
		if (scene === "stall" && snap.stall) {
			const stall = snap.stall;
			pi.sendMessage({
				customType: "swarm",
				content: `**@monitor → you · #${stall.alertSeq} · ${defaultClock(stall.detectedAt)}** ${snap.posts.find((p) => p.seq === stall.alertSeq)?.text ?? ""} Rules hit: ${stall.rules.join(", ")}. Press alt+t or run /swarm triage.`,
				display: true,
			});
			if (policy.stallTriage === "auto-open") await openTriage(ctx);
		}
	};

	const stop = (arg: string, ctx: ExtensionContext) => {
		const snap = requireSwarm(ctx);
		if (!snap) return;
		const member = arg.replace(/^@/, "").trim();
		if (member) {
			if (!source.stop(member)) ctx.ui.notify(`No stoppable member @${member}`, "warning");
			else ctx.ui.notify(`Stopped @${member} (fixture)`, "info");
			return;
		}
		source.stop();
		ctx.ui.setWidget(WIDGET, undefined);
		ctx.ui.notify(`Stopped ${snap.plan.id} (fixture). The board and worktrees are kept.`, "info");
	};

	pi.registerCommand("swarm", {
		description: "Plan and start a swarm: /swarm <goal> · board · status · triage · stop [@member] · demo <scene>",
		getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
			const [sub, rest] = prefix.split(/\s+/, 2);
			if (sub === "demo" && rest !== undefined) {
				return SCENES.filter((s) => s.startsWith(rest)).map((s) => ({ value: `demo ${s}`, label: s }));
			}
			const items = SUBCOMMANDS.filter((c) => c.name.startsWith(prefix)).map((c) => ({
				value: c.name,
				label: c.name,
				description: c.description,
			}));
			return items.length ? items : null;
		},
		handler: async (args, ctx) => {
			uiCtx = ctx;
			const [sub = "", ...restParts] = args.trim().split(/\s+/);
			const rest = restParts.join(" ");
			switch (sub) {
				case "":
					if (active()) return showStatus(ctx);
					ctx.ui.notify("Usage: /swarm <goal> · board · status · triage · stop [@member] · demo <scene>", "info");
					return;
				case "board":
					return openBoard(ctx);
				case "status":
					return showStatus(ctx);
				case "triage":
					return openTriage(ctx);
				case "stop":
					return stop(rest, ctx);
				case "demo": {
					const scene = (rest || "running") as Scene;
					if (!SCENES.includes(scene)) {
						ctx.ui.notify(`Unknown scene "${rest}". Pick one of: ${SCENES.join(", ")}`, "warning");
						return;
					}
					return loadScene(scene, ctx);
				}
				default:
					return runPlan(args.trim(), ctx);
			}
		},
	});

	pi.registerShortcut("alt+s", { description: "Open the swarm board", handler: async (ctx) => openBoard(ctx) });
	pi.registerShortcut("alt+t", { description: "Open swarm stall triage", handler: async (ctx) => openTriage(ctx) });
	pi.registerShortcut("alt+w", {
		description: "Hide or show the swarm tray",
		handler: async (ctx) => {
			if (!active()) return;
			trayHidden = !trayHidden;
			showTray(ctx);
		},
	});
}
