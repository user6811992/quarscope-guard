import test from "node:test";
import assert from "node:assert/strict";
import { register, buildCliArgs, resolveRunner, findWastefulCommand } from "../register.js";

test("registers quarscope_guard tool, execute.before hook, and quarscope-guard skill", async () => {
  const tools = new Map();
  const skills = new Map();
  const hooks = new Map();
  const ctx = {
    tool: {
      transform: async (callback) => {
        callback({ add: (tool) => tools.set(tool.name, tool) });
      },
      hook: async (name, callback) => {
        hooks.set(name, callback);
      },
    },
    skill: {
      transform: async (callback) => {
        callback({ add: (skill) => skills.set(skill.id, skill) });
      },
    },
  };

  await register(ctx);

  assert.deepEqual([...tools.keys()], ["quarscope_guard"]);
  const tool = tools.get("quarscope_guard");
  assert.equal(tool.input.additionalProperties, false);
  assert.equal(tool.input.properties.sample_ms.default, 2000);
  assert.equal(skills.size, 1);
  assert.match(skills.get("quarscope-guard").content, /write amplification/i);
  assert.ok(hooks.has("execute.before"));
  assert.throws(
    () =>
      hooks.get("execute.before")({
        tool: "bash",
        input: { command: "while true; do date >> log.txt; done" },
      }),
    /unbounded-log-loop/,
  );
  assert.doesNotThrow(() =>
    hooks.get("execute.before")({ tool: "bash", input: { command: "git status" } }),
  );
});

test("findWastefulCommand matches unbounded disk writers only", () => {
  assert.equal(
    findWastefulCommand({ command: "while :; do echo x >> /tmp/x.log; done" }).id,
    "unbounded-log-loop",
  );
  assert.equal(findWastefulCommand({ command: "yes hello | tee /tmp/x.log" }).id, "yes-log-loop");
  assert.equal(findWastefulCommand({ command: "while true; do date; done | head -n 5" }), null);
  assert.equal(findWastefulCommand({ command: "echo hi > /dev/null" }), null);

  // Harmless device sinks: /dev/null (quoted, appended, tee) and Windows NUL.
  for (const command of [
    "while true; do echo x > /dev/null; done",
    "while true; do echo x >> /dev/null; done",
    'while true; do echo x > "/dev/null"; done',
    'while true; do echo x >> "/dev/null"; done',
    "while true; do echo x >>/dev/null; done",
    "while true; do echo x >| /dev/null; done",
    "while true; do echo x 2>&1; done",
    "while true; do echo x >&2; done",
    "while true; do echo x > NUL; done",
    'while true; do echo x >> "NUL"; done',
    "while true; do echo x | tee /dev/null; done",
    'while true; do echo x | tee "/dev/null"; done',
    'yes hello | tee "/dev/null"',
    "yes hello | head -n 5 > /dev/null",
  ]) {
    assert.equal(findWastefulCommand({ command }), null, command);
  }

  // Real disk targets stay blocked.
  for (const [command, id] of [
    ["while true; do echo x >> log.txt; done", "unbounded-log-loop"],
    ['while true; do echo x > "log.txt"; done', "unbounded-log-loop"],
    ["while true; do echo x >| log.txt; done", "unbounded-log-loop"],
    ["while true; do echo x | tee /tmp/x.log; done", "unbounded-log-loop"],
    ['while true; do echo x | tee -a "log.txt"; done', "unbounded-log-loop"],
    ["yes hello | tee /tmp/x.log", "yes-log-loop"],
    ["yes hello | tee -a log.txt", "yes-log-loop"],
    ["yes hello | head -n 5 > /tmp/out.log", "yes-log-loop"],
  ]) {
    assert.equal(findWastefulCommand({ command })?.id, id, command);
  }
});

test("buildCliArgs maps root and sample_ms", () => {
  assert.deepEqual(buildCliArgs({ root: "/tmp/data", sample_ms: 500 }), [
    "report",
    "--sample-ms",
    "500",
    "--root",
    "/tmp/data",
  ]);
  assert.deepEqual(buildCliArgs({}), ["report", "--sample-ms", "2000"]);
});

test("repo checkout resolves the CLI through the local bin", () => {
  const runner = resolveRunner();
  assert.equal(runner.command, process.env.QUARSCOPE_GUARD_NODE || "node");
  assert.ok(runner.prefix[0].endsWith("quarscope-guard.mjs"));
});
