// The local board. The controller is its only writer: it appends to board.jsonl and keeps
// plan.json, members.json and results.json beside it. Members reach it through the socket server.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BoardEntry, MemberId, PostKind } from "../types.ts";
import { parseMentions } from "./mentions.ts";

export interface BoardDraft {
	to?: MemberId[];
	kind?: PostKind;
	text: string;
	ref?: number;
}

export interface BoardPage {
	entries: BoardEntry[];
	last: number;
}

export interface BoardStatus {
	posts: number;
	cursors: Record<MemberId, number>;
	unread: Record<MemberId, number[]>;
}

/** The seam from docs/ARCHITECTURE.md: a hosted board can replace the local one later. */
export interface BoardBackend {
	post(author: BoardEntry["from"], message: BoardDraft): Promise<BoardEntry>;
	read(since: number, reader?: MemberId): Promise<BoardPage>;
	status(): Promise<BoardStatus>;
	subscribe(wake: (entry: BoardEntry) => void): () => void;
}

export class LocalBoard implements BoardBackend {
	readonly entries: BoardEntry[] = [];
	readonly cursors = new Map<MemberId, number>();
	private listeners = new Set<(e: BoardEntry) => void>();
	readonly file: string;

	constructor(
		readonly dir: string,
		readonly roster: MemberId[],
		private clock: () => number = Date.now,
	) {
		mkdirSync(dir, { recursive: true });
		this.file = join(dir, "board.jsonl");
		if (existsSync(this.file)) {
			for (const line of readFileSync(this.file, "utf8").split("\n")) {
				if (line.trim()) this.entries.push(JSON.parse(line) as BoardEntry);
			}
		}
		for (const id of roster) this.cursors.set(id, 0);
	}

	get last(): number {
		return this.entries.at(-1)?.seq ?? 0;
	}

	/** Mentioned roster members: explicit recipients plus @names in the text, minus the author. */
	recipients(entry: Pick<BoardEntry, "from" | "to" | "text">): MemberId[] {
		const ids = [...entry.to, ...parseMentions(entry.text, this.roster)];
		return [...new Set(ids)].filter((id) => id !== entry.from && this.roster.includes(id));
	}

	postSync(author: BoardEntry["from"], draft: BoardDraft): BoardEntry {
		const text = draft.text.trim();
		if (!text) throw new Error("post_message needs some text");
		const to = (draft.to ?? []).map((t) => t.replace(/^@/, ""));
		const unknown = to.filter((t) => !this.roster.includes(t));
		if (unknown.length) throw new Error(`Unknown member ${unknown.map((u) => `@${u}`).join(", ")}`);
		const entry: BoardEntry = {
			seq: this.last + 1,
			ts: this.clock(),
			from: author,
			to,
			kind: draft.kind ?? "message",
			text,
			...(draft.ref ? { ref: draft.ref } : {}),
		};
		entry.to = this.recipients(entry);
		appendFileSync(this.file, `${JSON.stringify(entry)}\n`);
		this.entries.push(entry);
		// Posting does not advance the author's read cursor: a mention that arrived after its last
		// read must stay unread until it is read or delivered.
		for (const l of this.listeners) l(entry);
		return entry;
	}

	async post(author: BoardEntry["from"], draft: BoardDraft): Promise<BoardEntry> {
		return this.postSync(author, draft);
	}

	readSync(since: number, reader?: MemberId, limit = 50): BoardPage {
		const entries = this.entries.filter((e) => e.seq > since).slice(0, limit);
		const last = entries.at(-1)?.seq ?? since;
		if (reader) this.markRead(reader, last);
		return { entries, last };
	}

	async read(since: number, reader?: MemberId): Promise<BoardPage> {
		return this.readSync(since, reader);
	}

	markRead(member: MemberId, seq: number): void {
		this.cursors.set(member, Math.max(this.cursors.get(member) ?? 0, seq));
	}

	/** Posts addressed to `member` after its read cursor. */
	unreadFor(member: MemberId): number[] {
		const cursor = this.cursors.get(member) ?? 0;
		return this.entries.filter((e) => e.seq > cursor && e.to.includes(member)).map((e) => e.seq);
	}

	async status(): Promise<BoardStatus> {
		return {
			posts: this.entries.length,
			cursors: Object.fromEntries(this.cursors),
			unread: Object.fromEntries(this.roster.map((id) => [id, this.unreadFor(id)])),
		};
	}

	subscribe(wake: (entry: BoardEntry) => void): () => void {
		this.listeners.add(wake);
		return () => this.listeners.delete(wake);
	}

	writeJson(name: "plan.json" | "members.json" | "results.json", data: unknown): void {
		writeFileSync(join(this.dir, name), `${JSON.stringify(data, null, "\t")}\n`);
	}
}
