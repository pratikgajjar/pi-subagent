// `wait` ends when its child will never answer. Run: node --test test/
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cli = join(import.meta.dirname, "..", "subagent.ts");
const session = "01a2a1f2-d2d7-792e-86c5-c465965c454e";

/** Waits on a child whose session Sova describes by `replies`, one per read, the last one repeated. */
async function wait(replies) {
	const home = mkdtempSync(join(tmpdir(), "subagent-wait-"));
	const runDir = join(home, "subagents", "a1b2c3");
	mkdirSync(runDir, { recursive: true });
	writeFileSync(join(runDir, "metadata.json"), JSON.stringify({ version: 1, sessionFile: "", handle: "a1b2c3", name: "review", runDir, sova: true, state: "busy",
		parentSessionId: "me", childSessionId: session, turnStartId: null, createdAt: "2026-01-01T00:00:00Z", stateSince: "2026-01-01T00:00:00Z" }));
	let reads = 0;
	const server = createServer((_request, response) => {
		const reply = replies[Math.min(reads++, replies.length - 1)];
		response.end(JSON.stringify({ stored: false, live: false, entries: [], next: 0, ...reply }));
	});
	await new Promise((done) => server.listen(0, "127.0.0.1", done));
	const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: home, PI_SESSION_ID: "me", SOVA_URL: `http://127.0.0.1:${server.address().port}` };
	const child = spawn(process.execPath, [cli, "wait", "a1b2c3", "--timeout", "4"], { env });
	let out = "";
	child.stdout.on("data", (chunk) => (out += chunk));
	child.stderr.on("data", (chunk) => (out += chunk));
	const code = await new Promise((done) => child.on("close", done));
	server.close();
	rmSync(home, { recursive: true, force: true });
	return { code, out, reads };
}

const answer = JSON.stringify({ type: "message", id: "1", parentId: null, timestamp: "2026-01-01T00:00:00Z", message: { role: "assistant", content: [{ type: "text", text: "the result" }], stopReason: "stop" } });

test("a child whose pi never started fails with the reason", async () => {
	const { code, out } = await wait([{ live: true }, { noAnswer: "pi exited with code 1: Unknown option" }]);
	assert.notEqual(code, 0);
	assert.match(out, /ended without an answer: pi exited with code 1: Unknown option/);
});

test("a child that left a transcript and no answer fails too", async () => {
	const { code, out } = await wait([{ stored: true, noAnswer: "run deadline" }]);
	assert.notEqual(code, 0);
	assert.match(out, /run deadline/);
});

test("a child between two tries is waited for", async () => {
	const { out, reads } = await wait([{}]);
	assert.match(out, /Timed out/);
	assert.ok(reads > 3, `${reads} reads`);
});

test("an answer is printed", async () => {
	const { code, out } = await wait([{ stored: true, entries: [answer], next: 1 }]);
	assert.equal(code, 0, out);
	assert.match(out, /the result/);
});
