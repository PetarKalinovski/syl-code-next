import assert from "node:assert/strict";
import test from "node:test";
import { describeMachines } from "../src/phone-labels.mjs";

const machine = (id, label) => ({ id, label, connected: true, chats: [] });
const labels = (machines) => describeMachines(machines).map((m) => m.label);

test("shared prefixes use the destination's name and icon without changing the catalog", () => {
  const prefix = "Petar’s computer in the studio · ";
  const machines = Object.freeze([
    Object.freeze({ ...machine("fedora-1", "  " + prefix + "A "), chats: [{ id: "1" }] }),
    Object.freeze(machine("petars-macbook-pro", prefix + "B")),
    Object.freeze({ ...machine("pi", prefix + "C"), connected: false }),
  ]);
  const described = describeMachines(machines);
  assert.notEqual(described, machines);
  assert.deepEqual(described.map(({ label, icon }) => [label, icon]), [
    ["Fedora", "desktop"],
    ["MacBook", "laptop"],
    ["Pi", "pi"],
  ]);
  described.forEach((m, index) => {
    const source = machines[index];
    assert.notEqual(m, source);
    assert.equal(m.fullLabel, source.label.trim());
    assert.equal(m.id, source.id);
    assert.equal(m.connected, source.connected);
    assert.equal(m.chats, source.chats);
  });
});

test("a supplied label cannot swap live computers or disguise a Pi", () => {
  assert.deepEqual(labels([
    machine("pi", "MacBook"),
    machine("fedora-1", "Pi"),
    machine("petars-macbook-pro", "Fedora"),
  ]), ["Pi", "Fedora", "MacBook"]);
});

test("the demo Mac stays recognizable, including the duplicate gateway name", () => {
  const [demo] = describeMachines([machine("mac", "MacBook")]);
  assert.equal(demo.label, "MacBook");
  assert.equal(demo.icon, "laptop");
  const shared = "MacBook Pro in the upstairs studio on the shared network";
  assert.deepEqual(labels([machine("mac", shared), machine("fedora-1", shared)]), [
    "mac", "fedora-1",
  ]);
  const [saved, live] = labels([machine("mac", "MacBook"), machine("petars-macbook-pro", "Home")]);
  assert.notEqual(saved.toLowerCase(), "macbook");
  assert.equal(live, "MacBook");
});

test("saved names keep short labels and cannot claim All or a live destination", () => {
  assert.deepEqual(labels([
    machine("other", "  Studio  "),
    machine("east", "Office"),
    machine("west", "office"),
    machine("box", " ALL "),
    machine("spare", "Pi"),
    machine("backup", "MacBook"),
    machine("archive", "Fedora"),
    machine("copy", "Ｐｉ"),
    machine("remote", "\u202eiP"),
  ]), ["Studio", "east", "west", "box", "spare", "backup", "archive", "copy", "remote"]);
});

test("ambiguous names and long IDs still get distinct compact labels", () => {
  const prefix = "a".repeat(199);
  const machines = [
    machine(prefix + "1", "Shared label in the upstairs studio A"),
    machine(prefix + "2", "Shared label in the upstairs studio B"),
    machine("ALL", "all"),
    machine("PI", "Pi"),
    machine("extra", "Saved 1"),
    machine("pi", "Pi"),
  ];
  const names = labels(machines);
  assert.deepEqual(labels([...machines].reverse()), [...names].reverse());
  assert.ok(names.every((name) => name.length > 0 && name.length <= 12));
  assert.equal(new Set(["all", ...names.map((name) => name.toLowerCase())]).size, names.length + 1);
  assert.equal(names[4], "Saved 1");
  assert.equal(names[5], "Pi");
});
