// `spawn` prints what Sova says it did otherwise than asked, and records the
// model the child really runs on. Run: node --test test/
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cli = join(import.meta.dirname, "..", "subagent.ts");

test("a child moved off a model at its limit says so", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "subagent-spawn-"));
	const note = "auto/cyber is at its usage limit. So it runs on auto/default instead.";
	const server = createServer((_, response) => response.end(JSON.stringify({ session: "01a2a1f2-d2d7-792e-86c5-c465965c454e", note })));
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.close();
		rmSync(home, { recursive: true, force: true });
	});
	const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: home, PI_SESSION_ID: "me", SOVA_URL: `http://127.0.0.1:${server.address().port}` };
	const run = async (...args) => {
		const child = spawn(process.execPath, [cli, ...args], { env, cwd: home });
		let out = "";
		child.stdout.on("data", (chunk) => (out += chunk));
		child.stderr.on("data", (chunk) => (out += chunk));
		return { code: await new Promise((resolve) => child.on("close", resolve)), out };
	};
	const { code, out } = await run("spawn", "--name", "seat", "--provider", "auto", "--model", "cyber", "--prompt", "review");
	assert.equal(code, 0, out);
	assert.ok(out.includes(note), out);
	assert.match((await run("status", "seat")).out, /auto\/default/);
});

test("a child whose name was taken stays on the model asked for", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "subagent-spawn-"));
	const note = "another session holds the name seat; it runs as seat-65c454e: address it as #s-65c454e.";
	const server = createServer((_, response) => response.end(JSON.stringify({ session: "01a2a1f2-d2d7-792e-86c5-c465965c454e", note })));
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	t.after(() => {
		server.close();
		rmSync(home, { recursive: true, force: true });
	});
	const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: home, PI_SESSION_ID: "me", SOVA_URL: `http://127.0.0.1:${server.address().port}` };
	const child = spawn(process.execPath, [cli, "spawn", "--name", "seat", "--provider", "auto", "--model", "opus", "--prompt", "review"], { env, cwd: home });
	let out = "";
	child.stdout.on("data", (chunk) => (out += chunk));
	await new Promise((resolve) => child.on("close", resolve));
	assert.match(out, /auto\/opus|address it as #s-65c454e/);
	const list = spawn(process.execPath, [cli, "status", "seat"], { env, cwd: home });
	let shown = "";
	list.stdout.on("data", (chunk) => (shown += chunk));
	await new Promise((resolve) => list.on("close", resolve));
	assert.match(shown, /auto\/opus/);
});
