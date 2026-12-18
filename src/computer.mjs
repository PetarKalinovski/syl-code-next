import { gatewayOrigin } from "./fedora.mjs";

export function piScreen(hostname, request = fetch) {
  const host = new URL(gatewayOrigin(hostname)).hostname;
  const origin = "https://" + host;
  const url = "wss://" + host + "/screen";

  async function call(path, signal, options) {
    const response = await request(origin + "/chat/api/" + path, {
      cache: "no-store", redirect: "error", signal, ...options,
    });
    if (!response.ok) throw new Error();
    return response.json();
  }

  return {
    async connect(signal, Socket = WebSocket) {
      const { computer } = await call("status", signal);
      signal.throwIfAborted();
      if (computer?.online !== true || computer.ws_url !== url) throw new Error();
      // The Pi's websockify relay checks the origin of its own HTTPS site.
      return new Socket(url, { headers: { Origin: origin } });
    },
    async hold(holder) {
      const reply = await call("screen/control", AbortSignal.timeout(8000), {
        method: "POST",
        headers: { "X-Syl-App": "1", "Content-Type": "application/json" },
        body: JSON.stringify({ holder }),
      });
      if (reply?.ok !== true || reply.holder !== holder) throw new Error();
    },
  };
}

// noVNC 1.7 flushes one client message per send. Keep the native channel
// restricted to shared, password-authenticated RFB 3.8 and view-only traffic
// until the Pi confirms a takeover. noVNC performs the password exchange.
export function screenTraffic() {
  let phase = "version", resultBytes = 0;
  return {
    get ready() { return phase === "view"; },
    receive(bytes) {
      if (phase !== "result") return;
      for (const byte of bytes) {
        if (byte !== 0) throw new Error();
        if (++resultBytes === 4) {
          phase = "shared";
          break;
        }
      }
    },
    accept(bytes, controlling) {
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 10240) return false;
      const size = bytes.length;
      const type = bytes[0];
      switch (phase) {
        case "version":
          if (Buffer.from(bytes).toString("latin1") !== "RFB 003.008\n") return false;
          phase = "password";
          return true;
        case "password":
          if (size !== 1 || type !== 2) return false;
          phase = "response";
          return true;
        case "response":
          if (size !== 16) return false;
          phase = "result";
          return true;
        case "result": return false;
        case "shared":
          if (size !== 1 || type !== 1) return false;
          phase = "initializing";
          return true;
      }

      switch (type) {
        case 0: return size === 20; // Pixel format
        case 2: return size === 4 + 4 * (bytes[2] * 256 + bytes[3]); // Encodings
        case 3:
          if (size !== 10) return false;
          phase = "view";
          return true;
        case 150: return size === 10; // Continuous updates
        case 248: return size === 9 + bytes[8]; // Fence
        case 4: return controlling && size === 8;
        case 5: return controlling && size === (bytes[1] & 128 ? 7 : 6);
        case 255: return controlling && bytes[1] === 0 && size === 12;
        case 6: {
          if (size < 8) return false;
          const length = new DataView(bytes.buffer, bytes.byteOffset, size).getInt32(4);
          if (size !== 8 + Math.abs(length)) return false;
          // The extended clipboard capability reply contains no clipboard text.
          return controlling || (length === -8 && bytes[8] === 31 && bytes[11] === 1);
        }
        default: return false;
      }
    },
  };
}
