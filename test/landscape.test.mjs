import assert from "node:assert/strict";
import test from "node:test";
import { periodAt } from "../prototype/landscape.mjs";

test("the view behind a new chat follows the clock", () => {
  const at = (hour, minute = 0) => periodAt(new Date(2026, 11, 22, hour, minute));
  assert.deepEqual([0, 5, 6, 12, 16, 17, 20, 21, 23].map((hour) => at(hour)),
    ["Night", "Night", "Morning", "Morning", "Morning", "Evening", "Evening", "Night", "Night"]);
  assert.equal(at(16, 59), "Morning");
  assert.equal(at(20, 59), "Evening");
});
