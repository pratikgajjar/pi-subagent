---
name: subagent
description: Spawn and communicate with observable Pi subagents for second opinions, independent investigations, and delegated implementation work.
---

# Subagent

A subagent is a separate Pi session with its own context. It pays off when a piece of work is separable and big enough to repay a fresh start: an independent investigation, a second opinion, an implementation with a clear handoff. Sova runs it as a headless session under yours; its Sova page is where you watch it. Subagents cannot start subagents.

## Start, message, stop

In codemode:

```js
const s = (action, body) => tools.mcp__s__sova({ action, body });

await s("POST /mcp/sessions", { name: "review-auth", child: true, dir: "/path/to/worktree", text: "Read /path/to/brief.md and do it." });
await tools.mcp__s__tell({ to: "review-auth", text: "Also check the token refresh." });  // several at once: to: ["review-auth", "review-db"]
await s("POST /mcp/sessions/review-auth/stop");
```

The start answers with the child's `#s-` tag, its page and a `note` when Sova did something else than asked. Give each child a short name of its own; one that fits two sessions is refused, and then the tag names it. Put a long brief in a file.

A brief states the outcome and the bar, not steps: what a top expert would find here, what counts as found, and the honest exit (nothing cleared the bar, with what was checked).

A tell steers a working child and starts an idle one, with its history. Stop each child once its result is used: only the session that started it may, and its transcript stays.

## Choices

A child takes your folder, provider, model and thinking level. `args` holds pi flags, only to choose otherwise on purpose:

- `["--model", "auto/fable"]` for "a fable agent"; `auto` also has `opus` and `default`. `["--thinking", "low"]`.
- `["--tools", "read,grep,find,ls"]` is an allowlist across built-in, extension and custom tools, here enforced read-only; `bash` can modify files. Without it the child gets `read`, `bash`, `edit`, `write`.
- `--no-extensions`, `--no-skills`, `--no-prompt-templates` and `--no-context-files` isolate an independent run from inherited behaviour; skip the last for implementation, since it drops the repository's AGENTS.md.

## Results

When a child finishes work you asked for (its start, or your tell) with no wait of its own left, Sova delivers its last answer here once and resumes this session if it is idle; Sova has told the child so. A run that ends parked on the child's own wait sends nothing; the run that finishes reports. Other runs (a cron, another agent) send nothing: the child tells you only a question or a failure. A run you stopped sends nothing. So after starting children, end your turn when nothing else is left.
