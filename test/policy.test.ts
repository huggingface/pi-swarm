import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { applyPolicy, DEFAULT_POLICY, loadPolicy } from "../src/policy.ts";

describe("policy", () => {
	it("defaults match the decisions for v1", () => {
		expect(DEFAULT_POLICY).toEqual({
			merge: "user",
			userPosts: "via-coordinator",
			stallTriage: "shortcut",
			maxActiveTurns: 2,
		});
	});

	it("applies valid overrides and reports bad ones", () => {
		const warnings: string[] = [];
		const p = applyPolicy(
			{ ...DEFAULT_POLICY },
			{ merge: "coordinator", stallTriage: "sometimes", maxActiveTurns: 0, budgetUsd: 2, extra: 1 },
			"test",
			(m) => warnings.push(m),
		);
		expect(p.merge).toBe("coordinator");
		expect(p.stallTriage).toBe("shortcut");
		expect(p.maxActiveTurns).toBe(2);
		expect(p.budgetUsd).toBe(2);
		expect(warnings).toHaveLength(3);
	});

	it("layers the project file over the personal file", () => {
		const home = mkdtempSync(join(tmpdir(), "swarm-home-"));
		const cwd = mkdtempSync(join(tmpdir(), "swarm-cwd-"));
		mkdirSync(join(home, ".pi", "agent"), { recursive: true });
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(
			join(home, ".pi", "agent", "swarm.json"),
			JSON.stringify({ merge: "coordinator", maxActiveTurns: 3 }),
		);
		writeFileSync(join(cwd, ".pi", "swarm.json"), JSON.stringify({ userPosts: "direct", maxActiveTurns: 4 }));
		const p = loadPolicy(cwd, () => {}, home);
		expect(p).toMatchObject({ merge: "coordinator", userPosts: "direct", maxActiveTurns: 4 });
	});

	it("survives malformed JSON", () => {
		const cwd = mkdtempSync(join(tmpdir(), "swarm-cwd-"));
		mkdirSync(join(cwd, ".pi"), { recursive: true });
		writeFileSync(join(cwd, ".pi", "swarm.json"), "{nope");
		const warnings: string[] = [];
		expect(loadPolicy(cwd, (m) => warnings.push(m), cwd)).toEqual(DEFAULT_POLICY);
		expect(warnings).toHaveLength(1);
	});
});
