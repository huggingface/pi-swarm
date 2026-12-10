import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalBoard } from "../src/board/store.ts";
import { memberPrompt, promptVars } from "../src/controller/controller.ts";
import { toolText } from "../src/member.ts";
import { buildPlan } from "../src/plan.ts";
import { loadPrompts, parseSwarmMd, render, SECTIONS, section, TOOLS } from "../src/prompts.ts";
import type { HostedModel } from "../src/types.ts";

const MODEL: HostedModel = {
	provider: "huggingface",
	model: "Qwen/Qwen3.8-27B",
	pin: "wafer",
	route: "HF router",
	contextWindow: 262144,
	maxOutputTokens: 32768,
	price: { input: 0.06, output: 1.96 },
};
const plan = buildPlan(
	{
		id: "mini",
		goal: "Rebuild wc and head",
		members: [
			{ id: "worker-1", role: "worker", brief: "Own wc" },
			{ id: "worker-2", role: "worker", brief: "Own head" },
			{ id: "verifier", role: "verifier", brief: "Check both" },
		],
	},
	MODEL,
);
const dir = () => mkdtempSync(join(tmpdir(), "swarm-md-"));

describe("SWARM.md", () => {
	it("bundles every section and tool text, with known placeholders only", () => {
		const p = loadPrompts(dir(), {});
		expect(Object.keys(p.sections).sort()).toEqual([...SECTIONS].sort());
		expect(Object.keys(p.tools).sort()).toEqual([...TOOLS].sort());
		expect(p.sources).toHaveLength(1);
		expect(p.hash).toMatch(/^[0-9a-f]{8}$/);
	});

	it("composes a member's prompt from team, board and role sections", () => {
		const p = loadPrompts(dir(), {});
		const w = plan.members.find((m) => m.id === "worker-1")!;
		const text = memberPrompt(plan, w, "/tmp/wt", p, "swarm/run/main");
		expect(text).toContain("You are @worker-1, the worker in a team of 4");
		expect(text).toContain("@coordinator (coordinator), @worker-2 (worker), @verifier (verifier)");
		expect(text).toContain("git push . HEAD:swarm/run/main");
		expect(text).toContain("Your brief: Own wc");
		expect(text).toContain("claim your piece");
		expect(text).not.toContain("{{");
		const v = memberPrompt(plan, plan.members.find((m) => m.id === "verifier")!, "/tmp/s", p, "b");
		expect(v).toContain("You never change the program");
		expect(v).toContain("without file-editing tools");
	});

	it("lets a project override sections and tools; an empty section switches it off", () => {
		const cwd = dir();
		mkdirSync(join(cwd, ".pi"));
		writeFileSync(
			join(cwd, ".pi", "SWARM.md"),
			"# mine\n\n## wake\n\nWoken, @{{id}}.\n\n## keep-going\n\n## tool: swarm_wait\n\nSleep until mentioned.\n\n### guidelines\n\n- Only when done.\n",
		);
		const p = loadPrompts(cwd, {});
		expect(p.sources).toHaveLength(2);
		const vars = promptVars(plan, plan.members[1]!, "/x", "b");
		expect(section(p, "wake", vars)).toBe("Woken, @worker-1.");
		expect(section(p, "keep-going", vars)).toBeUndefined();
		expect(section(p, "team", vars)).toContain("good engineering team");
		expect(p.tools.swarm_wait).toMatchObject({
			description: "Sleep until mentioned.",
			guidelines: ["Only when done."],
		});
		// The snippet the project left out stays the bundled one.
		expect(p.tools.swarm_wait?.snippet).toBe("Park until you are mentioned on the swarm board");
	});

	it("finds the repository root's SWARM.md and .pi/SWARM.md from a subdirectory", () => {
		const root = dir();
		execFileSync("git", ["init", "-q", root]);
		mkdirSync(join(root, "src", "deep"), { recursive: true });
		writeFileSync(join(root, "SWARM.md"), "## wake\n\nroot file\n");
		expect(loadPrompts(join(root, "src", "deep"), {}).sections.wake).toBe("root file");
		mkdirSync(join(root, ".pi"));
		writeFileSync(join(root, ".pi", "SWARM.md"), "## wake\n\nroot .pi file\n");
		expect(loadPrompts(join(root, "src"), {}).sections.wake).toBe("root .pi file");
		// A file in the subdirectory is not the project's.
		writeFileSync(join(root, "src", "SWARM.md"), "## wake\n\nsubdir\n");
		expect(loadPrompts(join(root, "src"), {}).sections.wake).toBe("root .pi file");
		// $PI_SWARM_MD still wins.
		const v = join(dir(), "V.md");
		writeFileSync(v, "## wake\n\nvariant\n");
		expect(loadPrompts(join(root, "src"), { PI_SWARM_MD: v }).sections.wake).toBe("variant");
	});

	it("prefers $PI_SWARM_MD over the project's files, for A/B runs", () => {
		const cwd = dir();
		writeFileSync(join(cwd, "SWARM.md"), "## wake\n\nproject\n");
		const variant = join(dir(), "B.md");
		writeFileSync(variant, "## wake\n\nvariant B\n");
		expect(loadPrompts(cwd, {}).sections.wake).toBe("project");
		const b = loadPrompts(cwd, { PI_SWARM_MD: variant });
		expect(b.sections.wake).toBe("variant B");
		expect(b.hash).not.toBe(loadPrompts(cwd, {}).hash);
	});

	it("rejects unknown sections, tools and placeholders with the file name", () => {
		expect(() => parseSwarmMd("## planning\n\nx", "A.md")).toThrow(/A.md: unknown section "## planning"/);
		expect(() => parseSwarmMd("## tool: edit\n\nx", "A.md")).toThrow(/unknown tool section/);
		expect(() => parseSwarmMd("## wake\n\nHi {{name}}", "A.md")).toThrow(
			/A.md ## wake: unknown placeholder \{\{name\}\}/,
		);
		expect(() => render("{{minutes}} left", {})).toThrow(/no value for \{\{minutes\}\}/);
	});

	it("tool text falls back to the built-in description", () => {
		const base = { description: "built in", snippet: "s", guidelines: ["g"] };
		expect(toolText({}, "read_board", base)).toEqual(base);
		expect(toolText({ read_board: { description: "mine" } }, "read_board", base)).toEqual({
			...base,
			description: "mine",
		});
	});
});

describe("board rules", () => {
	const roster = ["coordinator", "worker-1", "worker-2", "verifier", "monitor"];

	it("enforces length, gap and post count with errors the member can act on", () => {
		let now = 1_000_000;
		const b = new LocalBoard(dir(), roster, () => now, { maxLen: 20, minPostGapS: 5, maxPosts: 2, wake: ["mention"] });
		expect(() => b.checkRules("worker-1", "x".repeat(21))).toThrow(
			"Post not sent: it is 21 characters and the board allows 20. Shorten it and post again.",
		);
		b.checkRules("worker-1", "claim wc");
		b.postSync("worker-1", { text: "claim wc" });
		now += 2000;
		expect(() => b.checkRules("worker-1", "again")).toThrow(
			"Post not sent: wait 3s; the board allows one post every 5s per member.",
		);
		b.checkRules("worker-2", "others are free");
		now += 3000;
		b.postSync("worker-1", { text: "landed abc123" });
		now += 10_000;
		expect(() => b.checkRules("worker-1", "third")).toThrow("you have used all 2 of your posts");
		// Briefs from the coordinator do not count toward its limit.
		b.postSync("coordinator", { text: "brief", kind: "brief", to: ["worker-1"] });
		b.checkRules("coordinator", "fine");
	});

	it("wakes mentions only by default; thread and channel reach further", () => {
		const mk = (wake: ("mention" | "thread" | "channel")[]) => new LocalBoard(dir(), roster, Date.now, { wake });
		const m = mk(["mention"]);
		const root = m.postSync("worker-1", { text: "claiming wc, @verifier" });
		m.postSync("worker-2", { text: "I'll take head" });
		const reply = m.postSync("worker-2", { text: "wc counts bytes wrong", ref: root.seq });
		expect(reply.wake).toBeUndefined();
		expect(m.unreadFor("worker-1")).toEqual([]);

		const t = mk(["mention", "thread"]);
		const r1 = t.postSync("worker-1", { text: "claiming wc, @verifier" });
		const r2 = t.postSync("worker-2", { text: "wc counts bytes wrong", ref: r1.seq });
		expect(r2.wake?.sort()).toEqual(["worker-1"]);
		const r3 = t.postSync("verifier", { text: "confirmed", ref: r1.seq });
		expect(r3.wake?.sort()).toEqual(["worker-1", "worker-2"]);
		expect(t.unreadFor("worker-1")).toEqual([r2.seq, r3.seq]);

		// A reply to a reply still wakes the whole thread, including a branch it is not on.
		const n = mk(["mention", "thread"]);
		const root2 = n.postSync("worker-1", { text: "root" });
		n.postSync("verifier", { text: "branch A", ref: root2.seq });
		const b = n.postSync("worker-2", { text: "branch B", ref: root2.seq });
		const nested = n.postSync("coordinator", { text: "reply to B", ref: b.seq });
		expect(nested.wake?.sort()).toEqual(["verifier", "worker-1", "worker-2"]);
		expect(n.threadRoot(nested.seq)).toBe(root2.seq);
		n.postSync("verifier", { text: "unrelated" });
		const deep = n.postSync("worker-1", { text: "reply to the nested reply", ref: nested.seq });
		expect(deep.wake?.sort()).toEqual(["coordinator", "verifier", "worker-2"]);

		const c = mk(["channel"]);
		const all = c.postSync("worker-1", { text: "landed wc at abc123" });
		expect(all.to).toEqual([]);
		expect(all.wake?.sort()).toEqual(["coordinator", "verifier", "worker-2"]);
	});
});
