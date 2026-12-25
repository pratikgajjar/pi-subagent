// `send` is gone: it sends nothing and answers with the tell to use, for a
// child by handle or name. Run: node --test test/
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cli = join(import.meta.dirname, "..", "subagent.ts");

test("send answers with the tell to use", (t) => {
	const home = mkdtempSync(join(tmpdir(), "subagent-send-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const runDir = join(home, "subagents", "abc123");
	mkdirSync(runDir, { recursive: true });
	writeFileSync(join(runDir, "metadata.json"), JSON.stringify({ version: 1, sessionFile: "", handle: "abc123", name: "kid", runDir, sova: true, childSessionId: "01a2a1f2-d2d7-792e-86c5-c465965c454e", provider: "p", model: "m", thinking: "high", cwd: home, startedAt: 1 }));
	// Nothing answers at SOVA_URL: a call to it would fail with another reason.
	const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: home, SOVA_URL: "http://127.0.0.1:1" };
	for (const [ref, to] of [["abc123", "#s-65c454e"], ["kid", "#s-65c454e"], ["other", "other"]]) {
		const { status, stderr } = spawnSync(process.execPath, [cli, "send", ref, "--follow-up", "go"], { env, encoding: "utf8" });
		assert.notEqual(status, 0);
		assert.match(stderr, /^Nothing was sent/);
		assert.ok(stderr.includes(`tools.mcp__s__tell({ to: "${to}", text: "..." })`), stderr);
	}
});
