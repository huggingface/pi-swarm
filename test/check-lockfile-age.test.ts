// scripts/check-lockfile-age.mjs against a stub registry, so no network calls.
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "check-lockfile-age.mjs");
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

/** Publish times served by the stub registry, by package name. */
const times: Record<string, Record<string, string>> = {
	ws: { "8.23.1": ago(10), "8.23.2": ago(1) },
	"@scope/pkg": { "1.0.0": ago(30) },
};

let server: Server;
let registry: string;
beforeAll(async () => {
	server = createServer((req, res) => {
		const name = decodeURIComponent((req.url ?? "/").slice(1));
		const time = times[name];
		res.writeHead(time ? 200 : 404, { "content-type": "application/json" });
		res.end(JSON.stringify(time ? { name, time } : { error: "not found" }));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

function lockfile(packages: Record<string, { version: string }>): string {
	const path = join(mkdtempSync(join(tmpdir(), "lock-age-")), "package-lock.json");
	writeFileSync(path, JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "root" }, ...packages } }));
	return path;
}

function run(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		execFile(
			process.execPath,
			[SCRIPT, ...args],
			{ env: { ...process.env, NPM_REGISTRY: registry } },
			(err, stdout, stderr) => resolve({ code: err ? Number(err.code) : 0, stdout, stderr }),
		);
	});
}

describe("check-lockfile-age", () => {
	it("passes when every locked version is old enough", async () => {
		const lock = lockfile({
			"node_modules/ws": { version: "8.23.1" },
			"node_modules/@scope/pkg": { version: "1.0.0" },
		});
		const { code, stdout } = await run("--lockfile", lock);
		expect(code).toBe(0);
		expect(stdout).toContain("ok: all 2 locked versions are at least 3 days old");
	});

	it("fails on a version younger than --days, including nested copies", async () => {
		const lock = lockfile({
			"node_modules/ws": { version: "8.23.1" },
			"node_modules/a/node_modules/ws": { version: "8.23.2" },
		});
		const { code, stderr } = await run("--lockfile", lock);
		expect(code).toBe(1);
		expect(stderr).toContain("too new: ws@8.23.2");
		expect(stderr).not.toContain("ws@8.23.1");
		expect((await run("--lockfile", lock, "--days", "0.5")).code).toBe(0);
	});

	it("fails when the registry has no publish time for a version", async () => {
		const lock = lockfile({ "node_modules/ws": { version: "9.9.9" } });
		const { code, stderr } = await run("--lockfile", lock);
		expect(code).toBe(1);
		expect(stderr).toContain("ws@9.9.9: no publish time");
	});

	it.each(["abc", "-1", "", "Infinity", "3d"])("rejects --days %j", async (days) => {
		const lock = lockfile({ "node_modules/ws": { version: "8.23.2" } });
		const { code, stderr } = await run("--lockfile", lock, `--days=${days}`);
		expect(code).toBe(2);
		expect(stderr).toContain("--days must be a non-negative number");
	});
});
