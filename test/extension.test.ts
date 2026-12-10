import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import swarmExtension from "../src/index.ts";
import { plainTheme } from "../src/ui/plain.ts";

interface Message {
	customType: string;
	content: string;
	details?: unknown;
}
type Renderer = (m: Message, o: { expanded: boolean }, t: unknown) => { render(width: number): string[] } | undefined;

// Renders a sent message the way Pi would, through the extension's registered renderer.
function renderMessage(f: ReturnType<typeof fakePi>, m: Message, width = 120): string[] {
	const theme = { ...plainTheme, bg: (_c: string, s: string) => s };
	return f.renderFns.get(m.customType)?.(m, { expanded: false }, theme)?.render(width) ?? [];
}

// A recording stand-in for Pi's ExtensionAPI and context: enough to drive commands.
function fakePi() {
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
	const shortcuts = new Map<string, unknown>();
	const renderers = new Set<string>();
	const renderFns = new Map<string, Renderer>();
	const handlers = new Map<string, (e: unknown, ctx: unknown) => void>();
	const messages: Message[] = [];
	const entries: string[] = [];
	const pi = {
		on: (event: string, h: (e: unknown, ctx: unknown) => void) => handlers.set(event, h),
		registerCommand: (name: string, opts: { handler: (args: string, ctx: unknown) => Promise<void> }) =>
			commands.set(name, opts),
		registerShortcut: (key: string, opts: unknown) => shortcuts.set(key, opts),
		registerMessageRenderer: (type: string, fn: Renderer) => {
			renderers.add(type);
			renderFns.set(type, fn);
		},
		registerEntryRenderer: (type: string) => renderers.add(type),
		sendMessage: (m: Message) => messages.push(m),
		appendEntry: (type: string) => entries.push(type),
	};
	const widgets = new Map<string, unknown>();
	const status = new Map<string, string | undefined>();
	const notes: string[] = [];
	const selects: string[][] = [];
	let selectAnswer = (choices: string[]) => choices[0];
	const ctx = {
		hasUI: true,
		cwd: mkdtempSync(join(tmpdir(), "swarm-ext-")),
		ui: {
			theme: plainTheme,
			setWidget: (k: string, v: unknown) => widgets.set(k, v),
			setStatus: (k: string, v: string | undefined) => status.set(k, v),
			notify: (m: string) => notes.push(m),
			select: async (_title: string, choices: string[]) => {
				selects.push(choices);
				return selectAnswer(choices);
			},
			custom: async () => undefined,
		},
	};
	return {
		pi,
		ctx,
		commands,
		shortcuts,
		renderers,
		renderFns,
		handlers,
		messages,
		entries,
		widgets,
		status,
		notes,
		selects,
		answer: (f: (c: string[]) => string | undefined) => {
			selectAnswer = f as typeof selectAnswer;
		},
	};
}

describe("extension wiring", () => {
	it("registers /swarm, its shortcuts and renderers", () => {
		const f = fakePi();
		swarmExtension(f.pi as never);
		expect([...f.commands.keys()]).toEqual(["swarm"]);
		expect([...f.shortcuts.keys()].sort()).toEqual(["alt+s", "alt+t", "alt+w"]);
		expect(f.renderers).toEqual(new Set(["swarm-plan", "swarm-status"]));
	});

	it("/swarm <goal> shows the plan, and Start brings up the tray and status", async () => {
		const f = fakePi();
		swarmExtension(f.pi as never);
		f.handlers.get("session_start")?.({}, f.ctx);
		await f.commands.get("swarm")?.handler("Build gguf-peek", f.ctx);
		expect(f.messages[0]?.customType).toBe("swarm-plan");
		expect(f.messages[0]?.content).toContain("Build gguf-peek");
		expect(f.selects[0]?.[0]).toMatch(/^Start/);
		expect(f.widgets.get("swarm-tray")).toBeTypeOf("function");
		expect(f.status.get("swarm")).toContain("gguf-peek");
		expect(f.messages.at(-1)?.content).toContain("Started gguf-peek");
	});

	it("a second plan opens pending and expanded; the first card stays started", async () => {
		const f = fakePi();
		swarmExtension(f.pi as never);
		f.handlers.get("session_start")?.({}, f.ctx);
		await f.commands.get("swarm")?.handler("First goal", f.ctx);
		let secondCard: string[] = [];
		f.answer((c) => {
			// Render the new card while its confirmation is still open.
			secondCard = renderMessage(f, f.messages.at(-1)!);
			return c.at(-1);
		});
		await f.commands.get("swarm")?.handler("Second goal", f.ctx);
		const plans = f.messages.filter((m) => m.customType === "swarm-plan");
		expect(plans).toHaveLength(2);
		expect(secondCard.join("\n")).toContain("Second goal");
		expect(secondCard.join("\n")).not.toContain("ctrl+o to expand");
		const first = renderMessage(f, plans[0]!).filter((l) => l.trim());
		expect(first).toHaveLength(1);
		expect(first[0]).toContain("ctrl+o to expand");
	});

	it("Cancel leaves nothing running", async () => {
		const f = fakePi();
		swarmExtension(f.pi as never);
		f.handlers.get("session_start")?.({}, f.ctx);
		f.answer((c) => c.at(-1));
		await f.commands.get("swarm")?.handler("Build gguf-peek", f.ctx);
		expect(f.widgets.get("swarm-tray")).toBeUndefined();
		await f.commands.get("swarm")?.handler("board", f.ctx);
		expect(f.notes.at(-1)).toMatch(/No swarm is running/);
	});

	it("a stall posts an alert and leaves triage closed by default", async () => {
		const f = fakePi();
		swarmExtension(f.pi as never);
		f.handlers.get("session_start")?.({}, f.ctx);
		let opened = 0;
		f.ctx.ui.custom = async () => {
			opened++;
			return undefined;
		};
		await f.commands.get("swarm")?.handler("demo stall", f.ctx);
		expect(f.messages.at(-1)?.content).toContain("Press alt+t or run /swarm triage");
		expect(opened).toBe(0);
		expect(f.status.get("swarm")).toContain("stall");
	});

	it("/swarm stop clears the tray and keeps the board", async () => {
		const f = fakePi();
		swarmExtension(f.pi as never);
		f.handlers.get("session_start")?.({}, f.ctx);
		await f.commands.get("swarm")?.handler("demo running", f.ctx);
		await f.commands.get("swarm")?.handler("stop", f.ctx);
		expect(f.widgets.get("swarm-tray")).toBeUndefined();
		expect(f.status.get("swarm")).toContain("stopped");
		expect(f.notes.at(-1)).toContain("board and worktrees are kept");
	});
});

// Load the extension in the real Pi CLI (RPC mode) and check /swarm is registered. No model calls.
describe("loads in real Pi", () => {
	it("pi --mode rpc -e src/index.ts lists the swarm command", async () => {
		const cli = resolve("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
		const home = mkdtempSync(join(tmpdir(), "swarm-pi-home-"));
		const child = spawn(process.execPath, [cli, "--mode", "rpc", "--no-session", "-e", resolve("src/index.ts")], {
			cwd: home,
			env: { PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1" },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let buf = "";
		let stderr = "";
		child.stderr.on("data", (d) => {
			stderr += d;
		});
		const names = await new Promise<string[]>((res, rej) => {
			const timer = setTimeout(() => rej(new Error(`timeout; stderr: ${stderr}`)), 30_000);
			child.stdout.on("data", (d) => {
				buf += d;
				let i = buf.indexOf("\n");
				while (i >= 0) {
					const line = buf.slice(0, i);
					buf = buf.slice(i + 1);
					i = buf.indexOf("\n");
					try {
						const rec = JSON.parse(line);
						if (rec.type === "response" && rec.command === "get_commands") {
							clearTimeout(timer);
							res(rec.data.commands.map((c: { name: string }) => c.name));
						}
					} catch {}
				}
			});
			child.on("exit", (code) => rej(new Error(`pi exited ${code}; stderr: ${stderr}`)));
			child.stdin.write(`${JSON.stringify({ id: "1", type: "get_commands" })}\n`);
		});
		child.stdin.end();
		child.kill("SIGTERM");
		expect(names).toContain("swarm");
	}, 40_000);
});
