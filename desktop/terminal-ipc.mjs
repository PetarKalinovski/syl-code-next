import { lstat, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { openPty } from "../src/pty.mjs";

// A chat without a project opens its shell in the home folder, as a terminal app does.
async function homeGrant() {
  const path = await realpath(homedir());
  const info = await lstat(path, { bigint: true });
  return { path, device: String(info.dev), inode: String(info.ino) };
}

const dimensions = ({ cols, rows }) =>
  Number.isInteger(cols) && cols >= 2 && cols <= 1000 &&
  Number.isInteger(rows) && rows >= 1 && rows <= 500;

export function attachTerminals({ contents, trusted, ipcMain, verifyGrant }) {
  const grantOf = (project) => project.path === "~" ? homeGrant() : verifyGrant(project.root, project.path);
  const sessions = new Map();
  const dispose = () => {
    const current = [...sessions.values()];
    sessions.clear();
    for (const session of current) session.pty?.close();
  };
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) dispose();
  });
  contents.on("render-process-gone", dispose);
  contents.once("destroyed", dispose);

  async function start(request) {
    const { id, machineId, project, cols, rows } = request;
    if (machineId !== "local" || !project || !dimensions(request)) {
      return { error: "Choose a project on this computer." };
    }
    if (sessions.has(id) || [...sessions.values()].some((entry) => entry.path === project.path)) {
      return { error: "This project already has a terminal." };
    }
    if (sessions.size >= 8) return { error: "End a shell before starting another terminal." };
    const session = { path: project.path, pending: 0 };
    sessions.set(id, session);
    const active = () => sessions.get(id) === session;
    try {
      const grant = await grantOf(project);
      session.grant = grant;
      if (!active()) return { error: "Terminal closed." };
      session.pty = await openPty({
        cwd: grant.path, device: grant.device, inode: grant.inode, cols, rows,
        onData(text) {
          if (!active()) return;
          contents.send("syl:terminal-event", { id, text });
          // Bound outstanding writes even if the renderer is hidden or slow.
          if (++session.pending >= 16) session.pty?.pause();
        },
        onExit({ code, error }) {
          if (!active()) return;
          sessions.delete(id);
          contents.send("syl:terminal-event", { id, code, error, exited: true });
        },
      });
      if (!active()) {
        session.pty.close();
        return { error: "Terminal closed." };
      }
      if (session.pending >= 16) session.pty.pause();
      return {};
    } catch (error) {
      if (active()) sessions.delete(id);
      return { error: error.message || "Couldn’t start this terminal." };
    }
  }

  ipcMain.handle("syl:terminal", async (event, action, request) => {
    const id = request?.id;
    if (!trusted(event) || typeof id !== "string" || !/^[a-zA-Z0-9-]{1,64}$/.test(id)) {
      return { error: "Terminal unavailable." };
    }
    if (action === "start") return start(request);
    const session = sessions.get(id);
    if (!session?.pty) return { error: "The terminal has ended." };
    try {
      if (action === "attach") {
        const check = Symbol();
        session.checking = check;
        const grant = await grantOf(request.project);
        if (sessions.get(id) !== session || session.checking !== check) return { error: "Terminal changed." };
        if (session.grant.path !== grant.path || session.grant.inode !== grant.inode ||
            session.grant.device !== grant.device) {
          return { error: "This project changed. End the original shell before restarting." };
        }
        session.checking = null;
      } else if (action === "write" && !session.checking &&
          typeof request.text === "string" && request.text.length <= 65536) {
        await session.pty.write(request.text);
      } else if (action === "resize" && dimensions(request)) {
        await session.pty.resize(request.cols, request.rows);
      } else if (action === "read") {
        if (session.pending && --session.pending === 8) session.pty.resume();
      } else if (action === "end") {
        await session.pty.close();
      } else return { error: "Invalid terminal request." };
      return {};
    } catch (error) {
      if (action === "attach") return { error: error.message };
      return { error: "Couldn’t communicate with the shell." };
    }
  });
}
