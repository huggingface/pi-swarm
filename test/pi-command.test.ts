// How members launch Pi. A global npm install runs Pi through a `bin/pi` symlink, so argv[1] has
// no `.js`; members must still get `node <cli.js>`, never a bare `node --mode rpc`.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fixturePlan } from "../src/fixtures/gguf-peek.ts";
import { defaultFactory, piCommand } from "../src/index.ts";
import { DEFAULT_POLICY } from "../src/policy.ts";

const NODE = "/opt/node/bin/node";
const CLI = resolve("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");

/** A global-install layout: <prefix>/bin/pi -> ../lib/node_modules/pi/dist/bundle/cli.js. */
function globalInstall(target?: string): { bin: string; cli: string } {
	const prefix = realpathSync(mkdtempSync(join(tmpdir(), "swarm-pi-prefix-")));
	const dist = join(prefix, "lib", "node_modules", "pi", "dist", "bundle");
	mkdirSync(dist, { recursive: true });
	mkdirSync(join(prefix, "bin"));
	const cli = target ?? join(dist, "cli.js");
	if (!target) writeFileSync(cli, "#!/usr/bin/env node\nconsole.log('pi');\n");
	const bin = join(prefix, "bin", "pi");
	symlinkSync(target ?? "../lib/node_modules/pi/dist/bundle/cli.js", bin);
	return { bin, cli };
}

function file(name: string, body: string): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "swarm-pi-shim-")));
	const p = join(dir, name);
	writeFileSync(p, body);
	chmodSync(p, 0o755);
	return p;
}

describe("piCommand", () => {
	it("runs the CLI script argv[1] names", () => {
		const cli = file("cli.js", "console.log('pi');\n");
		expect(piCommand({}, [NODE, cli], NODE)).toEqual({ command: NODE, args: [cli] });
	});

	it("resolves a global install's bin/pi symlink to the cli.js it points at", () => {
		const { bin, cli } = globalInstall();
		expect(piCommand({}, [NODE, bin], NODE)).toEqual({ command: NODE, args: [cli] });
	});

	it("runs an extensionless Node script under the same runtime", () => {
		const shim = file("pi", "#!/usr/bin/env node\nconsole.log('pi');\n");
		expect(piCommand({}, [NODE, shim], NODE)).toEqual({ command: NODE, args: [shim] });
		const abs = file("pi", "#!/usr/local/bin/node --enable-source-maps\nconsole.log('pi');\n");
		expect(piCommand({}, [NODE, abs], NODE)).toEqual({ command: NODE, args: [abs] });
	});

	it("resolves a symlink to an extensionless Node script", () => {
		const shim = file("pi-cli", "#!/usr/bin/env node\nconsole.log('pi');\n");
		const { bin } = globalInstall(shim);
		expect(piCommand({}, [NODE, bin], NODE)).toEqual({ command: NODE, args: [shim] });
	});

	it("executes a non-Node wrapper script directly", () => {
		const wrapper = file("pi", '#!/bin/sh\nexec node /opt/pi/cli.js "$@"\n');
		expect(piCommand({}, [NODE, wrapper], NODE)).toEqual({ command: wrapper, args: [] });
	});

	it("fails clearly under Node when argv[1] is missing, broken or not a file", () => {
		const { bin, cli } = globalInstall();
		rmSync(cli);
		for (const argv1 of [bin, cli, "/nonexistent/bin/pi", tmpdir()])
			expect(() => piCommand({}, [NODE, argv1], NODE)).toThrow(`${argv1} is not a file. Set PI_SWARM_PI`);
		expect(() => piCommand({}, [NODE], NODE)).toThrow(/script path is unknown.*reinstall Pi/);
	});

	it("runs a compiled Pi binary itself when argv[1] is not a script", () => {
		const PI = "/usr/local/bin/pi";
		expect(piCommand({}, [PI, "/$bunfs/root/pi"], PI)).toEqual({ command: PI, args: [] });
		expect(piCommand({}, [PI], PI)).toEqual({ command: PI, args: [] });
	});

	it("PI_SWARM_PI takes precedence over argv[1]", () => {
		const { bin, cli } = globalInstall();
		const other = file("cli.mjs", "console.log('other');\n");
		expect(piCommand({ PI_SWARM_PI: other }, [NODE, bin], NODE)).toEqual({ command: NODE, args: [other] });
		expect(() => piCommand({ PI_SWARM_PI: "/missing/cli.js" }, [NODE, bin], NODE)).toThrow(
			"PI_SWARM_PI=/missing/cli.js is not a file",
		);
		expect(() => piCommand({ PI_SWARM_PI: "/missing/bin/pi" }, [NODE, bin], NODE)).toThrow(/reinstall Pi/);
		expect(piCommand({ PI_SWARM_PI: "pi" }, [NODE, cli], NODE)).toEqual({ command: "pi", args: [] });
		expect(piCommand({ PI_SWARM_PI: bin }, [NODE], NODE)).toEqual({ command: NODE, args: [cli] });
		const wrapper = file("pi", "#!/bin/sh\nexit 0\n");
		expect(piCommand({ PI_SWARM_PI: wrapper }, [NODE, bin], NODE)).toEqual({ command: wrapper, args: [] });
	});

	it("finds a bare PI_SWARM_PI name on PATH, never in the cwd", () => {
		const onPath = file("pi", "#!/bin/sh\necho PATH pi\n");
		const cwd = dirname(file("pi", "#!/usr/bin/env node\nconsole.log('local pi');\n"));
		const was = process.cwd();
		process.chdir(cwd);
		try {
			const pi = piCommand({ PI_SWARM_PI: "pi" }, [NODE, "/nonexistent/bin/pi"], NODE);
			expect(pi).toEqual({ command: "pi", args: [] });
			const r = spawnSync(pi.command, pi.args, { cwd, encoding: "utf8", env: { PATH: dirname(onPath) } });
			expect(r.stdout.trim()).toBe("PATH pi");
		} finally {
			process.chdir(was);
		}
	});

	it("resolves a relative PI_SWARM_PI path against the cwd it was set in", () => {
		const cli = file("cli.js", "console.log('pi');\n");
		const was = process.cwd();
		process.chdir(dirname(cli));
		try {
			expect(piCommand({ PI_SWARM_PI: "./cli.js" }, [NODE], NODE)).toEqual({ command: NODE, args: [cli] });
		} finally {
			process.chdir(was);
		}
	});

	it("refuses to start a swarm whose members could not launch", () => {
		process.env.PI_SWARM_PI = "/nonexistent/bin/pi";
		try {
			expect(() =>
				defaultFactory({ cwd: tmpdir(), plan: fixturePlan(), policy: DEFAULT_POLICY } as Parameters<
					typeof defaultFactory
				>[0]),
			).toThrow("PI_SWARM_PI=/nonexistent/bin/pi is not a file");
		} finally {
			delete process.env.PI_SWARM_PI;
		}
	});

	it("launches real Pi through a bin/pi symlink", () => {
		const { bin } = globalInstall(CLI);
		const pi = piCommand({}, [process.execPath, bin]);
		expect(pi).toEqual({ command: process.execPath, args: [CLI] });
		const r = spawnSync(pi.command, [...pi.args, "--version"], { encoding: "utf8", timeout: 30_000 });
		expect(r.stderr).not.toContain("bad option");
		expect(r.status).toBe(0);
		expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
	});
});
