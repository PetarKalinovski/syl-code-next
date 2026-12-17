import { createHash } from "node:crypto";
import { attachReviews } from "./change-review.mjs";
import { runAgent } from "../src/agents.mjs";
import { agentDefaults, validOptions, validSession } from "../src/agent-options.mjs";

function sessionScope(project, provider, account, options, editable) {
  const fields = [project.path, project.device, project.inode, provider, account, options.account,
    options.model, options.effort, editable];
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function attachAgents({ contents, trusted, verifyGrant, ipcMain, accounts, approve, previous, confirmUndo }) {
  const reviews = attachReviews({ ipcMain, trusted, verifyGrant, confirmUndo });
  const turns = new Map();
  const stop = () => {
    for (const controller of turns.values()) controller.abort();
    turns.clear();
    reviews.clear();
  };
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) stop();
  });
  contents.on("destroyed", stop);
  contents.on("render-process-gone", stop);
  ipcMain.handle("syl:stop", (event, id) => {
    if (trusted(event)) turns.get(id)?.abort();
  });
  ipcMain.handle("syl:accounts", async (event, provider) => {
    if (!trusted(event) || !["Codex", "Claude Code"].includes(provider)) {
      return { error: "Choose a local agent." };
    }
    try {
      return { accounts: await accounts.list(provider) };
    } catch (error) {
      return { error: error.message };
    }
  });
  ipcMain.handle("syl:agent", async (event, request) => {
    if (!trusted(event) || request?.machineId !== "local" ||
        typeof request.id !== "string" || !/^(chat|draft)-[1-9][0-9]*$/.test(request.id)) {
      return { error: "Choose a chat on this computer." };
    }
    const { id, provider, project, history, text, options = agentDefaults, editable = false } = request;
    if (!["Codex", "Claude Code"].includes(provider) || !validOptions(options) ||
        typeof editable !== "boolean") return { error: "Check the agent settings." };
    if (!project && (editable || options.remember)) return { error: "Choose a project first." };
    if (turns.has(id)) return { error: "Wait for the current reply or stop it." };
    const controller = new AbortController();
    const { signal } = controller;
    turns.set(id, controller);
    let started = false;
    let capture;
    const onProgress = (update) => {
      if (turns.get(id) === controller && !signal.aborted) {
        contents.send("syl:progress", { id, ...update });
      }
    };
    try {
      const grant = project === null ? null : await verifyGrant(project.root, project.path);
      const cwd = grant?.path ?? null;
      const account = await accounts.resolve(provider, options.account);
      signal.throwIfAborted();
      if (editable) {
        onProgress({ action: "Waiting for approval" });
        const allowed = await approve({ provider, account: options.account, cwd });
        signal.throwIfAborted();
        if (!allowed) return { error: "Edits declined. Your draft is here.", declined: true };
      }
      const scope = options.remember
        ? sessionScope(grant, provider, account, options, editable) : null;
      const prior = scope && await previous(id);
      if (prior && (!validSession(prior) || prior.scope !== scope)) {
        return { error: "The project or sign-in changed. Start a fresh session in agent settings." };
      }
      if (editable) {
        await verifyGrant(project.root, cwd);
        signal.throwIfAborted();
        capture = await reviews.begin(grant, signal);
        if (account) await accounts.resolve(provider, options.account, account);
      }
      signal.throwIfAborted();
      const { answer, sessionId } = await runAgent({
        provider, cwd, history, text, signal, editable, accountHome: account?.path, onProgress,
        projectGrant: grant, accountGrant: account, onFileEdit: capture?.report,
        onStart() {
          started = true;
          onProgress({ action: "Working" });
        },
        model: options.model, effort: options.effort, persist: options.remember,
        sessionId: prior?.id,
      });
      signal.throwIfAborted();
      const session = { id: sessionId, scope };
      const review = await capture?.finish();
      signal.throwIfAborted();
      return { answer, session: validSession(session) ? session : undefined, review };
    } catch (error) {
      const message = signal.aborted ? "Stopped. Your draft is here." : error.message;
      return {
        error: message + (editable && started ? " Check the project for edits before retrying." : ""),
        interrupted: started,
      };
    } finally {
      capture?.release();
      if (turns.get(id) === controller) turns.delete(id);
    }
  });
}
