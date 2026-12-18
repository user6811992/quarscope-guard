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
