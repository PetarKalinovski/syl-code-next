import assert from "node:assert/strict";
import test from "node:test";
import { resolveChatDestination } from "../src/destination.mjs";

const machines = [
  { id: "studio", kind: "pi", online: true },
  { id: "laptop", kind: "computer", online: true },
  { id: "desktop", kind: "computer", online: true },
];

function choose(machineId, source = "user") {
  return { machineId, source };
}

function expectFailure(input, reason) {
  const result = resolveChatDestination(input);
  assert.equal(result.ok, false);
  assert.match(result.error, reason);
  assert.equal("machineId" in result, false);
}

test("a projectless chat stays on either selected computer across models and levels", () => {
  for (const machineId of ["laptop", "desktop"]) {
    const selection = choose(machineId);
    for (const options of [
      {},
      { model: "small", level: "low" },
      { model: "large", level: "high" },
    ]) {
      const result = resolveChatDestination({ machines, selection, ...options });
      assert.deepEqual(result, { ok: true, machineId });
    }
  }
});

test("a local computer default survives removing its project", () => {
  const selection = choose("desktop", "local");
  for (const project of [{ machineId: "desktop" }, null]) {
    const result = resolveChatDestination({ machines, selection, project });
    assert.deepEqual(result, { ok: true, machineId: "desktop" });
  }
});

test("only an explicit choice allows the Pi, even when the project matches it", () => {
  for (const project of [undefined, { machineId: "studio" }]) {
    const input = { machines, project, model: "small", level: "low" };
    expectFailure({ ...input, selection: choose("studio", "local") }, /select the Pi explicitly/i);
    const result = resolveChatDestination({ ...input, selection: choose("studio") });
    assert.deepEqual(result, { ok: true, machineId: "studio" });
  }
});

test("a project or stale default cannot supply a missing selection", () => {
  const stale = [undefined, choose(" "), { machineId: "studio" }, choose("studio", "saved")];
  for (const selection of stale) {
    expectFailure({ machines, selection, project: { machineId: "studio" } }, /choose a machine/i);
  }
  expectFailure({ machines }, /choose a machine/i);
});

test("losing the selected computer or Pi never redirects to an online machine", () => {
  for (const machineId of ["laptop", "studio"]) {
    const selection = choose(machineId);
    const others = machines.filter((machine) => machine.id !== machineId);
    expectFailure({ machines: others, selection }, /refresh.*choose again/i);
    const offline = machines.map((machine) =>
      machine.id === machineId ? { ...machine, online: false } : machine,
    );
    expectFailure({ machines: offline, selection }, /offline.*reconnect/i);
  }
});

test("incomplete machine data cannot supply a destination", () => {
  const selection = choose("studio", "local");
  for (const machines of [undefined, null, [{ id: "studio", online: true }]]) {
    expectFailure({ machines, selection }, /refresh.*choose again/i);
  }
  expectFailure({ machines: [{ id: "studio", kind: "pi" }], selection: choose("studio") }, /reconnect/i);
});

test("an ambiguous id cannot authorize a Pi as a local computer", () => {
  const duplicate = { id: "studio", kind: "computer", online: true };
  const selection = choose("studio", "local");
  expectFailure({ machines: [duplicate, ...machines], selection }, /refresh.*choose again/i);
});

test("invalid and conflicting projects never override a selection", () => {
  const selection = choose("laptop");
  for (const machineId of [undefined, "", " ", 42]) {
    expectFailure({ machines, selection, project: { machineId } }, /choose another project/i);
  }
  for (const machineId of ["desktop", "studio", "removed"]) {
    expectFailure({ machines, selection, project: { machineId } }, /change projects/i);
  }
});
