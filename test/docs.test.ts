// Keeps the llama.cpp docs, their models.json and the smoke plan in step, so the copy-paste setup cannot drift.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { buildPlan, hostedModelFrom, type PlanInput } from "../src/plan.ts";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const doc = read("docs/llama-cpp.md");
const modelsPath = join(root, "docs/llama-cpp.models.json");
const provider = JSON.parse(read("docs/llama-cpp.models.json")).providers.llamacpp;

/** Each `llama-server` command in a shell block, with its continuation lines joined. */
const commands = [...doc.matchAll(/```sh\n([\s\S]*?)```/g)]
	.map((m) => (m[1] ?? "").replace(/\\\n\s*/g, " "))
	.flatMap((block) => block.split("\n").filter((l) => l.trimStart().startsWith("llama-server ")));
const flag = (cmd: string, ...names: string[]) => {
	for (const n of names) {
		const m = cmd.match(new RegExp(`(?:^|\\s)${n}\\s+(\\S+)`));
		if (m) return m[1];
	}
	return undefined;
};

async function registry(): Promise<ModelRegistry> {
	const dir = mkdtempSync(join(tmpdir(), "swarm-docs-"));
	const runtime = await ModelRuntime.create({
		modelsPath,
		authPath: join(dir, "auth.json"),
		modelsStorePath: join(dir, "models-store.json"),
		refreshOnCreate: false,
	});
	return new ModelRegistry(runtime);
}

describe("llama.cpp docs", () => {
	it("models.json passes Pi's own schema and defines every documented model", async () => {
		const reg = await registry();
		expect(reg.getError()).toBeUndefined();
		const ids = [...doc.matchAll(/--model (\S+)/g)].map((m) => (m[1] ?? "").replace(/[`.]+$/, ""));
		expect(ids).toEqual(expect.arrayContaining(["qwen3.8-27b", "qwen3.5-9b", "lfm2.5-24b-a2b"]));
		for (const id of new Set(ids)) {
			const model = reg.find("llamacpp", id);
			expect(model, id).toBeDefined();
			expect(model?.api).toBe("openai-completions");
		}
	});

	it("each --alias names a model in models.json", () => {
		const aliases = [...doc.matchAll(/--alias (\S+)/g)].map((m) => (m[1] ?? "").replace(/`$/, ""));
		expect(aliases.length).toBeGreaterThanOrEqual(3);
		const ids = provider.models.map((m: { id: string }) => m.id);
		for (const a of aliases) expect(ids).toContain(a);
	});

	it("each llama-server command matches its model's contextWindow and the provider's port", () => {
		expect(commands.length).toBeGreaterThanOrEqual(2);
		for (const cmd of commands) {
			const alias = flag(cmd, "--alias");
			const model = provider.models.find((m: { id: string }) => m.id === alias);
			expect(model, cmd).toBeDefined();
			const ctx = Number(flag(cmd, "-c", "--ctx-size"));
			const slots = Number(flag(cmd, "-np", "--parallel"));
			expect(ctx / slots, cmd).toBe(model.contextWindow);
			expect(/\s--jinja(\s|$)/.test(cmd), cmd).toBe(true);
			expect(provider.baseUrl).toBe(`http://${flag(cmd, "--host")}:${flag(cmd, "--port")}/v1`);
		}
	});

	it("the smoke plan builds, fits the Mac command's slots and maxActiveTurns, and mentions only its roster", () => {
		const raw = JSON.parse(read("docs/smoke-plan.json")) as PlanInput;
		const plan = buildPlan(
			raw,
			hostedModelFrom({ id: "qwen3.5-9b", provider: "llamacpp", contextWindow: 65536, maxTokens: 16384 }),
		);
		const thinking = plan.members.filter((m) => m.role !== "monitor");
		expect(thinking.map((m) => m.id)).toEqual(["coordinator", "impl", "tests", "verifier"]);

		const mac = commands.find((c) => flag(c, "--alias") === "qwen3.5-9b");
		expect(Number(flag(mac ?? "", "-np"))).toBe(thinking.length);
		const turns = [...doc.matchAll(/"maxActiveTurns": (\d+)/g)].map((m) => Number(m[1]));
		expect(turns.length).toBeGreaterThan(0);
		for (const t of turns) expect(t).toBe(thinking.length);

		const ids = new Set(thinking.map((m) => m.id));
		for (const m of raw.members) {
			for (const [, who] of m.brief.matchAll(/@([a-z0-9-]+)/g)) expect(ids, `${m.id} mentions @${who}`).toContain(who);
		}
	});
});
