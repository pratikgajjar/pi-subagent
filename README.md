# Pi Subagent

Persistent Pi subagents for independent reviews, investigations, and delegated implementation.

Each subagent is a headless Pi session that [Sova](https://github.com/pratikgajjar/sova) starts as a child of the session that asked for it: an agent in codemode (`skills/subagent`), or `subagent spawn` in a shell. Sova runs it as its messages arrive, under the session's lock, so no terminal hosts it; its Sova page shows it. A run its parent asked for (its start, or a `tell` from the parent, also one steered into a run already working) is delivered to the parent as the child's own message, and resumes the parent if it is idle. A run anything else starts (the child's own wait, a cron, Slack, GitHub, another agent) stays with the child, which `tell`s its parent only what the parent must act on; Sova says so in the child's first message.

## Requirements

- Pi
- Node.js 22.19 or newer
- Sova on the same machine (`SOVA_URL`, default `http://127.0.0.1:7717`)

## Install

Clone into Pi's global extension directory and expose the CLI on `PATH`:

```sh
git clone https://github.com/pratikgajjar/pi-subagent.git ~/.pi/agent/extensions/subagent
ln -s ../extensions/subagent/subagent.ts ~/.pi/agent/bin/subagent
```

Run `/reload` in an existing Pi session. The extension contributes its bundled skill automatically.

## Usage

```sh
subagent spawn --name review --prompt "Review the current diff independently"
subagent spawn --provider openai-codex --model gpt-6.2-sol --thinking low --prompt "Find the relevant implementation"
subagent spawn --file /tmp/spec.md --prompt "Implement this specification"
subagent spawn --tools read,grep,find,ls --prompt "Investigate the failure"
```

Spawn prints the handle, the child's `#s-` tag and its page. Manage a child by its handle:

```sh
subagent status a1b2c3
subagent rename a1b2c3 "error handling review"   # the name shown here; Sova keeps its session name
subagent wait a1b2c3                              # prints its answer once its run ends
subagent stop a1b2c3                              # stops its run and drops it from list
subagent list
```

An agent messages a child with Sova's `tell`, by the name it gave it.

`/subagent`, or Left on an empty prompt, lists the children `subagent spawn` started from this session and shows the selected one's page. The widget below the editor shows one row per child: state, time in that state, its last tool call or reply, output tokens and cost.

State comes from Sova's session lock and the child's transcript: `busy` while a pi holds the lock, `idle` once the turn has a final answer and none does, `starting` before its first run. Only the session that started a child may stop it, and a child cannot start children; Sova enforces both.

Start flags (`--tools`, `--no-extensions`, `--no-skills`, `--no-prompt-templates`, `--no-context-files`, `--thinking`) hold on every run of the child.

Children spawned before Sova ran them lived in tmux windows. Their metadata is still read: `status`, `list`, `wait` and `stop` (SIGTERM to the child's pid) work on them, and the parent still reports their finish.

## License

A fork of [badlogic/pi-subagent](https://github.com/badlogic/pi-subagent) by Mario Zechner. Pratik Gajjar's changes are MIT ([LICENSE](LICENSE)); Mario's six upstream commits carry no license, and this repo grants none for them.
