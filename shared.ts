import {
	constants,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export type RunState = "starting" | "busy" | "idle" | "exited" | "error";

export interface RunMetadata {
	version: 1;
	handle: string;
	name?: string;
	parentSessionId?: string;
	parentSessionFile?: string;
	childSessionId?: string;
	/** PID published by the child; turn-end events are not process exits. */
	pid?: number;
	/** Transcript leaf before the logical turn, including automatic continuations. */
	turnStartId?: string | null;
	/** A Sova session (every child spawned now): Sova runs it headless as its messages arrive. */
	sova?: boolean;
	/** The child's Sova page. */
	page?: string;
	/** Children from before Sova ran them lived in tmux; kept only to read their metadata. */
	tmuxSession?: string;
	tmuxMode?: "window";
	runDir: string;
	/** The child's transcript; "" for a Sova child until its first run writes it. */
	sessionFile: string;
	cwd: string;
	provider: string;
	model: string;
	thinking: string;
	/** Extra pi CLI flags (tools, isolation); Sova applies them to every run. */
	launchArgs?: string[];
	/** Set on older tmux children a parent suspended; no longer written. */
	suspended?: boolean;
	state: RunState;
	/** When `state` last changed; `updateMetadata` keeps it current. */
	stateSince?: string;
	/** One line that says what the child was asked to do. */
	task?: string;
	/** When the parent last received the child's result, from `subagent wait` or a completion message. */
	reportedAt?: string;
	hasStarted: boolean;
	createdAt: string;
	updatedAt: string;
	error?: string;
}

export interface InboxMessage {
	message: string;
	delivery: "auto" | "followUp";
}

interface SessionEntry {
	type: string;
	id: string;
	parentId: string | null;
	message?: unknown;
	customType?: string;
	data?: unknown;
	name?: string;
}

interface AssistantMessage {
	role: "assistant";
	content?: unknown;
	stopReason?: string;
	errorMessage?: string;
}

interface AssistantEntry extends SessionEntry {
	type: "message";
	message: AssistantMessage;
}

export function getAgentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

export function getRunsDir(): string {
	return join(getAgentDir(), "subagents");
}

export function metadataPath(runDir: string): string {
	return join(runDir, "metadata.json");
}

export function inboxDir(runDir: string): string {
	return join(runDir, "inbox");
}

export function isValidRunName(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value.length <= 64 &&
		value.trim() === value &&
		!/[\u0000-\u001f\u007f]/.test(value)
	);
}

export function runDisplayName(metadata: RunMetadata): string {
	return metadata.name ? `${metadata.name} (${metadata.handle})` : metadata.handle;
}

export function readMetadata(runDir: string): RunMetadata | undefined {
	try {
		const value: unknown = JSON.parse(readFileSync(metadataPath(runDir), "utf8"));
		if (typeof value !== "object" || value === null) return undefined;
		const metadata = value as Partial<RunMetadata>;
		if (
			metadata.version !== 1 ||
			typeof metadata.handle !== "string" ||
			(metadata.name !== undefined && !isValidRunName(metadata.name)) ||
			typeof metadata.sessionFile !== "string" ||
			typeof metadata.runDir !== "string"
		) {
			return undefined;
		}
		return metadata as RunMetadata;
	} catch {
		return undefined;
	}
}

export function writeMetadata(metadata: RunMetadata): void {
	mkdirSync(dirname(metadataPath(metadata.runDir)), { recursive: true, mode: 0o700 });
	const target = metadataPath(metadata.runDir);
	const temporary = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(metadata, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	renameSync(temporary, target);
}

export function updateMetadata(runDir: string, patch: Partial<RunMetadata>): RunMetadata | undefined {
	const current = readMetadata(runDir);
	if (!current) return undefined;
	const now = new Date().toISOString();
	const next: RunMetadata = {
		...current,
		...patch,
		version: 1,
		handle: current.handle,
		runDir: current.runDir,
		updatedAt: now,
	};
	if (patch.state && patch.state !== current.state) next.stateSince = now;
	writeMetadata(next);
	return next;
}

export async function waitForRunShutdown(runDir: string, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const metadata = readMetadata(runDir);
		if (!metadata || metadata.state === "exited") return;
		await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 50));
	}
}

/** Archive before every cleanup, including failed launches and children that exited on their own. */
export function removeRunDir(runDir: string): string | undefined {
	const sessionFile = join(runDir, "session.jsonl");
	let archived: string | undefined;
	try {
		let content: string;
		try {
			content = readFileSync(sessionFile, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			content = "";
		}
		// Spawn creates an empty file before Pi starts. There is no transcript to keep yet.
		if (content.length > 0) {
			const header = JSON.parse(content.split("\n", 1)[0]);
			if (
				header?.type !== "session" ||
				typeof header.id !== "string" ||
				!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(header.id) ||
				typeof header.cwd !== "string" || !isAbsolute(header.cwd) ||
				typeof header.timestamp !== "string" ||
				new Date(header.timestamp).toISOString() !== header.timestamp
			) {
				throw new Error("Invalid session header");
			}
			// Match Pi core/session-manager: getDefaultSessionDirPath and newSession.
			// The session header already contains Pi's resolved, absolute cwd.
			const slug = `--${resolve(header.cwd).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
			const sessionDir = join(getAgentDir(), "sessions", slug);
			const timestamp = header.timestamp.replace(/[:.]/g, "-");
			archived = join(sessionDir, `${timestamp}_${header.id}.jsonl`);
			mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
			// Copy then unlink also works across filesystems. EXCL never replaces an existing session.
			copyFileSync(sessionFile, archived, constants.COPYFILE_EXCL);
			unlinkSync(sessionFile);
		}
	} catch (error) {
		throw new Error(`Could not archive transcript; kept run directory ${runDir}: ${error instanceof Error ? error.message : String(error)}`);
	}
	rmSync(runDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	return archived;
}

export function pidIsLive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		// Permission errors do not prove that a process exited.
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/** Sova's address on this box. */
export function sovaURL(): string {
	return (process.env.SOVA_URL || "http://127.0.0.1:7717").replace(/\/+$/, "");
}

/** A call to Sova as this pi session (X-Pi-SessionID), answered as JSON or text. */
export async function sova(path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	if (process.env.PI_SESSION_ID) headers["X-Pi-SessionID"] = process.env.PI_SESSION_ID;
	let response: Response;
	try {
		response = await fetch(`${sovaURL()}${path}`, { method: "POST", headers, body: JSON.stringify(body ?? {}) });
	} catch (error) {
		throw new Error(`Sova is not answering at ${sovaURL()}: subagents run as Sova sessions (${error instanceof Error ? error.message : String(error)})`);
	}
	const text = (await response.text()).trim();
	let json: Record<string, unknown> = {};
	try { json = JSON.parse(text); } catch { /* a plain-text refusal */ }
	return { status: response.status, json, text };
}

/** A session's lock, held by the pi that has it open (a Sova run, or a person's pi). */
export function sessionLockPath(sessionId: string): string {
	return join(homedir(), ".cache", "pi", "session-locks", `${sessionId}.lock`);
}

/** True while a pi holds the session's lock. Read from /proc/locks, so asking never takes the lock from Sova. */
export function lockHeld(sessionId: string): boolean {
	let inode: number;
	try {
		inode = statSync(sessionLockPath(sessionId)).ino;
	} catch {
		return false;
	}
	try {
		return readFileSync("/proc/locks", "utf8").split("\n").some((line) => line.includes("FLOCK") && line.split(/\s+/).some((field) => field.endsWith(`:${inode}`)));
	} catch {
		return false;
	}
}

/** The transcript of a session, in any project's session directory. */
export function findSessionFile(sessionId: string): string | undefined {
	const root = join(getAgentDir(), "sessions");
	let dirs: string[];
	try { dirs = readdirSync(root); } catch { return undefined; }
	for (const dir of dirs) {
		try {
			const name = readdirSync(join(root, dir)).find((file) => file.endsWith(`_${sessionId}.jsonl`));
			if (name) return join(root, dir, name);
		} catch { /* not a directory */ }
	}
	return undefined;
}

/** The run with its transcript: a file once a Sova child's first run has written it, or Sova's store. */
export function resolveRun(metadata: RunMetadata): RunMetadata {
	if (!metadata.sova || metadata.sessionFile || !metadata.childSessionId) return metadata;
	const sessionFile = findSessionFile(metadata.childSessionId)
		?? (storedSession(metadata.childSessionId, Number.MAX_SAFE_INTEGER)?.stored ? STORED + metadata.childSessionId : undefined);
	return sessionFile ? (updateMetadata(metadata.runDir, { sessionFile }) ?? { ...metadata, sessionFile }) : metadata;
}

/** The leaf of a transcript's active branch now, so the next result is read after it. */
export function transcriptLeaf(sessionFile: string): string | null {
	return readBranch(sessionFile).at(-1)?.id ?? null;
}

/** A Sova child is live while Sova has a pi on it (a run or a terminal); an older tmux child's is its pid. */
export function runIsLive(metadata: RunMetadata): boolean {
	if (metadata.sova) {
		if (!metadata.childSessionId) return false;
		const sova = storedSession(metadata.childSessionId, Number.MAX_SAFE_INTEGER);
		return sova ? sova.live : lockHeld(metadata.childSessionId);
	}
	return !!metadata.pid && pidIsLive(metadata.pid);
}

/** Where to watch the child: its Sova page, or an older child's process. */
export function runLocation(metadata: RunMetadata): string {
	if (metadata.sova) return `Page: ${metadata.page || `${sovaURL()}/#/s/${metadata.childSessionId}`}`;
	return `Process: ${metadata.pid ?? "unknown"} (a child from before Sova ran subagents)`;
}

/** Stop the child's work: Sova stops a Sova child's run; an older child's process gets SIGTERM. */
export async function stopRun(metadata: RunMetadata): Promise<void> {
	if (metadata.sova) {
		if (!metadata.childSessionId) return;
		const answer = await sova(`/mcp/sessions/${metadata.childSessionId}/stop`);
		// 409: nothing is running, so there is nothing to stop.
		if (answer.status !== 200 && answer.status !== 409) throw new Error(`Sova refused the stop (${answer.status}): ${answer.text}`);
		return;
	}
	if (metadata.pid && pidIsLive(metadata.pid)) {
		try { process.kill(metadata.pid, "SIGTERM"); } catch { /* gone meanwhile */ }
	}
}

export function effectiveRunState(metadata: RunMetadata): RunState {
	if (metadata.state === "error") return "error";
	if (metadata.sova) {
		if (runIsLive(metadata)) return "busy";
		const run = resolveRun(metadata);
		if (!run.sessionFile) return "starting";
		// Idle once the logical turn has a final answer and no run holds the session.
		const { message, reportedOverIntercomAt } = readTurnResult(run);
		return message || reportedOverIntercomAt ? "idle" : "starting";
	}
	if (!runIsLive(metadata)) return "exited";
	// Never trust a lifecycle notification over the actual process.
	if (metadata.state === "exited") return "busy";
	if (metadata.state === "idle" && hasInboxMessages(metadata.runDir)) return "busy";
	return metadata.state;
}

export function hasInboxMessages(runDir: string): boolean {
	try {
		return readdirSync(inboxDir(runDir)).some((file) => file.endsWith(".json"));
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ENOENT";
	}
}

export function listRuns(parentSessionId?: string): RunMetadata[] {
	const root = getRunsDir();
	if (!existsSync(root)) return [];
	const runs: RunMetadata[] = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const metadata = readMetadata(join(root, entry.name));
		if (!metadata) continue;
		if (parentSessionId && metadata.parentSessionId !== parentSessionId) continue;
		runs.push(resolveRun(metadata));
	}
	return runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function isSessionEntry(value: unknown): value is SessionEntry {
	if (typeof value !== "object" || value === null) return false;
	const entry = value as Record<string, unknown>;
	return (
		typeof entry.type === "string" &&
		typeof entry.id === "string" &&
		(entry.parentId === null || typeof entry.parentId === "string")
	);
}

function activeBranch(entries: SessionEntry[]): SessionEntry[] {
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const branch: SessionEntry[] = [];
	const seen = new Set<string>();
	let current = entries.at(-1);
	while (current && !seen.has(current.id)) {
		branch.push(current);
		seen.add(current.id);
		current = current.parentId === null ? undefined : byId.get(current.parentId);
	}
	return branch.reverse();
}

function isAssistantEntry(entry: SessionEntry): entry is AssistantEntry {
	if (entry.type !== "message" || typeof entry.message !== "object" || entry.message === null) return false;
	return (entry.message as Record<string, unknown>).role === "assistant";
}

/** Sova's name for a session it keeps in its store rather than a JSONL file. */
export const STORED = "sova-store:";

/**
 * A session on Sova's store, read from entry `from` on, and whether a pi has
 * it now (a run or a terminal). Undefined when Sova keeps no store. Sync,
 * like the file reads it stands in for.
 */
export function storedSession(sessionId: string, from = 0): { stored: boolean; live: boolean; entries: string[]; next: number } | undefined {
	try {
		const out = execFileSync("curl", ["-sf", "--max-time", "10", "-H", "Content-Type: application/json", "-d", JSON.stringify({ session: sessionId, from }), `${sovaURL()}/kv/session`], { encoding: "utf8", maxBuffer: 1 << 30 });
		return JSON.parse(out);
	} catch {
		return undefined;
	}
}

function readBranch(sessionFile: string): SessionEntry[] {
	let content: string;
	try {
		content = sessionFile.startsWith(STORED)
			? (storedSession(sessionFile.slice(STORED.length))?.entries ?? []).join("\n")
			: readFileSync(sessionFile, "utf8");
	} catch {
		return [];
	}
	const entries: SessionEntry[] = [];
	for (const line of content.split("\n")) {
		if (!line.trim()) continue;
		try {
			const value: unknown = JSON.parse(line);
			if (isSessionEntry(value)) entries.push(value);
		} catch {
			// The final JSONL record may still be in the process of being appended.
		}
	}
	return activeBranch(entries);
}

export function readLatestAssistant(sessionFile: string): AssistantMessage | undefined {
	return readBranch(sessionFile).findLast(isAssistantEntry)?.message;
}

function record(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

/** Read only this logical turn on the active branch, never an earlier result. */
export function readTurnResult(run: RunMetadata, parentName?: string): { message?: AssistantMessage; reportedOverIntercomAt?: string } {
	const branch = readBranch(run.sessionFile);
	const start = run.turnStartId === undefined
		// Older children have no saved boundary. Treat injected messages as new input too.
		? branch.findLastIndex((entry) => entry.type === "custom_message" || (entry.type === "message" && record(entry.message).role === "user"))
		: run.turnStartId === null ? -1 : branch.findIndex((entry) => entry.id === run.turnStartId);
	const turn = branch.slice(start + 1);
	const message = turn.findLast(isAssistantEntry)?.message;
	// An unknown boundary, failed/aborted response or tool-use tail must not hide information.
	if ((run.turnStartId !== null && start < 0) || (message?.stopReason && message.stopReason !== "stop")) return { message };

	const calls = new Set<string>();
	const sentIds = new Set<string>();
	for (const entry of turn) {
		const msg = record(entry.message);
		if (msg.role === "assistant" && Array.isArray(msg.content)) {
			for (const part of msg.content) {
				const call = record(part);
				const args = record(call.arguments);
				if (call.type === "toolCall" && call.name === "intercom" && (args.action === "send" || args.action === "reply") && typeof call.id === "string") calls.add(call.id);
			}
		}
		const details = record(msg.details);
		if (msg.role === "toolResult" && calls.has(String(msg.toolCallId)) && !msg.isError && details.delivered === true && typeof details.messageId === "string") sentIds.add(details.messageId);
		// Nested calls (e.g. codemode) have no standalone toolResult in the transcript.
		const data = record(entry.data);
		if (entry.type === "custom" && entry.customType === "subagent_intercom_report" && typeof data.messageId === "string") sentIds.add(data.messageId);
	}
	const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
	const final = normalize(message ? assistantText(message, "") : "");
	let parentAlias = parentName;
	for (const entry of turn.toReversed()) {
		if (entry.type !== "custom" || entry.customType !== "intercom_sent") continue;
		const data = record(entry.data);
		if (!sentIds.has(String(data.messageId)) || typeof data.to !== "string" || !run.parentSessionId) continue;
		const byId = data.to.length >= 8 && run.parentSessionId.startsWith(data.to);
		if (!byId && parentAlias === undefined && run.parentSessionFile) {
			parentAlias = readBranch(run.parentSessionFile).findLast((item) => item.type === "session_info")?.name ?? "";
		}
		if (!byId && (!parentAlias || data.to !== parentAlias)) continue;
		const text = record(data.message).text;
		if (typeof text !== "string" || typeof data.timestamp !== "number") continue;
		const sent = normalize(text);
		const date = new Date(data.timestamp);
		if (!sent || !Number.isFinite(date.getTime())) continue;
		// Mechanical only: empty, contained, or <=80 chars AND <=20% of the sent text.
		if (!final || sent.includes(final) || (final.length <= 80 && final.length <= sent.length / 5)) {
			return { message, reportedOverIntercomAt: date.toISOString() };
		}
	}
	return { message };
}

export function assistantText(message: AssistantMessage, empty = "(no response text)"): string {
	if (!Array.isArray(message.content)) return message.errorMessage ?? empty;
	const parts: string[] = [];
	for (const item of message.content) {
		if (typeof item !== "object" || item === null) continue;
		const block = item as Record<string, unknown>;
		if (block.type === "text" && typeof block.text === "string") parts.push(block.text);
	}
	return parts.join("\n").trim() || message.errorMessage || empty;
}
