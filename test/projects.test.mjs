import assert from "node:assert/strict";
import test from "node:test";
import { createSession } from "../src/session.mjs";
import { folderLabel, planProject, suggestCloneName } from "../src/projects.mjs";

const sample = {
  machines: [
    { id: "laptop", kind: "computer", online: true },
    { id: "desktop", kind: "computer", online: true },
    { id: "studio", kind: "pi", online: true },
  ],
  selection: { machineId: "laptop", source: "local" },
  parent: "/src",
  projects: [{ machineId: "laptop", name: "Notes", path: "/src/Notes" }],
  folders: [
    ...["laptop", "desktop", "studio"].map((machineId) => ({ machineId, name: "src", path: "/src" })),
    { machineId: "laptop", name: "Website", path: "/src/Website" },
  ],
};
const desktop = { machineId: "desktop", source: "user" };

function failure(input, reason) {
  const result = planProject({ ...sample, ...input });
  assert.equal(result.ok, false);
  assert.match(result.error, reason);
  assert.equal("project" in result, false);
}

test("existing whitespace folders have visible labels and keep their exact chat paths", () => {
  const session = createSession({ machines: sample.machines, chats: [], localMachineId: "laptop" });
  const { chat } = session.send({ text: "Working draft" });
  const labels = new Set();
  for (const value of [" ", "   ", "\r", "\n", "\u00a0"]) {
    const path = "/src/" + value;
    const name = folderLabel(path);
    const result = session.changeProject(chat, { machineId: "laptop", name, path });
    assert.equal(result.ok, true, "Existing whitespace folder rejected by the chat");
    assert.equal(result.chat.project, path);
    assert.ok(name.trim());
    assert.ok(!labels.has(name));
    labels.add(name);
    failure({ action: "create", name: value }, /folder name/);
  }
  assert.equal(folderLabel("/src/  Real Name  "), "  Real Name  ");
  assert.equal(folderLabel(null), null);
});

test("open uses an available folder on the selected machine and preserves its spelling", () => {
  const input = structuredClone(sample);
  assert.deepEqual(planProject({ ...input, action: "open", name: " website " }), {
    ok: true,
    project: { machineId: "laptop", name: "Website", path: "/src/Website" },
  });
  assert.deepEqual(input, sample);
  failure({ action: "open", name: "Website", selection: desktop }, /available folder/i);
  failure({ action: "open", name: "Missing" }, /available folder/i);
});

test("project and folder conflicts are case insensitive and local to one machine", () => {
  for (const action of ["open", "create", "clone"]) {
    const input = { action, repository: "team/example" };
    failure({ ...input, name: "NOTES" }, /project.*already/i);
    if (action === "open") continue;
    failure({ ...input, name: "website" }, /folder.*already/i);
    for (const name of ["Notes", "Website"]) {
      assert.deepEqual(planProject({ ...sample, ...input, name, selection: desktop }), {
        ok: true,
        project: { machineId: "desktop", name, path: "/src/" + name },
      });
    }
  }
});

test("creating or renaming a clone requires one valid folder name", () => {
  assert.deepEqual(planProject({ ...sample, action: "create", name: "  Field Notes  " }), {
    ok: true,
    project: { machineId: "laptop", name: "Field Notes", path: "/src/Field Notes" },
  });
  for (const name of [
    "",
    "  ",
    ".",
    "..",
    "a/b",
    "a\\b",
    "C:logs",
    "a\n",
    "\0",
    "No Project",
    "x".repeat(81),
  ]) {
    failure({ action: "create", name }, /folder name/i);
    failure({ action: "clone", name, repository: "team/example" }, /folder name/i);
  }
  failure({ action: "unknown", name: "Example" }, /choose/i);
});

test("clone derives a default name and returns only the project on the chosen machine", () => {
  for (const repository of [
    " team/my.app ",
    "https://example.org/team/my.app.git/",
    "git@example.org:group/team/my.app.git",
  ]) {
    assert.equal(suggestCloneName(repository), "my.app");
    for (const name of [undefined, "Custom"]) {
      assert.deepEqual(planProject({ ...sample, action: "clone", repository, name }), {
        ok: true,
        project: { machineId: "laptop", name: name ?? "my.app", path: "/src/" + (name ?? "my.app") },
      });
    }
  }
  failure({ action: "clone", repository: "team/NOTES.git" }, /project.*already/i);
});

test("editing the destination cannot bypass clone source validation", () => {
  for (const repository of [
    undefined,
    "",
    "team",
    "team/.git",
    "team/repo/extra",
    "../repo",
    "file:///tmp/repo",
    "https://user:password@example.org/team/repo",
    "https://example.org/team/repo?token=abc",
    "https://example.org/../repo",
    "git@host:/repo.git",
    "git@host:team/repo\n",
  ]) {
    assert.equal(suggestCloneName(repository), "");
    failure({ action: "clone", repository, name: "Custom" }, /repository/i);
  }
});

test("the Pi requires explicit selection and unavailable targets never fall back", () => {
  const input = { action: "create", name: "Garden" };
  const selection = { machineId: "studio", source: "user" };
  failure({ ...input, selection: { ...selection, source: "local" } }, /Pi explicitly/i);
  assert.deepEqual(planProject({ ...sample, ...input, selection }), {
    ok: true,
    project: { machineId: "studio", name: "Garden", path: "/src/Garden" },
  });
  const machines = sample.machines.map((item) => ({ ...item, online: item.id !== "studio" }));
  failure({ ...input, machines, selection }, /offline/i);
  failure({ ...input, selection: undefined }, /choose a machine/i);
});

test("paths distinguish equal folder names and must exist on the selected machine", () => {
  for (const parent of ["/src/Website", "/src/Notes", "/"]) {
    const input = { ...sample, parent, action: "create", name: "Notes" };
    const project = {
      machineId: "laptop",
      name: "Notes",
      path: parent === "/" ? "/Notes" : parent + "/Notes",
    };
    assert.deepEqual(planProject(input), { ok: true, project });
    failure({ ...input, projects: [...sample.projects, project] }, /already/);
    assert.deepEqual(planProject({ ...input, folders: [...sample.folders, project], action: "open" }), {
      ok: true,
      project,
    });
  }
  for (const action of ["create", "clone", "open"]) {
    const input = { action, name: "New", repository: "demo/New", parent: "/src/Website" };
    failure({ ...input, selection: desktop }, /parent folder/);
    failure({ ...input, parent: "/src/../etc" }, /parent folder/);
  }
});
test("a long GitHub repository name can still be cloned with a shorter folder name", () => {
  const repository = "org/" + "a".repeat(100);
  assert.equal(suggestCloneName(repository), "a".repeat(80));
  assert.equal(planProject({ ...sample, action: "clone", repository, name: "local" }).ok, true);
});
