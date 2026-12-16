import test from "node:test";
import assert from "node:assert/strict";
import {existsSync, readFileSync, realpathSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

test("Claude and Codex read the same project instructions and skills", () => {
  for (const [a, b] of [["CLAUDE.md", "AGENTS.md"], [".claude/skills", ".agents/skills"]]) {
    assert.equal(realpathSync(join(root, a)), realpathSync(join(root, b)));
  }
});

test("the skill entry points and their local references resolve", () => {
  const paths = [join(root, "AGENTS.md")];
  for (const name of ["repo-conventions", "verify"]) {
    const path = join(root, ".agents/skills", name, "SKILL.md");
    paths.push(path);
    const text = readFileSync(path, "utf8");
    assert(text.startsWith("---\nname: " + name + "\n"));
    assert.match(text, /^description: .+$/m);
  }
  for (const path of paths) {
    const text = readFileSync(path, "utf8");
    for (const [, link] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (link.includes("://")) continue;
      const [file, anchor] = link.split("#");
      const dest = file ? resolve(dirname(path), file) : path;
      assert(existsSync(dest), link);
      if (anchor) {
        const headings = [...readFileSync(dest, "utf8").matchAll(/^#+ (.+)$/gm)];
        assert(headings.some(([, s]) => s.toLowerCase().replaceAll(" ", "-") === anchor), link);
      }
    }
  }
});

import counts from "../scripts/counts.mjs";

async function report(events) {
  const {value} = await counts(events).next();
  return JSON.parse(value);
}

const pass = {type: "test:pass", data: {name: "example", details: {type: "test"}}};
test("a skipped group counts even when its children never run", async () => {
  const result = await report([pass, {
    type: "test:pass", data: {name: "group", skip: true, details: {type: "suite"}},
  }]);
  assert.equal(result.pass, 1);
  assert.equal(result.skipped, 1);
});

test("output resembling test totals cannot hide missing tests", async () => {
  const result = await report([
    {type: "test:stdout", data: {message: "# tests 1\n# skipped 0\n"}},
    {type: "test:pass", data: {...pass.data, skip: true}},
  ]);
  assert.equal(result.pass, 0);
  assert.equal(result.skipped, 1);
});

test("a test named after its file counts while a synthetic file pass does not", async () => {
  const file = join(root, "test/example.test.mjs");
  const fileEvent = {type: "test:pass", data: {...pass.data, file, name: file}};
  const named = {type: "test:pass", data: {...fileEvent.data, entryFile: file}};
  assert.equal((await report([fileEvent])).pass, 0);
  assert.equal((await report([named])).pass, 1);
});
