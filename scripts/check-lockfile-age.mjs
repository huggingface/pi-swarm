#!/usr/bin/env node
// Fails if any package-lock.json version was published fewer than N days ago.
// Some registry mirrors (e.g. a 3-day release cooldown) refuse such versions, so `npm install` breaks.
//
//   node scripts/check-lockfile-age.mjs [--days 3] [--lockfile package-lock.json]
//
// Publish times come from the public registry packuments (NPM_REGISTRY overrides it). No dependencies.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	options: {
		days: { type: "string", default: "3" },
		lockfile: { type: "string", default: "package-lock.json" },
	},
});
const days = Number(values.days);
if (!/^\d+(\.\d+)?$/.test(values.days) || !Number.isFinite(days)) {
	console.error(`error: --days must be a non-negative number, got ${JSON.stringify(values.days)}`);
	process.exit(2);
}
const registry = (process.env.NPM_REGISTRY ?? "https://registry.npmjs.org").replace(/\/$/, "");
const lock = JSON.parse(readFileSync(values.lockfile, "utf8"));

/** name -> set of locked versions */
const wanted = new Map();
for (const [path, entry] of Object.entries(lock.packages ?? {})) {
	if (!path || entry.link || !entry.version) continue;
	const name = entry.name ?? path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
	if (!wanted.has(name)) wanted.set(name, new Set());
	wanted.get(name).add(entry.version);
}

async function publishTimes(name) {
	const url = `${registry}/${name.replace("/", "%2F")}`;
	for (let attempt = 1; ; attempt++) {
		try {
			const res = await fetch(url, { headers: { accept: "application/json" } });
			if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
			return (await res.json()).time ?? {};
		} catch (err) {
			if (attempt >= 3) throw new Error(`${url}: ${err.message}`);
			await new Promise((r) => setTimeout(r, 1000 * attempt));
		}
	}
}

const names = [...wanted.keys()];
const cutoff = Date.now() - days * 86_400_000;
const young = [];
const errors = [];
let next = 0;
async function worker() {
	while (next < names.length) {
		const name = names[next++];
		try {
			const time = await publishTimes(name);
			for (const version of wanted.get(name)) {
				const published = time[version];
				if (!published) errors.push(`${name}@${version}: no publish time in the registry`);
				else if (Date.parse(published) > cutoff) young.push({ name, version, published });
			}
		} catch (err) {
			errors.push(err.message);
		}
	}
}
await Promise.all(Array.from({ length: 16 }, worker));

const versions = [...wanted.values()].reduce((n, s) => n + s.size, 0);
for (const e of errors) console.error(`error: ${e}`);
for (const { name, version, published } of young.sort((a, b) => b.published.localeCompare(a.published))) {
	console.error(`too new: ${name}@${version} published ${published}`);
}
if (young.length) {
	console.error(
		`${young.length} locked version(s) are younger than ${days} days: regenerate the lockfile with ` +
			`\`npm install --before=<date>\`, or pin older versions with package.json "overrides".`,
	);
}
if (young.length || errors.length) process.exit(1);
console.log(`ok: all ${versions} locked versions are at least ${days} days old`);
