// How members launch Pi. A global npm install runs Pi through a `bin/pi` symlink, so argv[1] has
// no `.js`; members must still get `node <cli.js>`, never a bare `node --mode rpc`.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { piCommand } from "../src/index.ts";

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

	it("falls back to the runtime itself when argv[1] is missing or not a file", () => {
		expect(piCommand({}, [NODE], NODE)).toEqual({ command: NODE, args: [] });
		expect(piCommand({}, [NODE, "/nonexistent/bin/pi"], NODE)).toEqual({ command: NODE, args: [] });
		expect(piCommand({}, [NODE, tmpdir()], NODE)).toEqual({ command: NODE, args: [] });
	});

	it("PI_SWARM_PI takes precedence over argv[1]", () => {
		const { bin, cli } = globalInstall();
		const other = file("cli.mjs", "console.log('other');\n");
		expect(piCommand({ PI_SWARM_PI: other }, [NODE, bin], NODE)).toEqual({ command: NODE, args: [other] });
		expect(piCommand({ PI_SWARM_PI: "/missing/cli.js" }, [NODE, bin], NODE)).toEqual({
			command: NODE,
			args: ["/missing/cli.js"],
		});
		expect(piCommand({ PI_SWARM_PI: "pi" }, [NODE, cli], NODE)).toEqual({ command: "pi", args: [] });
		expect(piCommand({ PI_SWARM_PI: bin }, [NODE], NODE)).toEqual({ command: NODE, args: [cli] });
		const wrapper = file("pi", "#!/bin/sh\nexit 0\n");
		expect(piCommand({ PI_SWARM_PI: wrapper }, [NODE, bin], NODE)).toEqual({ command: wrapper, args: [] });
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
