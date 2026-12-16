import test from "node:test";
import assert from "node:assert/strict";
import {existsSync, readFileSync, realpathSync} from "node:fs";
import {dirname, join, resolve} from "node:path";

test("Claude and Codex read the same project instructions and skills", () => {
  for (const [a, b] of [["CLAUDE.md", "AGENTS.md"], [".claude/skills", ".agents/skills"]]) {
    assert.equal(realpathSync(a), realpathSync(b));
  }
});

test("the skill entry points and their local references resolve", () => {
  const paths = ["AGENTS.md"];
  for (const name of ["repo-conventions", "verify"]) {
    const path = join(".agents/skills", name, "SKILL.md");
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
