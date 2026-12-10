// An uncoloured RenderKit: plain text for model-facing content and tests.
import { wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { defaultClock, type RenderKit, type Th } from "./format.ts";

export const plainTheme: Th = {
	fg: (_color, text) => text,
	bold: (text) => text,
};

export const plainKit: RenderKit = {
	theme: plainTheme,
	markdown: (text, width, indent) => {
		const pad = " ".repeat(indent);
		return text
			.split("\n")
			.flatMap((line) => (line ? wrapTextWithAnsi(line, Math.max(10, width - indent * 2)).map((l) => pad + l) : [""]));
	},
	clock: defaultClock,
};
