// `stop` also ends the run of a session this one started with `pane`, named
// by its #s- tag or its id. Run: node --test test/
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cli = join(import.meta.dirname, "..", "subagent.ts");
const session = "01a2a1f2-d2d7-792e-86c5-c465965c454e";

async function stop(ref, status = 200, text = "{}") {
	const home = mkdtempSync(join(tmpdir(), "subagent-stop-"));
	const asked = [];
	const server = createServer((request, response) => {
		if (request.url.startsWith("/agents")) {
			response.end(JSON.stringify({ agents: [], found: request.url.includes("65c454e") ? [{ session, tag: "#s-65c454e" }] : [] }));
			return;
		}
		asked.push(`${request.method} ${request.url} ${request.headers["x-pi-sessionid"]}`);
		response.writeHead(status);
		response.end(text);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: home, PI_SESSION_ID: "me", SOVA_URL: `http://127.0.0.1:${server.address().port}` };
	const child = spawn(process.execPath, [cli, "stop", ref], { env });
	let out = "";
	child.stdout.on("data", (chunk) => (out += chunk));
	child.stderr.on("data", (chunk) => (out += chunk));
	const code = await new Promise((resolve) => child.on("close", resolve));
	server.close();
	rmSync(home, { recursive: true, force: true });
	return { code, out, asked };
}

for (const ref of ["#s-65c454e", session]) {
	test(`stops ${ref}`, async () => {
		const { code, out, asked } = await stop(ref);
		assert.equal(code, 0, out);
		assert.deepEqual(asked, [`POST /mcp/sessions/${session}/stop me`]);
	});
}

test("a refusal fails with Sova's reason", async () => {
	const { code, out } = await stop(session, 403, "not yours");
	assert.notEqual(code, 0);
	assert.match(out, /not yours/);
});

test("nothing running is no failure", async () => {
	const { code, out } = await stop(session, 409, "no run");
	assert.equal(code, 0, out);
	assert.match(out, /no run/);
});

test("an unknown tag asks Sova to stop nothing", async () => {
	const { code, asked } = await stop("#s-0000000");
	assert.notEqual(code, 0);
	assert.deepEqual(asked, []);
});
