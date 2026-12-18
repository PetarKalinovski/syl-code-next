import assert from "node:assert/strict";
import test from "node:test";
import { feedbackMark, feedbackNotes } from "../desktop/feedback.mjs";

const bounds = { width: 375, height: 210 };

test("a tap with slight finger movement stays a point at the initial target", () => {
  const start = { x: 0.25, y: 0.5 };
  assert.deepEqual(feedbackMark(start, { x: 0.26, y: 0.52 }, bounds), start);
  assert.deepEqual(feedbackMark(start, start, bounds), start);
});

test("a rectangle drawn in either direction uses its top-left and bottom-right", () => {
  const expected = { x: 0, y: 0.25, right: 1, bottom: 0.75 };
  const start = { x: 1, y: 0.25 };
  const end = { x: 0, y: 0.75 };
  assert.deepEqual(feedbackMark(start, end, bounds), expected);
  assert.deepEqual(feedbackMark(end, start, bounds), expected);
});

test("feedback preserves multiline notes, numbers and locations after removing a mark", () => {
  const points = [
    { x: 0, y: 0.3333, note: "Check the first path.\nKeep the turn." },
    { x: 0.1, y: 0.2, right: 0.3, bottom: 1, note: " " },
  ];
  assert.equal(feedbackNotes(points),
    "1. Point (0%, 33.3%) — Check the first path.\nKeep the turn.\n2. Area (10%, 20%) to (30%, 100%)");
  assert.equal(feedbackNotes(points.slice(1)), "1. Area (10%, 20%) to (30%, 100%)");
});
