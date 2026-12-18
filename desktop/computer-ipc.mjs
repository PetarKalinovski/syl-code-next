import { piScreen, screenTraffic } from "../src/computer.mjs";

const closed = { error: "The Pi screen is closed. Reconnect to view it." };
const inactive = { error: "Take over the Pi screen first." };
const valid = (id) => typeof id === "string" && /^[a-z0-9-]{1,64}$/i.test(id);
const lost = "Lost the Pi screen connection. Reconnect to view it again.";

export function attachComputer({ contents, trusted, ipcMain, hostname, clipboard, request, Socket }) {
  let current;
  // Releasing control can retire the IPC request, but a native write can still finish.
  let writing = false;
  async function writeClipboard(text) {
    writing = true;
    try { await clipboard.writeText(text); }
    finally { writing = false; }
  }

  // The Pi has one pause flag. A late response or release from an earlier
  // takeover must never race the next one, even across a reconnect.
  let sequence = Promise.resolve();
  function setHolder(session, holder, control) {
    const operation = sequence.then(async () => {
      if (control && session.control !== control) return;
      if (control) control.requested = true;
      await session.pi.hold(holder);
    });
    sequence = operation.catch(() => {});
    return operation;
  }

  function send(session, update) {
    if (current === session && !contents.isDestroyed())
      contents.send("syl:computer-event", { id: session.id, ...update });
  }

  function release(session) {
    const control = session.control;
    if (!control) return;
    session.control = null;
    control.cancel?.();
    clearTimeout(control.timer);
    try {
      const releases = session.traffic.release();
      if (session.socket.readyState === 1) {
        for (const frame of releases) session.socket.send(frame);
      }
    } catch {
      close(session, lost);
    }
    if (!control.requested) return;
    return setHolder(session, "syl").then(() => ({}), () => ({
      error: "View only. The Pi couldn’t confirm release. Syl’s pause expires in up to 150 seconds.",
    }));
  }

  function close(session, error) {
    if (!session || session !== current) return;
    if (error) send(session, { error });
    current = null;
    clearTimeout(session.timeout);
    session.stop.abort();
    release(session);
    session.socket?.close();
  }

  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame) close(current);
  });
  contents.on("render-process-gone", () => close(current));
  contents.once("destroyed", () => close(current));

  async function open(id) {
    let pi;
    try { pi = piScreen(hostname, request); }
    catch { return { error: "Configure the Syl Connect gateway for this profile first." }; }
    close(current);
    const session = current = { id, pi, stop: new AbortController(), traffic: screenTraffic() };
    const unavailable = "Couldn’t verify the Pi screen. Check Tailscale and the screen service, then reconnect.";
    try {
      const socket = await pi.connect(AbortSignal.any([session.stop.signal, AbortSignal.timeout(12000)]), Socket);
      if (session !== current) { socket.close(); return closed; }
      session.socket = socket;
      socket.binaryType = "arraybuffer";
      session.timeout = setTimeout(() => close(session, "Screen sign-in timed out. Reconnect to try again."), 90000);
      socket.onopen = () => send(session, { open: true });
      socket.onerror = socket.onclose = () => close(session, lost);
      socket.onmessage = ({ data }) => {
        if (session !== current) return;
        try {
          if (!(data instanceof ArrayBuffer) || data.byteLength > 40 * 1024 * 1024) throw new Error();
          const bytes = new Uint8Array(data);
          session.traffic.receive(bytes);
          send(session, { bytes });
        } catch {
          close(session, "Couldn’t sign in to the Pi screen. Check the screen password and reconnect.");
        }
      };
      return {};
    } catch {
      close(session);
      return { error: unavailable };
    }
  }

  function loseControl(session, control) {
    if (session.control !== control) return;
    release(session);
    send(session, { released: control.id, message: "Control ended. Take over again to send input." });
  }

  function active(session, control) {
    if (!control || session !== current || control !== session.control || !control.until) return false;
    if (Date.now() >= control.until || session.socket.readyState !== 1) {
      loseControl(session, control);
      return false;
    }
    return true;
  }

  async function renew(session, control) {
    const start = Date.now();
    try {
      await setHolder(session, "petar", control);
      if (current !== session || session.control !== control) return inactive;
      // The Pi's pause expires after 150s. Recheck the clock on every
      // action too, since a sleeping computer can miss its renewal.
      control.until = start + 120000;
      if (!active(session, control)) return inactive;
      control.timer = setTimeout(() => {
        if (active(session, control)) void renew(session, control);
      }, 60000);
      return {};
    } catch {
      if (control.until) loseControl(session, control);
      else if (session.control === control) release(session);
      return { error: "The Pi couldn’t confirm control. You’re still viewing only." };
    }
  }

  ipcMain.handle("syl:computer", async (event, action, id, key, data) => {
    if (!trusted(event) || !valid(id)) return closed;
    if (action === "open") return open(id);
    const session = current;
    if (!session || session.id !== id) return closed;
    if (action === "close") { close(session); return {}; }
    const { socket, traffic, control } = session;
    if (action === "release" && control?.id === key) return release(session);
    if (socket?.readyState !== 1) return closed;
    if (action === "send") {
      const allowed = control?.id === key && active(session, control);
      if (!traffic.accept(data, allowed)) {
        if (!allowed && traffic.ready && [4, 5, 6, 255].includes(data?.[0])) return inactive;
        close(session, "This Pi screen needs a compatible VNC password connection.");
        return closed;
      }
      if (traffic.ready) clearTimeout(session.timeout);
      try { socket.send(data); return {}; }
      catch { close(session, lost); return closed; }
    }
    if (!traffic.ready || !valid(key)) return inactive;
    if (action === "take" && !control) {
      session.control = { id: key };
      return renew(session, session.control);
    }
    if (control?.id !== key || !active(session, control)) return inactive;
    if (writing) return { error: "The previous copy is still finishing. Try again in a moment." };
    if (control.busy) return inactive;

    control.busy = true;
    const cancelled = Promise.withResolvers();
    control.cancel = cancelled.resolve;
    try {
      if (action === "paste") {
        const text = await Promise.race([clipboard.readText(), cancelled.promise]);
        if (!active(session, control)) return inactive;
        if (!text) return { error: "Copy text on this computer first." };
        // Keep even CRLF-expanded UTF-8 in one noVNC send buffer.
        if (typeof text !== "string" || !text.isWellFormed() || text.includes("\0") || Buffer.byteLength(text) > 4096)
          return { error: "Copy plain text up to 4 KiB at a time. Nothing was sent." };
        return { text };
      }
      if (action === "copy" && typeof data === "string" && data && data.isWellFormed() && !data.includes("\0")
          && Buffer.byteLength(data) <= 65536) {
        await Promise.race([writeClipboard(data), cancelled.promise]);
        return active(session, control) ? {} : inactive;
      }
      return { error: "Copy up to 64 KiB of plain text on Pi first." };
    } catch {
      if (!active(session, control)) return inactive;
      return { error: "Couldn’t access this computer’s clipboard. Check clipboard permissions." };
    } finally {
      control.cancel = null;
      control.busy = false;
    }
  });
}
