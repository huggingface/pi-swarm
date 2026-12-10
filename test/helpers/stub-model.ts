// A scripted OpenAI-compatible chat endpoint for tests. Pi's `huggingface` provider is pointed
// at it through models.json, so swarm members run real Pi turns with no paid calls.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Step = { text: string } | { tool: string; args?: Record<string, unknown> };

interface ChatMessage {
	role: string;
	content?: unknown;
}

export interface StubRequest {
	member: string;
	/** Index of this turn for the member: user messages seen so far, minus one. */
	turn: number;
	/** Tool results since the turn's prompt. */
	step: number;
	lastUser: string;
	messages: ChatMessage[];
}

export type Script = (req: StubRequest) => Step;

const textOf = (c: unknown): string =>
	typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "";

export class StubModel {
	private server: Server | undefined;
	readonly requests: StubRequest[] = [];
	url = "";

	constructor(private script: Script) {}

	async start(): Promise<string> {
		this.server = createServer((req, res) => {
			let body = "";
			req.on("data", (d) => {
				body += d;
			});
			req.on("end", () => {
				const json = JSON.parse(body || "{}") as { messages?: ChatMessage[]; model?: string };
				const messages = json.messages ?? [];
				const system = messages
					.filter((m) => m.role === "system" || m.role === "developer")
					.map((m) => textOf(m.content))
					.join("\n");
				const member = /You are @([\w-]+)/.exec(system)?.[1] ?? "unknown";
				const users = messages.map((m, i) => ({ m, i })).filter((x) => x.m.role === "user");
				const lastUserIdx = users.at(-1)?.i ?? 0;
				const step = messages.slice(lastUserIdx).filter((m) => m.role === "tool").length;
				const r: StubRequest = {
					member,
					turn: Math.max(0, users.length - 1),
					step,
					lastUser: textOf(users.at(-1)?.m.content),
					messages,
				};
				this.requests.push(r);
				const reply = this.script(r);
				res.writeHead(200, { "content-type": "text/event-stream" });
				const chunk = (delta: unknown, finish: string | null = null) =>
					res.write(
						`data: ${JSON.stringify({ id: "s", object: "chat.completion.chunk", created: 1, model: json.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
					);
				if ("tool" in reply) {
					chunk({
						role: "assistant",
						tool_calls: [
							{
								index: 0,
								id: `call_${this.requests.length}`,
								type: "function",
								function: { name: reply.tool, arguments: JSON.stringify(reply.args ?? {}) },
							},
						],
					});
					chunk({}, "tool_calls");
				} else {
					chunk({ role: "assistant", content: reply.text });
					chunk({}, "stop");
				}
				res.write(
					`data: ${JSON.stringify({ id: "s", object: "chat.completion.chunk", created: 1, model: json.model, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 } })}\n\n`,
				);
				res.end("data: [DONE]\n\n");
			});
		});
		await new Promise<void>((r) => this.server?.listen(0, "127.0.0.1", () => r()));
		const port = (this.server.address() as AddressInfo).port;
		this.url = `http://127.0.0.1:${port}/v1`;
		return this.url;
	}

	count(member: string): number {
		return this.requests.filter((r) => r.member === member).length;
	}

	async stop(): Promise<void> {
		await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
	}
}
