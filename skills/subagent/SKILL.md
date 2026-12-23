---
name: subagent
description: Spawn and communicate with observable Pi subagents for second opinions, independent investigations, and delegated implementation work.
---

# Subagent

`subagent` starts a separate Pi session with its own context. It pays off when a piece of work is separable and big enough to repay a fresh start: an independent investigation, a second opinion, an implementation with a clear handoff. Sova runs the child as a headless session under yours; its Sova page is where you watch it. Subagents cannot spawn subagents.

## Spawn

```sh
subagent spawn --name implementation --prompt "Complete task"
```

Give each child a short, descriptive name (1–64 characters). Spawn prints a handle (keep it), the child's `#s-` tag and its page. Run it directly, without piping or redirecting its output. Repeat `--prompt` and `--file` as needed; Pi gets all of them in the first turn. `--cwd` defaults to the current directory.

A brief states the outcome and the bar, not steps: what a top expert would find here, what counts as found, and the honest exit (nothing cleared the bar, with what was checked).

The child inherits your provider, model and reasoning level. Pass `--provider`, `--model` or `--thinking` only to choose a different one on purpose; never pass `$PI_PROVIDER`, `$PI_MODEL` or `$PI_REASONING_LEVEL` back explicitly. "auto/fable" or "a fable agent" means `--provider auto --model fable`; the `auto` provider also has `opus` and `default`.

`--tools` is an allowlist across built-in, extension and custom tools; without it the child gets `read`, `bash`, `edit`, `write`. `--tools read,grep,find,ls` is enforced read-only; `bash` can modify files. `--no-extensions`, `--no-skills`, `--no-prompt-templates` and `--no-context-files` isolate an independent run from inherited behaviour; skip `--no-context-files` for implementation, since it drops the repository's AGENTS.md.

## Results

A child is a session of its own: it outlives its turn, your `/reload` and your quitting, and a new message resumes it with its history. When a child finishes work you asked for (its spawn, or your `send` or `tell`) with no wait of its own left, Sova delivers its last answer here once, as a message from `subagent <name>`, and resumes this session if it is idle. A run that ends parked on the child's own wait sends nothing; the run that finishes reports. Other runs (a cron, another agent) send nothing: the child tells you only a question or a failure. A run you stopped sends nothing. So after spawning, end your turn when nothing else is left.

`subagent wait <handle>` is only for an answer you need within this turn: run it directly, with a bash timeout above its 1800-second deadline. `subagent status <handle>` and `subagent list` show state and handles.

## Communicate and stop

```sh
subagent send <handle> "message"                # idle: a new prompt; busy: steers
subagent send <handle> --follow-up "message"    # busy: runs after the current work
subagent rename <handle> "new name"
subagent stop <handle>                          # or the #s- tag of a session you started with pane
```

`send` is a `tell` to the child; `tell` with its `#s-` tag works the same. Stop each child once its result is used: this stops its run (only the session that started it may) and drops it from `list`; its transcript stays in Pi's session store. `/subagent`, or Left on an empty prompt, lists this session's children.
