import test from "node:test";
import assert from "node:assert/strict";
import { restrictFedora } from "../desktop/fedora-network.mjs";

test("bound script downloads over Syl Connect without blocking sockets or allowing other hosts", () => {
  const origin = "https://gateway.test-tail.ts.net:8897";
  let before, done, failed;
  restrictFedora(
    {
      onBeforeRequest(handler) {
        before = handler;
      },
      onCompleted(handler) {
        done = handler;
      },
      onErrorOccurred(handler) {
        failed = handler;
      },
    },
    origin,
  );
  const passed = [],
    blocked = [];
  function request(id, resourceType = "script", url = origin + "/bundle.js") {
    before({ id, resourceType, url }, ({ cancel }) => (cancel ? blocked : passed).push(id));
  }
  for (let id = 1; id <= 7; id++) request(id);
  assert.deepEqual(passed, [1, 2, 3, 4]);
  request(8, "webSocket", "wss://gateway.test-tail.ts.net:8897/ws");
  request(9, "xhr", origin + "/api/auth/session");
  request(10, "script", "https://gateway.test-tail.ts.net:8894/chat");
  request(11, "mainFrame", "https://wrong.test-tail.ts.net:8897");
  assert.deepEqual(passed, [1, 2, 3, 4, 8, 9]);
  assert.deepEqual(blocked, [10, 11]);
  failed({ id: 6 });
  done({ id: 3 });
  done({ id: 3 });
  assert.deepEqual(passed, [1, 2, 3, 4, 8, 9, 5]);
  failed({ id: 1 });
  assert.deepEqual(passed, [1, 2, 3, 4, 8, 9, 5, 7]);
});
