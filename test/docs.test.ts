// Keeps the llama.cpp docs, the Mac quickstart, their models.json and the smoke plan in step, so the copy-paste setup cannot drift.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { buildPlan, hostedModelFrom, type PlanInput } from "../src/plan.ts";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const quickstart = read("docs/quickstart-llama-cpp-mac.md");
/** Both llama.cpp pages: every check below holds for each command and config in either. */
const doc = `${read("docs/llama-cpp.md")}\n${quickstart}`;
const modelsPath = join(root, "docs/llama-cpp.models.json");
/** The model the Mac quickstart and section serve. */
const MAC = "nanbeige4.3-3b";
const provider = JSON.parse(read("docs/llama-cpp.models.json")).providers.llamacpp;

/** Each `llama-server` command in a shell block that serves a model, with its continuation lines joined. */
const commands = [...doc.matchAll(/```sh\n([\s\S]*?)```/g)]
	.map((m) => (m[1] ?? "").replace(/\\\n\s*/g, " "))
	.flatMap((block) =>
		block.split("\n").filter((l) => l.trimStart().startsWith("llama-server ") && l.includes(" -hf ")),
	);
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
		expect(ids).toEqual(expect.arrayContaining(["nanbeige4.3-3b", "qwen3.5-9b", "qwen3.8-27b"]));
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
			hostedModelFrom({ id: MAC, provider: "llamacpp", contextWindow: 32768, maxTokens: 16384 }),
		);
		const thinking = plan.members.filter((m) => m.role !== "monitor");
		expect(thinking.map((m) => m.id)).toEqual(["coordinator", "impl", "tests", "verifier"]);

		const mac = commands.find((c) => flag(c, "--alias") === MAC);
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

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. */
const slug = (heading: string) =>
	heading
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s-]/gu, "")
		.replace(/\s/g, "-");
const anchors = (md: string) => [...md.matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1] ?? ""));
const all = (re: RegExp, text = quickstart) => [...text.matchAll(re)].map((m) => m[1] ?? "");

describe("Mac quickstart", () => {
	it("serves the same llama-server command as llama-cpp.md", () => {
		const mac = commands.filter((c) => flag(c, "--alias") === MAC).map((c) => c.trim().replace(/\s+/g, " "));
		expect(mac.length).toBe(2);
		expect(mac[1]).toBe(mac[0]);
	});

	it("installs the Pi version, cutoff and Node floor the repo pins", () => {
		const pkg = JSON.parse(read("package.json"));
		const readme = read("README.md");
		const pi = pkg.devDependencies["@earendil-works/pi-coding-agent"];
		expect(all(/pi-coding-agent@(\d[\d.]*\d)/g)).toEqual([pi]);
		expect(all(/pi-coding-agent@(\d[\d.]*\d)/g, readme)).toEqual([pi]);
		expect(quickstart).toMatch(/\npi --version\n/);
		expect(all(/It prints `(\S+)`/g)).toEqual([pi]);
		const dates = (text: string) => [...new Set(all(/--before=(\d{4}-\d{2}-\d{2})/g, text))];
		expect(dates(quickstart)).toHaveLength(1);
		expect(dates(quickstart)).toEqual(dates(readme));
		expect(all(/`node -v` should print v(\S+) or later/g)).toEqual([pkg.engines.node.replace(/^>=/, "")]);
	});

	it("every repo path it copies and every link and anchor it uses exist", () => {
		const paths = all(/~\/pi-swarm\/([\w./-]+)/g).map((p) => p.replace(/[.]$/, ""));
		expect(paths).toEqual(expect.arrayContaining(["docs/llama-cpp.models.json", "docs/smoke-plan.json"]));
		for (const p of paths) expect(existsSync(join(root, p)), p).toBe(true);
		for (const page of ["docs/quickstart-llama-cpp-mac.md", "docs/llama-cpp.md"]) {
			const text = read(page);
			for (const [, file, anchor] of text.matchAll(/\]\(([\w.-]*\.md)?(?:#([\w-]+))?\)/g)) {
				if (file) expect(existsSync(join(root, "docs", file)), `${page}: ${file}`).toBe(true);
				const target = file ? read(join("docs", file)) : text;
				if (anchor) expect(anchors(target), `${page}: ${file ?? ""}#${anchor}`).toContain(anchor);
			}
		}
		expect(read("README.md")).toContain("](docs/quickstart-llama-cpp-mac.md)");
	});

	it("checks the server on the provider's port with the served model id", () => {
		const port = new URL(provider.baseUrl).port;
		const ports = all(/(?:localhost|127\.0\.0\.1):(\d+)/g);
		expect(ports.length).toBeGreaterThanOrEqual(4);
		for (const p of ports) expect(p).toBe(port);
		const ids = provider.models.map((m: { id: string }) => m.id);
		for (const id of [...all(/"model": "([^"]+)"/g)]) expect(ids).toContain(id);
	});

	it("starts /swarm plan on the plan file the project setup copies in", () => {
		const [dest] = all(/cp ~\/pi-swarm\/docs\/smoke-plan\.json (\S+)/g);
		const [planArg] = all(/\/swarm plan (\S+)/g);
		expect(dest).toBe(".pi/");
		expect(planArg).toBe(`${dest}smoke-plan.json`);
	});

	it("teardown removes the served model's cache directory", () => {
		const mac = commands.find((c) => flag(c, "--alias") === MAC) ?? "";
		const [org, repo] = (flag(mac, "-hf") ?? "").replace(/:.*$/, "").split("/");
		expect(quickstart).toContain(`rm -rf ~/.cache/huggingface/hub/models--${org}--${repo}`);
	});

	it("has no comments in shell blocks, which interactive zsh would pass on as arguments", () => {
		for (const [, block] of doc.matchAll(/```sh\n([\s\S]*?)```/g)) {
			for (const line of (block ?? "").split("\n")) expect(line, line).not.toMatch(/(^|\s)#(\s|$)/);
		}
	});

	it("runs the smoke test in a fresh mktemp directory and deletes only that and the model cache", () => {
		expect(quickstart).toContain(`SMOKE=$(mktemp -d "\${TMPDIR:-/tmp}/swarm-smoke.XXXXXX")`);
		const targets = all(/rm -rf (\S+)/g);
		expect(targets).toContain('"$SMOKE"');
		for (const t of targets)
			expect(t, t).toMatch(/^("\$SMOKE"|~\/\.cache\/huggingface\/hub\/models--[\w.-]+--[\w.-]+)$/);
	});

	it("loads the extension in every Pi command, with -e where the page has no pi install step", () => {
		for (const page of ["docs/quickstart-llama-cpp-mac.md", "docs/llama-cpp.md"]) {
			const text = read(page);
			const installs = /^pi install \S+$/m.test(text);
			for (const [cmd] of text.matchAll(/^\s*(?:cd \S+ && )?pi (?:-e \S+ )?--provider llamacpp .*$/gm)) {
				if (!installs) expect(cmd, `${page}: ${cmd}`).toMatch(/\bpi -e \S+ /);
			}
		}
		expect(/^pi install ~\/pi-swarm$/m.test(quickstart)).toBe(true);
	});
});
