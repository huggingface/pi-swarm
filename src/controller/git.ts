// Git worktrees for editing workers: one checkout and branch per worker, beside the repo's
// .pi/swarms/<id>/ folder. Cleanup removes only clean worktrees and always keeps branches.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function git(cwd: string, ...args: string[]): Promise<string> {
	const { stdout } = await run("git", args, { cwd, maxBuffer: 16 * 1024 * 1024 });
	return stdout.trim();
}

export async function repoRoot(cwd: string): Promise<string | undefined> {
	try {
		return await git(cwd, "rev-parse", "--show-toplevel");
	} catch {
		return undefined;
	}
}

/** Whether the repository has a commit to branch from (an unborn branch has none). */
export async function hasCommit(root: string): Promise<boolean> {
	return git(root, "rev-parse", "--verify", "-q", "HEAD^{commit}").then(
		() => true,
		() => false,
	);
}

export interface Worktree {
	member: string;
	branch: string;
	path: string;
	/** A detached scratch checkout for a read-only member. Kept like any worktree when dirty. */
	scratch?: boolean;
}

/** Add a worktree on a new branch from the current HEAD. Branch names are unique per run. */
export async function addWorktree(root: string, runDir: string, member: string, branch: string): Promise<Worktree> {
	const path = join(runDir, "worktrees", member);
	await git(root, "worktree", "add", "-b", branch, path, "HEAD");
	return { member, branch, path };
}

/** A detached checkout of HEAD for a read-only member, so its commands never touch the user's checkout. */
export async function addScratchWorktree(root: string, runDir: string, member: string): Promise<Worktree> {
	const path = join(runDir, "worktrees", member);
	await git(root, "worktree", "add", "--detach", path, "HEAD");
	return { member, branch: "", path, scratch: true };
}

export async function isDirty(path: string): Promise<boolean> {
	return (await git(path, "status", "--porcelain")) !== "";
}

export interface CleanupResult {
	removed: Worktree[];
	kept: { worktree: Worktree; reason: string }[];
}

/**
 * Remove clean worktrees; keep dirty or broken ones so no edit is lost, including a read-only
 * member's scratch checkout (it may hold a report or reproduction). Branches stay either way.
 */
export async function cleanupWorktrees(root: string, trees: Worktree[]): Promise<CleanupResult> {
	const out: CleanupResult = { removed: [], kept: [] };
	for (const wt of trees) {
		if (!existsSync(wt.path)) continue;
		try {
			if (await isDirty(wt.path)) {
				out.kept.push({ worktree: wt, reason: "uncommitted changes" });
				continue;
			}
			await git(root, "worktree", "remove", wt.path);
			out.removed.push(wt);
		} catch (err) {
			out.kept.push({ worktree: wt, reason: err instanceof Error ? err.message.split("\n")[0]! : String(err) });
		}
	}
	return out;
}
