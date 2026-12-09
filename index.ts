import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { openPicker, registerParent } from "./parent.ts";

const packageDir = dirname(fileURLToPath(import.meta.url));

/**
 * A parent's side of subagents: the skill, the /subagent picker and the widget. A child is a
 * Sova session (subagent spawn asks Sova), so it needs nothing from this extension: Sova runs
 * it under its session lock and delivers each run its parent asked for to the parent. Older children ran
 * in tmux with PI_SUBAGENT_RUN_DIR set; they get no skill, so they cannot spawn children.
 */
export default function subagentExtension(pi: ExtensionAPI) {
	if (process.env.PI_SUBAGENT_RUN_DIR) return;
	pi.on("resources_discover", () => ({ skillPaths: [join(packageDir, "skills")] }));
	pi.registerCommand("subagent", {
		description: "List this session's subagents and open one's page",
		handler: async (_args, ctx) => openPicker(ctx),
	});
	registerParent(pi);
}
