// Subfolder mode, for a folder that is not a git repository with a commit: each member works in a
// folder of its own, and at the end of the run the folders are copied into the project.
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

/** Whether a member's folder holds any file (empty subfolders do not count). */
export function hasFiles(dir: string): boolean {
	if (!existsSync(dir)) return false;
	return readdirSync(dir, { withFileTypes: true }).some((e) =>
		e.isDirectory() ? hasFiles(join(dir, e.name)) : e.isFile(),
	);
}

export interface Collected {
	/** Files copied, relative to the output folder. */
	copied: string[];
	/** Files left alone because the output folder already had a file of that name. */
	skipped: string[];
}

/**
 * Copy every file under `from` into `to`, keeping the layout. A file that already exists in `to`
 * is never overwritten: it is skipped and reported. Symbolic links are not followed.
 */
export function collectFolder(from: string, to: string, base = to, out: Collected = { copied: [], skipped: [] }) {
	if (!existsSync(from)) return out;
	for (const e of readdirSync(from, { withFileTypes: true })) {
		const src = join(from, e.name);
		const dst = join(to, e.name);
		if (e.isDirectory()) {
			collectFolder(src, dst, base, out);
		} else if (e.isFile()) {
			mkdirSync(to, { recursive: true });
			try {
				copyFileSync(src, dst, constants.COPYFILE_EXCL);
				out.copied.push(relative(base, dst));
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "EEXIST" && !lstatSync(dst, { throwIfNoEntry: false })) throw err;
				out.skipped.push(relative(base, dst));
			}
		}
	}
	return out;
}
