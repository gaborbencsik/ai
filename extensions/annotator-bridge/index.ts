// Pi Annotator Bridge — the `/listen` companion for the browser and VS Code
// annotator clients in ../chrome-extension and ../vscode-extension.
//
// The loopback-only Node server preserves the existing omp-annotator wire
// protocol so installed clients continue to work unchanged.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Type } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { WebSocketServer, type WebSocket } from "ws";

const PORT_RANGE_START = 4747;
const PORT_RANGE_END = 4756;
const MAX_BODY_BYTES = 1024 * 1024;

interface BridgePayload {
	sessionId?: unknown;
	pageUrl?: unknown;
	pageTitle?: unknown;
	subject?: unknown;
	client?: unknown;
	capturedAt?: unknown;
	message?: unknown;
	annotations?: unknown;
}

interface AnnotationQueueState {
	server: Server | null;
	webSocketServer: WebSocketServer | null;
	port: number | null;
	sessionId: string | null;
	sockets: Set<WebSocket>;
	submitted: number;
	shuttingDown: boolean;
}

type BodyResult =
	| { ok: true; value: unknown }
	| { ok: false; status: 400 | 413; error: "invalid json" | "request too large" };

export default function annotatorBridge(pi: ExtensionAPI) {
	const state: AnnotationQueueState = {
		server: null,
		webSocketServer: null,
		port: null,
		sessionId: null,
		sockets: new Set(),
		submitted: 0,
		shuttingDown: false,
	};
	let agentBusy = false;
	let submissionPending = false;
	let pendingResetTimer: NodeJS.Timeout | null = null;
	let submissionTail: Promise<void> = Promise.resolve();
	let startPromise: Promise<{ port: number; sessionId: string }> | null = null;
	let stopPromise: Promise<boolean> | null = null;

	function writeJson(res: ServerResponse, data: unknown, status = 200, origin?: string) {
		res.writeHead(status, {
			"content-type": "application/json; charset=utf-8",
			...(origin
				? {
						"access-control-allow-origin": origin,
						"access-control-allow-headers": "content-type",
						vary: "Origin",
					}
				: {}),
		});
		res.end(JSON.stringify(data));
	}

	function rejectUpgrade(socket: import("node:stream").Duplex, status: 403 | 404) {
		const reason = status === 404 ? "Not Found" : "Forbidden";
		socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
	}

	function broadcast(message: Record<string, unknown>) {
		const encoded = JSON.stringify(message);
		for (const socket of state.sockets) {
			if (socket.readyState !== socket.OPEN) {
				state.sockets.delete(socket);
				continue;
			}
			try {
				socket.send(encoded);
			} catch {
				state.sockets.delete(socket);
				socket.terminate();
			}
		}
	}

	function formatBatch(payload: BridgePayload, sessionId: string): string {
		const subject = typeof payload.subject === "string" && payload.subject ? payload.subject : "page";
		const annotations = Array.isArray(payload.annotations) ? payload.annotations : [];
		const lines: string[] = [];
		lines.push(`📝 **Annotációk érkeztek (${subject}) — ${annotations.length} elem**`);
		const pageUrl = typeof payload.pageUrl === "string" ? payload.pageUrl : "";
		const pageTitle = typeof payload.pageTitle === "string" ? payload.pageTitle : "";
		if (pageTitle || pageUrl) lines.push(`Oldal: ${pageTitle}${pageUrl ? ` — ${pageUrl}` : ""}`);
		const note = typeof payload.message === "string" ? payload.message.trim() : "";
		if (note) lines.push(`Üzenet: ${note}`);
		lines.push("");
		for (const [i, raw] of annotations.entries()) {
			const annotation = (raw ?? {}) as Record<string, unknown>;
			const kind = typeof annotation.kind === "string" ? annotation.kind : "note";
			const target =
				typeof annotation.xpath === "string" && annotation.xpath
					? `\`${annotation.xpath}\``
					: typeof annotation.pageUrl === "string" && annotation.pageUrl
						? annotation.pageUrl
						: "(nincs cél)";
			const snippet = typeof annotation.elementSnippet === "string" ? annotation.elementSnippet.trim() : "";
			const selected = typeof annotation.selectedText === "string" ? annotation.selectedText.trim() : "";
			const body = typeof annotation.note === "string" ? annotation.note.trim() : "";
			lines.push(`${i + 1}. **[${kind}]** ${target}`);
			if (snippet) lines.push(`   elem: ${snippet.slice(0, 200)}`);
			if (selected) lines.push(`   kijelölés: „${selected.slice(0, 240)}"`);
			if (body) lines.push(`   megjegyzés: ${body}`);
			const region = annotation.region as Record<string, unknown> | undefined;
			if (
				region &&
				typeof region.xNorm === "number" && Number.isFinite(region.xNorm) &&
				typeof region.yNorm === "number" && Number.isFinite(region.yNorm) &&
				typeof region.wNorm === "number" && Number.isFinite(region.wNorm) &&
				typeof region.hNorm === "number" && Number.isFinite(region.hNorm)
			) {
				lines.push(
					`   kép régió: x=${region.xNorm.toFixed(3)} y=${region.yNorm.toFixed(3)} w=${region.wNorm.toFixed(3)} h=${region.hNorm.toFixed(3)}`,
				);
			}
		}
		lines.push("");
		lines.push(`_Küldte: ${typeof payload.client === "string" ? payload.client : "ismeretlen kliens"} · bridge session: ${sessionId}_`);
		return lines.join("\n");
	}

	async function readJson(req: IncomingMessage): Promise<BodyResult> {
		const contentLength = req.headers["content-length"];
		if (contentLength !== undefined) {
			const parsedLength = Number(contentLength);
			if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) {
				req.resume();
				return { ok: false, status: 400, error: "invalid json" };
			}
			if (parsedLength > MAX_BODY_BYTES) {
				req.resume();
				return { ok: false, status: 413, error: "request too large" };
			}
		}

		return await new Promise<BodyResult>((resolve) => {
			const chunks: Buffer[] = [];
			let size = 0;
			let oversized = false;
			req.on("data", (chunk: Buffer | string) => {
				if (oversized) return;
				const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
				size += buffer.length;
				if (size > MAX_BODY_BYTES) {
					oversized = true;
					chunks.length = 0;
					return;
				}
				chunks.push(buffer);
			});
			req.once("end", () => {
				if (oversized) {
					resolve({ ok: false, status: 413, error: "request too large" });
					return;
				}
				try {
					resolve({ ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
				} catch {
					resolve({ ok: false, status: 400, error: "invalid json" });
				}
			});
			req.once("error", () => resolve({ ok: false, status: 400, error: "invalid json" }));
		});
	}

	function submitBatch(text: string, count: number): Promise<number> {
		const operation = submissionTail.then(() => {
			const deliverAsFollowUp = agentBusy || submissionPending;
			submissionPending = true;
			if (pendingResetTimer) clearTimeout(pendingResetTimer);
			pendingResetTimer = setTimeout(() => {
				submissionPending = false;
				pendingResetTimer = null;
			}, 1000);
			if (deliverAsFollowUp) pi.sendUserMessage(text, { deliverAs: "followUp" });
			else pi.sendUserMessage(text);
			state.submitted += count;
			return state.submitted;
		});
		submissionTail = operation.then(() => undefined, () => undefined);
		return operation;
	}

	function makeRequestHandler(sessionId: string) {
		return async (req: IncomingMessage, res: ServerResponse) => {
			const url = new URL(req.url ?? "/", "http://127.0.0.1");
			const origin = req.headers.origin;

			if (req.method === "OPTIONS" && req.headers["access-control-request-method"]) {
				res.writeHead(204, {
					"access-control-allow-origin": origin ?? "*",
					"access-control-allow-methods": "GET, POST, OPTIONS",
					"access-control-allow-headers": "content-type",
					"access-control-max-age": "600",
					...(origin ? { vary: "Origin" } : {}),
				});
				res.end();
				return;
			}

			if (url.pathname === "/__bridge/ping" && req.method === "GET") {
				writeJson(
					res,
					{ service: "omp-annotator", sessionId: state.sessionId, port: state.port },
					200,
					origin,
				);
				return;
			}
			if (url.pathname === "/__bridge/config" && req.method === "GET") {
				writeJson(
					res,
					{
						sessionId: state.sessionId,
						port: state.port,
						wsUrl: `ws://127.0.0.1:${state.port}/__bridge/ws`,
					},
					200,
					origin,
				);
				return;
			}
			if (url.pathname === "/__bridge/send" && req.method === "POST") {
				const body = await readJson(req);
				if (!body.ok) {
					writeJson(res, { error: body.error }, body.status, origin);
					return;
				}
				const payload = (body.value ?? {}) as BridgePayload;
				if (typeof payload.sessionId !== "string" || payload.sessionId !== state.sessionId) {
					writeJson(res, { error: "sessionId mismatch" }, 409, origin);
					return;
				}
				if (!Array.isArray(payload.annotations) || payload.annotations.length === 0) {
					writeJson(res, { error: "no annotations" }, 400, origin);
					return;
				}
				try {
					const totalSubmitted = await submitBatch(formatBatch(payload, sessionId), payload.annotations.length);
					writeJson(
						res,
						{
							ok: true,
							received: payload.annotations.length,
							// Wire-compatible name; this counts accepted submissions because Pi has no delivery acknowledgment.
							totalDelivered: totalSubmitted,
						},
						200,
						origin,
					);
				} catch {
					writeJson(res, { error: "submission rejected" }, 503, origin);
				}
				return;
			}
			writeJson(res, { error: "not found" }, 404, origin);
		};
	}

	async function stopImpl(): Promise<boolean> {
		if (startPromise) {
			try {
				await startPromise;
			} catch {
				// A failed start has nothing to stop.
			}
		}
		const server = state.server;
		const webSocketServer = state.webSocketServer;
		if (!server && !webSocketServer) return false;

		state.shuttingDown = true;
		state.server = null;
		state.webSocketServer = null;
		state.port = null;
		state.sessionId = null;
		for (const socket of state.sockets) socket.terminate();
		state.sockets.clear();

		await Promise.allSettled([
			new Promise<void>((resolve) => {
				if (!webSocketServer) return resolve();
				webSocketServer.close(() => resolve());
			}),
			new Promise<void>((resolve) => {
				if (!server) return resolve();
				server.close(() => resolve());
				server.closeAllConnections();
			}),
		]);
		return true;
	}

	async function stop(): Promise<boolean> {
		if (stopPromise) return stopPromise;
		stopPromise = stopImpl();
		try {
			return await stopPromise;
		} finally {
			stopPromise = null;
		}
	}

	async function startImpl(): Promise<{ port: number; sessionId: string }> {
		const sessionId = crypto.randomUUID();

		for (let port = PORT_RANGE_START; port <= PORT_RANGE_END; port++) {
			const webSocketServer = new WebSocketServer({ noServer: true });
			const server = createServer(makeRequestHandler(sessionId));
			server.on("upgrade", (req, socket, head) => {
				const url = new URL(req.url ?? "/", "http://127.0.0.1");
				if (url.pathname !== "/__bridge/ws") {
					rejectUpgrade(socket, 404);
					return;
				}
				if (state.shuttingDown || state.server !== server) {
					rejectUpgrade(socket, 403);
					return;
				}
				webSocketServer.handleUpgrade(req, socket, head, (webSocket) => {
					if (state.shuttingDown || state.server !== server) {
						webSocket.terminate();
						return;
					}
					webSocketServer.emit("connection", webSocket, req);
				});
			});
			webSocketServer.on("connection", (socket) => {
				if (state.shuttingDown || state.server !== server) {
					socket.terminate();
					return;
				}
				state.sockets.add(socket);
				socket.on("close", () => state.sockets.delete(socket));
				socket.on("error", () => state.sockets.delete(socket));
				socket.on("message", () => {
					// Clients are receive-only; messages are accepted only as keepalives.
				});
			});

			try {
				await new Promise<void>((resolve, reject) => {
					server.once("error", reject);
					server.listen(port, "127.0.0.1", () => {
						server.off("error", reject);
						resolve();
					});
				});
				state.server = server;
				state.webSocketServer = webSocketServer;
				state.port = port;
				state.sessionId = sessionId;
				state.submitted = 0;
				state.shuttingDown = false;
				return { port, sessionId };
			} catch (error) {
				webSocketServer.close();
				server.close();
				if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || port === PORT_RANGE_END) throw error;
			}
		}
		throw new Error("No annotator bridge port available");
	}

	async function start(): Promise<{ port: number; sessionId: string }> {
		if (stopPromise) await stopPromise;
		if (state.server && state.port && state.sessionId) return { port: state.port, sessionId: state.sessionId };
		if (startPromise) return startPromise;
		startPromise = startImpl();
		try {
			return await startPromise;
		} finally {
			startPromise = null;
		}
	}

	pi.registerCommand("listen", {
		description: "Start, inspect, or stop the annotator bridge (usage: /listen [status|stop])",
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			const action = args.trim().toLowerCase();
			if (action === "status") {
				if (state.server && state.port && state.sessionId) {
					ctx.ui.notify(
						`Annotator bridge: http://127.0.0.1:${state.port} (session ${state.sessionId.slice(0, 8)}, submitted ${state.submitted})`,
						"info",
					);
				} else ctx.ui.notify("Annotator bridge is not running", "info");
				return;
			}
			if (action === "stop") {
				ctx.ui.notify((await stop()) ? "Annotator bridge stopped" : "Annotator bridge is not running", "info");
				return;
			}
			if (action) {
				ctx.ui.notify("Usage: /listen [status|stop]", "error");
				return;
			}
			try {
				const { port, sessionId } = await start();
				ctx.ui.notify(`Annotator bridge: http://127.0.0.1:${port} (session ${sessionId.slice(0, 8)})`, "info");
			} catch (error) {
				ctx.ui.notify(`Annotator bridge failed: ${String(error)}`, "error");
			}
		},
	});

	pi.registerCommand("listen-stop", {
		description: "Stop the annotator bridge (compatibility alias for /listen stop)",
		handler: async (_args: string, ctx: ExtensionCommandContext) => {
			ctx.ui.notify((await stop()) ? "Annotator bridge stopped" : "Annotator bridge is not running", "info");
		},
	});

	pi.registerTool({
		name: "annotator_reload_page",
		label: "Annotator: Reload Pages",
		description: "Ask annotator-attached browser tabs to reload (auto if the user is idle)",
		parameters: Type.Object({ reason: Type.Optional(Type.String()) }),
		async execute(_id, params) {
			broadcast({ type: "reload", reason: params.reason ?? "agent requested reload", auto: true });
			return { content: [{ type: "text", text: `reload signaled to ${state.sockets.size} tab(s)` }], details: undefined };
		},
	});

	pi.registerTool({
		name: "annotator_highlight",
		label: "Annotator: Highlight Element",
		description: "Scroll to and flash an element in annotator-attached browser tabs by XPath",
		parameters: Type.Object({ xpath: Type.String() }),
		async execute(_id, params) {
			broadcast({ type: "highlight", xpath: params.xpath });
			return { content: [{ type: "text", text: `highlight signaled for ${params.xpath}` }], details: undefined };
		},
	});

	pi.on("before_agent_start", () => {
		agentBusy = true;
		submissionPending = false;
		if (pendingResetTimer) clearTimeout(pendingResetTimer);
		pendingResetTimer = null;
	});
	pi.on("agent_settled", () => {
		agentBusy = false;
		submissionPending = false;
	});
	pi.on("session_shutdown", async () => {
		if (pendingResetTimer) clearTimeout(pendingResetTimer);
		await stop();
	});
}
