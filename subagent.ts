#!/usr/bin/env node

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
	assistantText,
	effectiveRunState,
	getRunsDir,
	inboxDir,
	listRuns,
	readTurnResult,
	readMetadata,
	removeRunDir,
	resolveRun,
	runDisplayName,
	runIsLive,
	runLocation,
	isValidRunName,
	sova,
	sovaURL,
	stopRun,
	storedSession,
	transcriptLeaf,
	type InboxMessage,
	type RunMetadata,
	updateMetadata,
	waitForRunShutdown,
	writeMetadata,
} from "./shared.ts";

const VALID_THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

function fail(message: string): never {
	throw new Error(message);
}

function usage(): never {
	fail(`Usage:
  subagent spawn [--name <name>] [--provider <provider>] [--model <model>] [--thinking <level>]
    [--cwd <dir>] [--tools <names>] [--no-extensions] [--no-skills]
    [--no-prompt-templates] [--no-context-files] (--prompt <text> | --file <path>)...
  subagent status <handle|name>
  subagent rename <handle|name> <name>
  subagent send <handle|name> [--follow-up] <message>
  subagent wait <handle|name> [--timeout <seconds>]
  subagent stop <handle|name|#s-tag|session id>
  subagent adopt (<handle> | --from <parent-session-id>)
  subagent list`);
}

function valueAfter(args: string[], index: number, option: string): string {
	const value = args[index + 1];
	if (!value || value.startsWith("--")) fail(`${option} requires a value`);
	return value;
}

function normalizeRunName(value: string): string {
	const name = value.trim();
	if (!isValidRunName(name)) fail("Subagent name must be a single line of 1 to 64 characters");
	return name;
}

function runDirForHandle(handle: string): string {
	if (!/^[a-z0-9]+$/.test(handle)) fail(`Invalid subagent handle: ${handle}`);
	return join(getRunsDir(), handle);
}

/** A run by its handle, or by the name `list` shows when this session has exactly one run so named. */
function getRun(ref: string): RunMetadata {
	if (/^[a-z0-9]+$/.test(ref)) {
		const metadata = readMetadata(runDirForHandle(ref));
		if (metadata) return resolveRun(metadata);
	}
	const named = listRuns(process.env.PI_SESSION_ID || undefined).filter((run) => run.name === ref);
	if (named.length === 1) return resolveRun(named[0]);
	if (named.length > 1) fail(`${named.length} subagents are named ${ref}: use a handle (${named.map((run) => run.handle).join(", ")})`);
	fail(`Unknown subagent: ${ref}`);
}

/** A name Sova accepts for a session: letters, digits, '.', '_' and '-'. */
function sovaName(name: string | undefined, handle: string): string {
	return (name ?? "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-._]+|-+$/g, "").slice(0, 40) || `sub-${handle}`;
}

function generateHandle(): string {
	mkdirSync(getRunsDir(), { recursive: true, mode: 0o700 });
	for (let attempt = 0; attempt < 100; attempt++) {
		const handle = randomBytes(3).toString("hex");
		if (!existsSync(runDirForHandle(handle))) return handle;
	}
	fail("Could not allocate a unique subagent handle");
}

async function spawnSubagent(args: string[]): Promise<void> {
	if (process.env.PI_SUBAGENT_RUN_DIR) fail("Nested subagents are disabled");
	if (!process.env.PI_SESSION_ID) fail("spawn runs inside a pi session (PI_SESSION_ID is unset): the child reports to it");
	let name: string | undefined;
	let provider = process.env.PI_PROVIDER;
	let model = process.env.PI_MODEL;
	let thinking = process.env.PI_REASONING_LEVEL || "medium";
	let cwd = process.cwd();
	let tools: string | undefined;
	let noExtensions = false;
	let noSkills = false;
	let noPromptTemplates = false;
	let noContextFiles = false;
	const prompts: string[] = [];
	const files: string[] = [];

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		switch (arg) {
			case "--name":
				name = normalizeRunName(valueAfter(args, i, arg));
				i++;
				break;
			case "--provider":
				provider = valueAfter(args, i, arg);
				i++;
				break;
			case "--model":
				model = valueAfter(args, i, arg);
				i++;
				break;
			case "--thinking":
				thinking = valueAfter(args, i, arg);
				i++;
				break;
			case "--cwd":
				cwd = resolve(valueAfter(args, i, arg));
				i++;
				break;
			case "--tools":
				tools = valueAfter(args, i, arg);
				i++;
				break;
			case "--no-extensions":
				noExtensions = true;
				break;
			case "--no-skills":
				noSkills = true;
				break;
			case "--no-prompt-templates":
				noPromptTemplates = true;
				break;
			case "--no-context-files":
				noContextFiles = true;
				break;
			case "--prompt":
				prompts.push(valueAfter(args, i, arg));
				i++;
				break;
			case "--file": {
				const file = resolve(valueAfter(args, i, arg));
				if (!existsSync(file)) fail(`File not found: ${file}`);
				files.push(file);
				i++;
				break;
			}
			default:
				fail(`Unknown spawn argument: ${arg}`);
		}
	}

	provider ||= "auto";
	model ||= "default";
	if (!VALID_THINKING_LEVELS.has(thinking)) fail(`Invalid thinking level: ${thinking}`);
	if (tools !== undefined && !tools.split(",").some((name) => name.trim()))
		fail("--tools requires at least one tool name");
	if (prompts.length === 0 && files.length === 0) fail("spawn requires at least one --prompt or --file");
	if (!existsSync(cwd)) fail(`Working directory not found: ${cwd}`);

	const handle = generateHandle();
	const runDir = runDirForHandle(handle);
	const launchArgs: string[] = [];
	if (tools) launchArgs.push("--tools", tools);
	if (noExtensions) launchArgs.push("--no-extensions");
	if (noSkills) launchArgs.push("--no-skills");
	if (noPromptTemplates) launchArgs.push("--no-prompt-templates");
	if (noContextFiles) launchArgs.push("--no-context-files");
	// Sova reports the work this session asked for once, when it ends with no wait of the child's left.
	const reports = `Your answer to this message, and to each message I send you, reaches me on its own ` +
		`once that work ends with no wait of yours left: end it with the result and its file path. ` +
		`Never tell me progress or that result; tell #s-${process.env.PI_SESSION_ID!.slice(-7)} only a question I must answer or a failure that blocks you.`;
	const text = [...files.map((file) => `Read ${file}`), ...(prompts.length > 0 ? [`Task:\n${prompts.join("\n\n")}`] : []), reports].join("\n\n");

	// Sova starts the child as a headless session under this one: it runs as each message arrives,
	// and each run this session asked for comes back here as its own message.
	const body = { name: sovaName(name, handle), dir: cwd, text, child: true,
		args: ["--provider", provider, "--model", model, "--thinking", thinking, ...launchArgs] };
	let answer = await sova("/mcp/sessions", body);
	if (answer.status === 409 && /holds the name/.test(answer.text)) {
		answer = await sova("/mcp/sessions", { ...body, name: `${body.name.slice(0, 40)}-${handle}` });
	}
	const session = answer.json.session;
	if (answer.status !== 200 || typeof session !== "string") fail(`Sova did not start the subagent (${answer.status}): ${answer.text}`);

	// Sova runs it on auto/default when the asked model is at its limit for hours, and says so.
	const note = typeof answer.json.note === "string" ? answer.json.note : "";

	const now = new Date().toISOString();
	const metadata: RunMetadata = {
		version: 1,
		handle,
		name,
		parentSessionId: process.env.PI_SESSION_ID,
		parentSessionFile: process.env.PI_SESSION_FILE || undefined,
		childSessionId: session,
		sova: true,
		page: typeof answer.json.url === "string" ? answer.json.url : undefined,
		turnStartId: null,
		runDir,
		sessionFile: "",
		cwd,
		provider: note ? "auto" : provider,
		model: note ? "default" : model,
		thinking,
		launchArgs,
		state: "starting",
		stateSince: now,
		task: (prompts[0] ?? files.map((file) => basename(file)).join(", ")).trim().split("\n")[0].slice(0, 160),
		hasStarted: false,
		createdAt: now,
		updatedAt: now,
	};
	writeMetadata(metadata);
	process.stdout.write(`Spawned ${runDisplayName(metadata)}\nState: busy\nSession: #s-${session.slice(-7)}\n${runLocation(metadata)}\n${note ? `${note}\n` : ""}`);
}

function statusSubagent(args: string[]): void {
	if (args.length !== 1) usage();
	const metadata = getRun(args[0]);
	process.stdout.write(
		`${runDisplayName(metadata)}: ${effectiveRunState(metadata)} (${metadata.provider}/${metadata.model}, ${metadata.thinking})\n${runLocation(metadata)}\n`,
	);
}

function renameSubagent(args: string[]): void {
	if (args.length !== 2) usage();
	const metadata = getRun(args[0]);
	const name = normalizeRunName(args[1]);
	const updated = updateMetadata(metadata.runDir, { name });
	if (!updated) fail(`Could not rename subagent: ${metadata.handle}`);
	process.stdout.write(`Renamed ${runDisplayName(updated)}\n`);
}

async function sendSubagent(args: string[]): Promise<void> {
	const handle = args.shift();
	if (!handle) usage();
	let followUp = false;
	const messageParts: string[] = [];
	for (const arg of args) {
		if (arg === "--follow-up") followUp = true;
		else if (arg.startsWith("--")) fail(`Unknown send argument: ${arg}`);
		else messageParts.push(arg);
	}
	const message = messageParts.join(" ").trim();
	if (!message) fail("send requires a message");
	const metadata = getRun(handle);
	if (metadata.sova) {
		// A Sova child gets it as a tell: steered into its run, or a new run once it is idle.
		const before = effectiveRunState(metadata);
		const turnStartId = metadata.sessionFile ? transcriptLeaf(metadata.sessionFile) : undefined;
		const answer = await sova("/tell", { id: `subagent-${handle}-${Date.now()}`, to: metadata.childSessionId, text: message });
		if (answer.status !== 202 && answer.status !== 200) fail(`Sova did not deliver it (${answer.status}): ${answer.text}`);
		// 202 also answers a message Sova only stored: held goes out when this run ends, kept or dropped never does.
		const { status, reason } = answer.json;
		if (status === "held") {
			process.stdout.write(`Not yet delivered to ${runDisplayName(metadata)}: ${reason}\n`);
			return;
		}
		if (status !== "accepted" && status !== "duplicate") fail(`${runDisplayName(metadata)} did not get it: ${reason || answer.text}`);
		if (turnStartId !== undefined) updateMetadata(metadata.runDir, { turnStartId });
		process.stdout.write(`${before === "busy" ? "Steered" : "Prompted"} ${runDisplayName(metadata)}\n`);
		return;
	}
	if (!runIsLive(metadata)) fail(`${handle} is not running`);

	const queueDir = inboxDir(metadata.runDir);
	mkdirSync(queueDir, { recursive: true, mode: 0o700 });
	const id = `${Date.now()}-${randomBytes(4).toString("hex")}`;
	const target = join(queueDir, `${id}.json`);
	const temporary = `${target}.tmp`;
	const payload: InboxMessage = { message, delivery: followUp ? "followUp" : "auto" };
	writeFileSync(temporary, `${JSON.stringify(payload)}\n`, { encoding: "utf8", mode: 0o600 });
	renameSync(temporary, target);

	const state = effectiveRunState(metadata);
	const verb = followUp && state === "busy" ? "Queued follow-up for" : state === "idle" ? "Prompted" : "Steered";
	process.stdout.write(`${verb} ${runDisplayName(metadata)}\n`);
}

function parseTimeout(args: string[]): number {
	if (args.length === 0) return 1800;
	if (args.length !== 2 || args[0] !== "--timeout") usage();
	const timeout = Number(args[1]);
	if (!Number.isInteger(timeout) || timeout <= 0) fail("--timeout must be a positive integer");
	return timeout;
}

async function waitSubagent(args: string[]): Promise<void> {
	const handle = args.shift();
	if (!handle) usage();
	const timeoutSeconds = parseTimeout(args);
	const deadline = Date.now() + timeoutSeconds * 1000;

	while (Date.now() < deadline) {
		const metadata = getRun(handle);
		const state = effectiveRunState(metadata);
		if (state === "error") fail(metadata.error || `${handle} ended without an answer: ${(metadata.childSessionId && storedSession(metadata.childSessionId, Number.MAX_SAFE_INTEGER)?.noAnswer) || "no reason given"}`);
		if (state === "exited") fail(`${handle} exited before finishing`);
		if ((metadata.hasStarted || metadata.sova) && state === "idle") {
			const { message, reportedOverIntercomAt } = readTurnResult(metadata);
			if (!message && !reportedOverIntercomAt) fail(`${handle} finished without an assistant response`);
			process.stdout.write(reportedOverIntercomAt
				? `${metadata.name ?? handle} finished (reported over intercom at ${reportedOverIntercomAt})\n`
				: `${handle} finished\n\n${assistantText(message!)}\n`);
			// The parent extension skips its completion message for a result printed here.
			updateMetadata(metadata.runDir, { reportedAt: new Date().toISOString() });
			if (message?.stopReason === "error" || message?.stopReason === "aborted") process.exitCode = 1;
			return;
		}
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
	}
	fail(`Timed out after ${timeoutSeconds}s waiting for ${handle}`);
}

/** The session a full id or an #s- tag names, unless it is a child `list` shows; undefined for a handle or a name. */
async function startedSession(ref: string): Promise<string | undefined> {
	const tag = /^#?s-([0-9a-f]{7})$/.exec(ref)?.[1];
	const id = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ref) ? ref : undefined;
	if (!tag && !id) return undefined;
	const child = listRuns(process.env.PI_SESSION_ID || undefined).find((run) => run.childSessionId && (id ? run.childSessionId === id : run.childSessionId.endsWith(tag!)));
	if (child) fail(`${ref} is your subagent ${runDisplayName(child)}: use its handle`);
	if (id) return id;
	const response = await fetch(`${sovaURL()}/agents?limit=2000`);
	if (!response.ok) fail(`Sova could not look up ${ref} (${response.status})`);
	const { agents } = (await response.json()) as { agents: { session: string; tag: string }[] };
	const sessions = agents.filter((agent) => agent.tag === `#s-${tag}`).map((agent) => agent.session);
	if (sessions.length !== 1) fail(`${ref} names ${sessions.length || "no"} sessions here: use the full session id`);
	return sessions[0];
}

/** Stop the run of a session this one started with `pane`: Sova says whether it may, and the session lives on. */
async function stopSession(ref: string, session: string): Promise<void> {
	const answer = await sova(`/mcp/sessions/${session}/stop`);
	if (answer.status === 409) process.stdout.write(`${ref}: ${answer.text}\n`);
	else if (answer.status !== 200) fail(`Sova refused the stop (${answer.status}): ${answer.text}`);
	else process.stdout.write(`Stopped the run of ${ref}${answer.json.retired ? "" : "; a message starts it again"}\n`);
}

async function stopSubagent(args: string[]): Promise<void> {
	if (args.length !== 1) usage();
	const session = await startedSession(args[0]);
	if (session) {
		await stopSession(args[0], session);
		return;
	}
	const metadata = getRun(args[0]);
	const wasRunning = runIsLive(metadata);
	await stopRun(metadata);
	if (wasRunning && !metadata.sova) await waitForRunShutdown(metadata.runDir);
	const archived = removeRunDir(metadata.runDir) ?? (metadata.sessionFile || undefined);
	process.stdout.write(`Stopped ${runDisplayName(metadata)}\n`);
	if (archived) process.stdout.write(`Transcript: ${archived}\n`);
}

/** Move children to this session, e.g. after a handover, so their reports and `list` come here. */
function adoptSubagents(args: string[]): void {
	const sessionId = process.env.PI_SESSION_ID;
	if (!sessionId) fail("adopt runs inside a pi session (PI_SESSION_ID is unset)");
	let runs: RunMetadata[];
	if (args[0] === "--from" && args.length === 2) {
		const from = args[1];
		if (from.length < 7) fail("--from needs at least 7 characters of the parent's session id");
		runs = listRuns().filter((run) => run.parentSessionId?.startsWith(from) || run.parentSessionId?.endsWith(from));
	} else if (args.length === 1) {
		runs = [getRun(args[0])];
	} else usage();
	if (runs.length === 0) fail("No subagents to adopt");
	if (runs.some((run) => run.sova)) fail("A Sova subagent reports to the session that started it; message it with tell instead");
	for (const run of runs) {
		// Not suspended: its old parent may have failed to stop it, and a suspended run whose pid
		// is stale gets relaunched on this session's next start, beside the copy still running.
		updateMetadata(run.runDir, { parentSessionId: sessionId, parentSessionFile: process.env.PI_SESSION_FILE || undefined, suspended: undefined });
		process.stdout.write(`Adopted ${runDisplayName(run)}  ${effectiveRunState(run)}\n`);
	}
}

function listSubagents(args: string[]): void {
	if (args.length !== 0) usage();
	const runs = listRuns(process.env.PI_SESSION_ID || undefined);
	if (runs.length === 0) {
		process.stdout.write("No subagents\n");
		return;
	}
	for (const metadata of runs) {
		process.stdout.write(
			`${runDisplayName(metadata)}  ${effectiveRunState(metadata).padEnd(8)}  ${metadata.provider}/${metadata.model}  ${metadata.thinking}\n`,
		);
	}
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const command = args.shift();
	switch (command) {
		case "spawn":
			await spawnSubagent(args);
			break;
		case "status":
			statusSubagent(args);
			break;
		case "rename":
			renameSubagent(args);
			break;
		case "send":
			await sendSubagent(args);
			break;
		case "wait":
			await waitSubagent(args);
			break;
		case "stop":
			await stopSubagent(args);
			break;
		case "adopt":
			adoptSubagents(args);
			break;
		case "list":
			listSubagents(args);
			break;
		default:
			usage();
	}
}

main().catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
	process.exitCode = 1;
});
