// @mention parsing for board posts. Only names on the roster count, and code is ignored,
// so `@pytest.fixture` in a snippet or an unknown @name never wakes anyone.
import type { MemberId } from "../types.ts";

const FENCED = /```[\s\S]*?(```|$)/g;
const INLINE = /`[^`\n]*`/g;
const MENTION = /(^|[^\w@./-])@([a-z][\w-]*)/gi;

/** Roster members mentioned in `text`, in order of first mention, without duplicates. */
export function parseMentions(text: string, roster: readonly MemberId[]): MemberId[] {
	const known = new Map(roster.map((id) => [id.toLowerCase(), id]));
	const prose = text.replace(FENCED, " ").replace(INLINE, " ");
	const out: MemberId[] = [];
	for (const m of prose.matchAll(MENTION)) {
		const id = known.get((m[2] ?? "").toLowerCase());
		if (id && !out.includes(id)) out.push(id);
	}
	return out;
}
