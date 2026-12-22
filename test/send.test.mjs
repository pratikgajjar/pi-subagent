// `send` to a Sova child reports what Sova did with the message: a 202 also
// answers one it only stored. Run: node --test test/
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cli = join(import.meta.dirname, "..", "subagent.ts");

async function send(answer) {
	const home = mkdtempSync(join(tmpdir(), "subagent-send-"));
	const server = createServer((request, response) => {
		response.writeHead(request.url === "/tell" ? 202 : 200, { "Content-Type": "application/json" });
		response.end(JSON.stringify(request.url === "/tell" ? answer : {}));
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: home, SOVA_URL: `http://127.0.0.1:${server.address().port}` };
	const runDir = join(home, "subagents", "abc123");
	mkdirSync(runDir, { recursive: true });
	writeFileSync(join(runDir, "metadata.json"), JSON.stringify({ version: 1, sessionFile: "", handle: "abc123", name: "kid", runDir, sova: true, childSessionId: "child", provider: "p", model: "m", thinking: "high", cwd: home, startedAt: 1 }));
	const child = spawn(process.execPath, [cli, "send", "abc123", "go"], { env });
	let out = "";
	child.stdout.on("data", (chunk) => (out += chunk));
	child.stderr.on("data", (chunk) => (out += chunk));
	const code = await new Promise((resolve) => child.on("close", resolve));
	server.close();
	rmSync(home, { recursive: true, force: true });
	return { code, out };
}

test("accepted: prompted", async () => {
	const { code, out } = await send({ status: "accepted" });
	assert.equal(code, 0, out);
	assert.match(out, /^(Prompted|Steered) kid/);
});

test("held: not delivered yet, no failure", async () => {
	const { code, out } = await send({ status: "held", reason: "delivers it when this run ends" });
	assert.equal(code, 0, out);
	assert.match(out, /^Not yet delivered to kid.*delivers it when this run ends/);
});

for (const status of ["kept", "dropped", "something new"]) {
	test(`${status}: fails with Sova's reason`, async () => {
		const { code, out } = await send({ status, reason: "why not" });
		assert.notEqual(code, 0, out);
		assert.match(out, /did not get it: why not/);
	});
}
