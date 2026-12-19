import assert from "node:assert/strict";
import { deflateSync, inflateSync, constants } from "node:zlib";

const version = Buffer.from("RFB 003.008\n");
const challenge = Buffer.from(Array.from({ length: 16 }, (_, i) => i));
// noVNC 1.7's response to the fixture challenge and password "sample".
const answer = Buffer.from("f35af7d084395d2d628b50d1a94b55f7", "hex");
const init = Buffer.from([4, 0, 2, 64, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0, 0, 0, 0, 0]);

function cut(action, data = Buffer.alloc(0)) {
  const header = Buffer.alloc(12);
  header[0] = 3;
  header.writeInt32BE(-4 - data.length, 4);
  header[8] = action;
  header[11] = 1;
  return Buffer.concat([header, data]);
}

export function computerFixture() {
  const hostname = "pi.example.ts.net";
  const fixture = {
    hostname, inputs: [], holders: [], sockets: [], writes: [], reads: 0, checks: 0,
    extended: true, provided: 0, local: "Hello · Здраво", field: "",
    clipboard: {
      readText() { fixture.reads++; return fixture.local; },
      writeText(text) { fixture.writes.push(text); },
    },
    async request(url, options) {
      assert.equal(options.redirect, "error");
      if (url === "https://" + hostname + "/chat/api/status") {
        fixture.checks++;
        return Response.json({ computer: { online: true, ws_url: "wss://" + hostname + "/screen" } });
      }
      assert.equal(url, "https://" + hostname + "/chat/api/screen/control");
      assert.equal(options.method, "POST");
      assert.equal(options.headers["X-Syl-App"], "1");
      const { holder } = JSON.parse(options.body);
      fixture.holders.push(holder);
      await fixture.onHold?.(holder);
      return Response.json({ ok: !fixture.deny, holder });
    },
    Socket: class {
      readyState = 0;
      phase = 0;
      constructor(url, options) {
        assert.equal(url, "wss://" + hostname + "/screen");
        assert.equal(options.headers.Origin, "https://" + hostname);
        fixture.sockets.push(this);
        fixture.socket = this;
        setImmediate(() => {
          if (this.readyState) return;
          this.readyState = 1;
          this.onopen();
          this.incoming(version);
        });
      }

      incoming(bytes) {
        this.onmessage({ data: Uint8Array.from(bytes).buffer });
      }

      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.();
      }

      requestText() { this.incoming(cut(2)); }

      copy(text) {
        const bytes = Buffer.from(text + "\0");
        const length = Buffer.alloc(4);
        length.writeUInt32BE(bytes.length);
        this.incoming(cut(16, deflateSync(Buffer.concat([length, bytes]))));
      }

      send(bytes) {
        const data = Buffer.from(bytes);
        if (this.phase < 4) {
          switch (this.phase++) {
            case 0:
              assert.deepEqual(data, version);
              return this.incoming([2, 1, 2]); // The viewer must decline anonymous access.
            case 1:
              assert.deepEqual(data, Buffer.from([2]));
              return this.incoming(challenge);
            case 2:
              this.incoming([0, 0]);
              return this.incoming([0, data.equals(answer) ? 0 : 1]);
            case 3:
              assert.deepEqual(data, Buffer.from([1]));
              return this.incoming(init);
          }
        }
        if (data[0] === 3 && data[1] === 0) {
          if (fixture.extended) this.incoming(cut(31, Buffer.alloc(4)));
          if (fixture.frame) this.incoming(fixture.frame);
        }
        if (data[0] === 4) {
          const key = data.readUInt32BE(4);
          fixture.inputs.push([key, data[1]]);
          if (key === 0xffe3) this.ctrl = data[1];
          if (key === 0x76 && data[1] && this.ctrl) {
            if (this.offer) this.pasteRequested = true;
            else fixture.field += this.remote;
          }
        }
        if (data[0] === 5) fixture.inputs.push(["pointer", data[1], data.readUInt16BE(2), data.readUInt16BE(4)]);
        if (data[0] !== 6) return;
        if (data.readInt32BE(4) >= 0) {
          this.remote = data.subarray(8).toString("latin1");
        } else if (data[8] === 8 && data[11] === 1) {
          this.offer = true;
          if (!fixture.deferRequest) this.requestText();
        } else if (data[8] === 16) {
          fixture.provided++;
          const expanded = inflateSync(data.subarray(12), { finishFlush: constants.Z_SYNC_FLUSH });
          this.remote = expanded.subarray(4, -1).toString().replaceAll("\r\n", "\n");
          if (this.pasteRequested) fixture.field += this.remote;
          this.offer = this.pasteRequested = false;
        }
      }
    },
  };
  return fixture;
}
