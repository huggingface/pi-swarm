import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { MemberState } from "../types.ts";

/** The subset of Pi's Theme the swarm UI uses; Pi's Theme satisfies it structurally. */
export type ThemeColor =
	| "accent"
	| "border"
	| "borderMuted"
	| "success"
	| "error"
	| "warning"
	| "muted"
	| "dim"
	| "text"
	| "toolTitle";

export interface Th {
	fg(color: ThemeColor, text: string): string;
	bold(text: string): string;
}

/** Everything a view needs from the host: theme colours and Pi's Markdown renderer. */
export interface RenderKit {
	theme: Th;
	/** Render Markdown to lines no wider than `width`, indented by `indent` columns. */
	markdown(text: string, width: number, indent: number): string[];
	/** Format an epoch-ms time as HH:MM (or HH:MM:SS with `seconds`). */
	clock?(ts: number, seconds?: boolean): string;
}

// truncateToWidth closes a truncated line with a full reset, which would also drop a panel
// background applied around the line. Reset only foreground and text attributes instead.
const SOFT_RESET = "\x1b[22;23;24;27;29;39m";
export const clip = (s: string, w: number): string => {
	if (w <= 0) return "";
	if (visibleWidth(s) <= w) return s;
	return truncateToWidth(s, w, "…").replaceAll("\x1b[0m", SOFT_RESET);
};
export const pad = (s: string, n: number): string => s + " ".repeat(Math.max(0, n - visibleWidth(s)));
export const lpad = (s: string, n: number): string => " ".repeat(Math.max(0, n - visibleWidth(s))) + s;
/** Truncate then pad, so a column never pushes the next one. */
export const cell = (s: string, n: number): string => pad(clip(s, n), n);

/** Left and right parts on one line; the left side is truncated to make room. */
export function spread(left: string, right: string, width: number): string {
	const rw = visibleWidth(right);
	if (rw + 2 > width) return clip(left, width);
	const l = clip(left, width - rw - 2);
	return l + " ".repeat(Math.max(2, width - visibleWidth(l) - rw)) + right;
}

export const hints = (t: Th, items: readonly (readonly [string, string])[]): string =>
	items.map(([k, d]) => t.fg("dim", k) + t.fg("muted", ` ${d}`)).join(t.fg("dim", " · "));

export function tokens(n: number): string {
	if (n < 1000) return String(n);
	if (n < 10_000) return `${(n / 1000).toFixed(1)}k`;
	if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
	return `${(n / 1e6).toFixed(n < 10e6 ? 2 : 1)}M`;
}

export function usd(n: number): string {
	if (n === 0) return "$0";
	if (n < 0.01) return `$${n.toFixed(4)}`;
	if (n < 1) return `$${n.toFixed(3)}`;
	return `$${n.toFixed(2)}`;
}

export function duration(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ${s % 60}s`;
	return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function ago(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	if (s < 60) return `${s}s ago`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m ago`;
	return `${Math.floor(m / 60)}h ago`;
}

export function defaultClock(ts: number, seconds = false): string {
	const d = new Date(ts);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${two(d.getHours())}:${two(d.getMinutes())}${seconds ? `:${two(d.getSeconds())}` : ""}`;
}

export function dot(t: Th, s: MemberState, flagged = false): string {
	if (flagged) return t.fg("error", "●");
	switch (s) {
		case "working":
			return t.fg("success", "●");
		case "tool":
			return t.fg("warning", "◐");
		case "starting":
			return t.fg("muted", "◌");
		case "rules":
			return t.fg("dim", "◇");
		case "killed":
			return t.fg("error", "✕");
		case "stopped":
			return t.fg("muted", "■");
		default:
			return t.fg("dim", "○");
	}
}

export function stateText(t: Th, s: MemberState, w: number, flagged = false): string {
	const label = flagged ? "looping" : s;
	const p = cell(label, w);
	if (flagged) return t.fg("error", t.bold(p));
	if (s === "working") return t.fg("success", p);
	if (s === "tool") return t.fg("warning", p);
	if (s === "killed") return t.fg("error", p);
	return t.fg("muted", p);
}

/** A context bar; `frac` is clamped to 0–1. */
export function bar(t: Th, frac: number, w: number): string {
	const f = Math.min(1, Math.max(0, frac));
	const full = Math.round(f * w);
	const col: ThemeColor = f > 0.85 ? "error" : f > 0.6 ? "warning" : "success";
	return t.fg(col, "█".repeat(full)) + t.fg("dim", "░".repeat(w - full));
}

/** First line of a post, without Markdown backticks. */
export const oneLine = (text: string): string => (text.split("\n")[0] ?? "").replace(/`/g, "");

export const route = (from: string, to: readonly string[]): string =>
	from === "system" ? "system" : `${from} → ${to.length ? to.join(", ") : "all"}`;
