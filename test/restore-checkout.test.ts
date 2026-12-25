// Putting the user's checkout back where a run found it, when HEAD moved.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkoutState, restoreCheckout } from "../src/controller/git.ts";

const env = {
	...process.env,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@e",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@e",
};
const git = (cwd: string, ...a: string[]) =>
	execFileSync("git", ["-c", "protocol.file.allow=always", ...a], { cwd, encoding: "utf8", env }).trim();
/** The branch checked out, or undefined when HEAD is detached. */
const branchOf = (root: string) => {
	try {
		return git(root, "symbolic-ref", "--short", "HEAD");
	} catch {
		return undefined;
	}
};

/** A repository on main with two commits: README.md holds "one", then "two". */
function repo(): { root: string; first: string; second: string } {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "swarm-restore-")));
	git(root, "init", "-q", "-b", "main");
	writeFileSync(join(root, "README.md"), "one\n");
	git(root, "add", ".");
	git(root, "commit", "-qm", "first");
	const first = git(root, "rev-parse", "HEAD");
	writeFileSync(join(root, "README.md"), "two\n");
	git(root, "commit", "-qam", "second");
	return { root, first, second: git(root, "rev-parse", "HEAD") };
}

describe("restoreCheckout", () => {
	it("puts a detached checkout back on its branch, and keeps what is uncommitted", async () => {
		const { root, second } = repo();
		const before = await checkoutState(root);
		git(root, "checkout", "-q", "--detach", "HEAD");
		writeFileSync(join(root, "notes.txt"), "mine\n");
		expect(await restoreCheckout(root, before)).toEqual({ restored: "git switch main" });
		expect(branchOf(root)).toBe("main");
		expect(git(root, "rev-parse", "HEAD")).toBe(second);
		expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("mine\n");
	});

	it("puts a checkout that switched to another branch back", async () => {
		const { root } = repo();
		git(root, "branch", "other");
		const before = await checkoutState(root);
		git(root, "switch", "-q", "other");
		expect(await restoreCheckout(root, before)).toEqual({ restored: "git switch main" });
		expect(branchOf(root)).toBe("main");
	});

	it("returns a checkout that left its detached HEAD to the commit it was at", async () => {
		const { root, first } = repo();
		git(root, "checkout", "-q", "--detach", first);
		const before = await checkoutState(root);
		git(root, "switch", "-q", "main");
		expect(await restoreCheckout(root, before)).toEqual({ restored: `git switch --detach ${first.slice(0, 7)}` });
		expect(branchOf(root)).toBeUndefined();
		expect(git(root, "rev-parse", "HEAD")).toBe(first);
	});

	it("falls back to the commit when the branch is gone", async () => {
		const { root, second } = repo();
		const before = await checkoutState(root);
		git(root, "checkout", "-q", "--detach", "HEAD");
		git(root, "branch", "-D", "main");
		expect(await restoreCheckout(root, before)).toEqual({ restored: `git switch --detach ${second.slice(0, 7)}` });
		expect(branchOf(root)).toBeUndefined();
		expect(git(root, "rev-parse", "HEAD")).toBe(second);
	});

	it("refuses rather than discard uncommitted work, and says why", async () => {
		const { root, first } = repo();
		const before = await checkoutState(root);
		// An older commit, then an edit to a file that main has changed since: switching back would
		// overwrite it, so git refuses and the edit stays.
		git(root, "checkout", "-q", "--detach", first);
		writeFileSync(join(root, "README.md"), "my edit\n");
		const r = await restoreCheckout(root, before);
		expect(r.restored).toBeUndefined();
		expect(r.error).toMatch(/local changes|would be overwritten/i);
		expect(readFileSync(join(root, "README.md"), "utf8")).toBe("my edit\n");
		expect(branchOf(root)).toBeUndefined();
		expect(git(root, "rev-parse", "HEAD")).toBe(first);
		// A branch that still exists is never swapped for a detached HEAD behind the user's back.
		expect(git(root, "rev-parse", "--verify", "-q", "refs/heads/main")).toBe(before.head);
	});

	it("reports a repository with no commit to return to", async () => {
		const { root } = repo();
		const before = { ...(await checkoutState(root)), branch: undefined, head: undefined };
		const r = await restoreCheckout(root, before);
		expect(r.restored).toBeUndefined();
		expect(r.error).toMatch(/no commit/);
	});
});
