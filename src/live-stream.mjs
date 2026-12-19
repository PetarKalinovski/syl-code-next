export const echoed = Symbol("echoed");
const lost = () => new Error("Connection lost. Reconnect to see the latest messages.");

// A protocol-2 subscription and its commands share a socket. Commands are never
// replayed on reconnect. A matching stream echo can beat a late command receipt.
export async function openStream(
  session, { signal, tag, payload, apply, publish, onClose }, Socket = WebSocket,
) {
  const url = await session.socketUrl(signal);
  session.checkAccess?.();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let socket;
    try {
      socket = new Socket(url);
    } catch {
      return reject(lost());
    }
    socket.binaryType = "arraybuffer";
    let ready = false, closed = false, nextId = 2;
    let heartbeat;
    let lastFrame = Date.now();
    const requests = new Map();
    const timeout = setTimeout(() => finish(lost()), 20000);
    const cancel = () => finish(null);
    signal.addEventListener("abort", cancel, { once: true });
    const write = (frame) => {
      session.checkAccess?.();
      socket.send(JSON.stringify(frame));
    };
    const request = (id, tag, payload) => write({ _tag: "Request", id, tag, payload, headers: [] });

    function finish(error) {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      clearInterval(heartbeat);
      signal.removeEventListener("abort", cancel);
      socket.close();
      for (const pending of requests.values()) {
        clearTimeout(pending.timer);
        pending.reject(lost());
      }
      requests.clear();
      if (!ready) reject(error ?? lost());
      else if (error) onClose(error);
    }

    function call(tag, payload, { failure, confirmed } = {}) {
      if (closed || !ready) return Promise.reject(lost());
      const id = String(nextId++);
      return new Promise((resolve, reject) => {
        requests.set(id, {
          resolve, reject, failure, confirmed,
          timer: setTimeout(() => finish(lost()), 20000),
        });
        try {
          request(id, tag, payload);
        } catch {
          finish(lost());
        }
      });
    }

    function receive(frame) {
      if (frame?._tag === "Pong") return;
      if (frame?._tag === "Defect" || frame?._tag === "ClientProtocolError") throw lost();
      const id = String(frame?.requestId);
      if (id !== "1") {
        const pending = requests.get(id);
        if (!pending) return;
        if (frame._tag !== "Exit") throw lost();
        const { exit } = frame;
        if (exit?._tag === "Success") pending.resolve(exit.value);
        else if (exit?._tag === "Failure") {
          pending.reject(pending.failure?.(exit) ?? new Error("The computer couldn’t confirm this action."));
        } else throw lost();
        clearTimeout(pending.timer);
        requests.delete(id);
        return;
      }
      if (frame._tag !== "Chunk" || !Array.isArray(frame.values)) throw lost();
      let update = false, sync = false;
      for (let index = 0; index < frame.values.length; index++) {
        const item = frame.values[index];
        if (item?.kind === "synchronized") sync = true;
        else if (apply(item, index + 1 < frame.values.length)) update = true;
      }
      write({ _tag: "Ack", requestId: "1" });
      if (sync || (ready && update)) {
        const view = publish();
        for (const [key, pending] of requests) {
          if (pending.confirmed?.(view)) {
            clearTimeout(pending.timer);
            requests.delete(key);
            pending.resolve(echoed);
          }
        }
      }
      if (!ready && sync && !closed) {
        clearTimeout(timeout);
        ready = true;
        resolve(call);
      }
    }

    socket.onopen = () => {
      if (closed) return;
      try {
        if (tag) request("1", tag, payload);
        else {
          clearTimeout(timeout);
          ready = true;
          resolve(call);
        }
        heartbeat = setInterval(() => {
          if (Date.now() - lastFrame > 50000) return finish(lost());
          try {
            write({ _tag: "Ping" });
          } catch {
            finish(lost());
          }
        }, 20000);
      } catch {
        finish(lost());
      }
    };
    socket.onclose = socket.onerror = () => finish(lost());
    socket.onmessage = ({ data }) => {
      if (closed) return;
      lastFrame = Date.now();
      try {
        session.checkAccess?.();
        const batch = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
        for (const frame of Array.isArray(batch) ? batch : [batch]) {
          if (closed) return;
          receive(frame);
        }
      } catch {
        finish(new Error("Couldn’t verify this live connection. Reconnect to try again."));
      }
    };
  });
}
