// Render `tmux capture-pane -e -p` output (ANSI SGR) to HTML, then to PNG with headless Chromium.
// Usage: node render.mjs <in.ansi> <out.png> "<title>" [cols] [rows]  (cols is informational)
// Needs playwright-core (npm i --no-save playwright-core) and a Chromium; set CHROMIUM_PATH
// or PLAYWRIGHT_BROWSERS_PATH.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const [input, output, title = "", , rowsArg = "42"] = process.argv.slice(2);
const rows = Number(rowsArg);
const FG = "#dcdde2";
const BG = "#111216";
const PAL = [
	"#1b1c21",
	"#e06c75",
	"#98c379",
	"#e5c07b",
	"#61afef",
	"#c678dd",
	"#56b6c2",
	"#c8ccd4",
	"#5c6370",
	"#ef8a91",
	"#b2d98e",
	"#f0d197",
	"#82c0f3",
	"#d79be6",
	"#7dc9d3",
	"#ffffff",
];

function xterm256(n) {
	if (n < 16) return PAL[n];
	if (n < 232) {
		const v = [0, 95, 135, 175, 215, 255];
		const i = n - 16;
		return rgb(v[Math.floor(i / 36)], v[Math.floor(i / 6) % 6], v[i % 6]);
	}
	const g = 8 + (n - 232) * 10;
	return rgb(g, g, g);
}
const rgb = (r, g, b) => `#${[r, g, b].map((x) => Number(x).toString(16).padStart(2, "0")).join("")}`;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function lineToHtml(line) {
	const st = { fg: null, bg: null, b: false, d: false, i: false, u: false, inv: false };
	let html = "";
	let text = "";
	const flush = () => {
		if (!text) return;
		let fg = st.fg ?? FG;
		let bg = st.bg;
		if (st.inv) [fg, bg] = [bg ?? BG, fg];
		const css = [`color:${fg}`];
		if (bg) css.push(`background:${bg}`);
		if (st.b) css.push("font-weight:bold");
		if (st.d) css.push("opacity:.6");
		if (st.i) css.push("font-style:italic");
		if (st.u) css.push("text-decoration:underline");
		html += `<span style="${css.join(";")}">${esc(text)}</span>`;
		text = "";
	};
	// Strip OSC sequences (hyperlinks, titles) first.
	const clean = line.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "");
	const re = /\x1b\[([0-9;:]*)m|\x1b\[[0-9;?]*[A-Za-z]/g;
	let last = 0;
	for (const m of clean.matchAll(re)) {
		text += clean.slice(last, m.index);
		last = m.index + m[0].length;
		if (m[1] === undefined) continue;
		flush();
		const p = (m[1] || "0").split(/[;:]/).map(Number);
		for (let i = 0; i < p.length; i++) {
			const c = p[i];
			if (c === 0) Object.assign(st, { fg: null, bg: null, b: false, d: false, i: false, u: false, inv: false });
			else if (c === 1) st.b = true;
			else if (c === 2) st.d = true;
			else if (c === 3) st.i = true;
			else if (c === 4) st.u = true;
			else if (c === 7) st.inv = true;
			else if (c === 22) st.b = st.d = false;
			else if (c === 23) st.i = false;
			else if (c === 24) st.u = false;
			else if (c === 27) st.inv = false;
			else if (c === 39) st.fg = null;
			else if (c === 49) st.bg = null;
			else if (c >= 30 && c <= 37) st.fg = PAL[c - 30];
			else if (c >= 90 && c <= 97) st.fg = PAL[c - 90 + 8];
			else if (c >= 40 && c <= 47) st.bg = PAL[c - 40];
			else if (c >= 100 && c <= 107) st.bg = PAL[c - 100 + 8];
			else if (c === 38 || c === 48) {
				const key = c === 38 ? "fg" : "bg";
				if (p[i + 1] === 5) {
					st[key] = xterm256(p[i + 2]);
					i += 2;
				} else if (p[i + 1] === 2) {
					st[key] = rgb(p[i + 2], p[i + 3], p[i + 4]);
					i += 4;
				}
			}
		}
	}
	text += clean.slice(last);
	flush();
	return html || " ";
}

const lines = readFileSync(input, "utf8").replace(/\n$/, "").split("\n").slice(0, rows);
while (lines.length < rows) lines.push("");
const LH = 19;
const font = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf";
const fontBold = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf";
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:Term;src:url(file://${font})}
@font-face{font-family:Term;font-weight:bold;src:url(file://${fontBold})}
body{margin:0;background:#2a2b31;padding:24px}
.win{background:${BG};border-radius:10px;box-shadow:0 10px 40px #0008;overflow:hidden;display:inline-block}
.bar{height:30px;background:#1c1d22;display:flex;align-items:center;padding:0 14px;color:#9a9ca5;font:13px system-ui,sans-serif;gap:7px}
.dot{width:12px;height:12px;border-radius:50%}
.t{flex:1;text-align:center;margin-right:50px}
pre{margin:0;padding:12px 16px;font:15px/${LH}px Term,monospace;color:${FG};white-space:pre}
pre div{height:${LH}px;overflow:hidden}
pre span{display:inline-block;height:${LH}px;vertical-align:top}
</style></head><body><div class="win"><div class="bar"><span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span><span class="dot" style="background:#28c840"></span><span class="t">${esc(title)}</span></div><pre>${lines.map((l) => `<div>${lineToHtml(l)}</div>`).join("")}</pre></div></body></html>`;
const htmlPath = output.replace(/\.png$/, ".html");
writeFileSync(htmlPath, html);

function findChromium() {
	if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
	const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? "/opt/pw-browsers";
	if (!existsSync(root)) return undefined;
	for (const d of readdirSync(root).filter((x) => x.startsWith("chromium_headless_shell"))) {
		const p = join(root, d, "chrome-headless-shell-linux64", "chrome-headless-shell");
		if (existsSync(p)) return p;
	}
	return undefined;
}

// Resolve playwright-core from the working directory too, so it can live outside the repo.
const require = createRequire(join(process.cwd(), "noop.js"));
const { chromium } = require(require.resolve("playwright-core"));
const browser = await chromium.launch({ executablePath: findChromium(), args: ["--allow-file-access-from-files"] });
const page = await browser.newPage({ deviceScaleFactor: 2 });
await page.route(/^(?!file:)/, (route) => route.abort());
await page.goto(`file://${htmlPath}`);
await page.waitForTimeout(150);
await page.locator(".win").screenshot({ path: output });
await browser.close();
