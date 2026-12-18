import assert from "node:assert/strict";
import { remoteFixture } from "./remote-fixture.mjs";

export const photo = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
export const example = "## Check the parser\n\nRead **the guard** in [parse](src/parse.js#L2).\n\n" +
  "```js\nif (n < 2) return false;\n```\n\n- Keep `n` finite\n- Add a test";

export function attachmentFixture() {
  const fixture = remoteFixture();
  const { request } = fixture;
  const pending = new Map(), uploads = [];
  for (const host of [fixture.fedora, fixture.mac, fixture.pi]) {
    host.config.projectFileNoFollow = true;
    const history = host.histories.get("chat-1");
    history.messages.at(-1).text = example;
    history.turnItems = [{
      id: "command-1", threadId: "chat-1", type: "command_execution",
      input: "hidden command", outputOmitted: true, exitCode: 0,
    }];
    host.intercept = ({ tag, payload, exit }) => {
      if (tag === "attachments.createUploadUrl") {
        const attachmentId = "pending-" + crypto.randomUUID() + (payload.type === "file" ? "-txt" : "");
        const relativeUrl = "/api/attachments/upload/" + attachmentId + ".signature";
        pending.set(attachmentId, { host, relativeUrl, metadata: payload });
        exit({ attachmentId, relativeUrl: host.link ?? relativeUrl, expiresAt: Date.now() + 60000 });
      } else if (tag === "attachments.delete") {
        assert.equal(pending.get(payload.attachmentId)?.host, host);
        pending.delete(payload.attachmentId);
        exit(null);
      } else if (tag === "orchestration.getTurnItem") {
        assert.deepEqual(payload, { threadId: "chat-1", itemId: "command-1" });
        exit({ item: { ...history.turnItems[0], output: "2 tests passed\n0 failed" } });
      } else if (tag === "projects.readFileNoFollow") {
        assert.deepEqual(payload, { cwd: "/work/notes", relativePath: "src/parse.js" });
        exit({ relativePath: payload.relativePath, contents: "function parse(n) {\n  return n > 1;\n}", truncated: false });
      } else {
        for (const file of payload.attachments ?? payload.initialMessage?.attachments ?? []) {
          const slot = pending.get(file.id);
          assert.equal(slot?.host, host);
          assert.ok(slot.bytes, "file received before dispatch");
          assert.deepEqual(file, { ...slot.metadata, id: file.id });
        }
        return false;
      }
      return true;
    };
  }
  async function send(input, options) {
    const { pathname, origin } = new URL(input);
    if (pathname.startsWith("/api/attachments/upload/")) {
      const slot = [...pending.values()].find((slot) => slot.relativeUrl === pathname);
      assert.equal(slot?.host.machine.origin, origin);
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.equal(options.headers?.Authorization, undefined);
      assert.equal(options.method, "POST");
      const bytes = Buffer.from(options.body);
      assert.equal(bytes.length, slot.metadata.sizeBytes);
      uploads.push({ machine: slot.host.id, name: slot.metadata.name, bytes });
      await slot.host.hold?.();
      if (slot.host.failUpload) return new Response("private failure", { status: 403 });
      slot.bytes = bytes;
      return new Response(null, { status: 204 });
    }
    const result = await request(input, options);
    if (pathname === "/oauth/token") {
      const scope = new URLSearchParams(options.body).get("scope");
      if (scope === "orchestration:read filesystem:read")
        return Response.json({ ...await result.json(), scope });
    }
    return result;
  }
  return { ...fixture, request: send, pending, uploads };
}
