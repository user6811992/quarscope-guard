# QuarScope Guard in QuarScope Harness / QuarScope RE

QuarScope Harness and QuarScope RE load skills from `skills/<id>/SKILL.md` (project)
or the harness data `skills/` directory (for example
`~/.local/share/quarscope-harness/skills/` on Linux).

Install the canonical skill:

```bash
mkdir -p <project>/skills/quarscope-guard
cp skills/quarscope-guard/SKILL.md <project>/skills/quarscope-guard/SKILL.md
```

The skill runs the CLI via `run_command`:

```bash
quarscope-guard report --root "<data-dir>"
# if not installed on PATH:
node <path-to-quarscope-guard>/bin/quarscope-guard.mjs report --root "<data-dir>"
```

The `when:`-style triggers (`SSD`, disk wear, write amplification, disk writes,
WAL, log growth) are in the skill description/body; QuarScope's skill matcher
loads it when the user mentions those topics.

Read-only: the skill never deletes databases, sessions, credentials, or
evidence, and never kills processes the agent did not start.
