// Shared helpers for the campaign harnesses (bench/smoke.ts, bench/e2e.ts).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { HostedModel } from "../src/types.ts";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const PI_CLI = join(ROOT, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
export const MEMBER_EXT = join(ROOT, "src/member.ts");
export const INDEX_EXT = join(ROOT, "src/index.ts");

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until(cond: () => boolean, ms: number, what: string): Promise<void> {
	const end = Date.now() + ms;
	while (!cond()) {
		if (Date.now() > end) throw new Error(`timed out after ${Math.round(ms / 1000)} s waiting for ${what}`);
		await sleep(100);
	}
}

/** `--key value` and `--flag` arguments. */
export function args(argv = process.argv.slice(2)): Record<string, string> {
	const out: Record<string, string> = {};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]!;
		if (!a.startsWith("--")) continue;
		const next = argv[i + 1];
		if (next === undefined || next.startsWith("--")) out[a.slice(2)] = "true";
		else {
			out[a.slice(2)] = next;
			i++;
		}
	}
	return out;
}

export const agentDir = (): string => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");

interface ModelEntry {
	id: string;
	contextWindow?: number;
	maxTokens?: number;
	cost?: { input?: number; output?: number };
}

/** The model's limits and prices from Pi's models.json, where the pinned IDs are configured. */
export function loadModel(provider: string, id: string): HostedModel {
	const file = join(agentDir(), "models.json");
	if (!existsSync(file)) throw new Error(`${file} not found; see docs/models.example.json`);
	const json = JSON.parse(readFileSync(file, "utf8")) as { providers?: Record<string, { models?: ModelEntry[] }> };
	const entry = json.providers?.[provider]?.models?.find((m) => m.id === id);
	if (!entry) throw new Error(`${provider}/${id} is not in ${file}; see docs/models.example.json`);
	const i = id.lastIndexOf(":");
	const pin = provider === "huggingface" && i > 0 ? id.slice(i + 1) : undefined;
	return {
		provider,
		model: pin ? id.slice(0, i) : id,
		...(pin ? { pin } : {}),
		route: provider === "huggingface" ? "HF router" : provider,
		contextWindow: entry.contextWindow ?? 0,
		maxOutputTokens: entry.maxTokens ?? 0,
		price: { input: entry.cost?.input ?? 0, output: entry.cost?.output ?? 0 },
	};
}

/** A fresh git repo, optionally seeded from a fixture directory, with one commit on main. */
export function tmpRepo(prefix: string, fixture?: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	if (fixture) cpSync(fixture, dir, { recursive: true });
	else writeFileSync(join(dir, "README.md"), "smoke\n");
	const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
	g("init", "-q", "-b", "main");
	g("config", "user.email", "swarm-bench@example.com");
	g("config", "user.name", "swarm-bench");
	g("add", ".");
	g("commit", "-qm", "fixture");
	return dir;
}

export function writeJson(file: string, data: unknown): void {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(data, null, "\t")}\n`);
}

/** A filesystem-safe label for a model, e.g. huggingface-Qwen-Qwen3.8-27B-wafer. */
export const label = (provider: string, id: string): string => `${provider}-${id}`.replace(/[^\w.-]+/g, "-");

export const median = (xs: number[]): number => {
	if (!xs.length) return 0;
	const s = [...xs].sort((a, b) => a - b);
	const m = Math.floor(s.length / 2);
	return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The harness commit: PI_SWARM_COMMIT when the code was exported without .git (HF Jobs). */
export const commitOf = (): string => {
	if (process.env.PI_SWARM_COMMIT) return process.env.PI_SWARM_COMMIT;
	try {
		return execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT }).toString().trim();
	} catch {
		return "unknown";
	}
};
