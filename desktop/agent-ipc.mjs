import { createHash } from "node:crypto";
import { once } from "node:events";
import { attachReviews } from "./change-review.mjs";
import { runAgent } from "../src/agents.mjs";
import { agentDefaults, validOptions, validSession, validSessionId } from "../src/agent-options.mjs";

export function sessionScope(project, provider, account, options, editable) {
  const fields = [project?.path, project?.device, project?.inode, provider, account, options.account,
    options.model, options.effort, editable];
  // Keep the existing hash for saved sessions while distinguishing ephemeral turns.
  if (!options.remember) fields.push(false);
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

export function attachAgents({
  contents, trusted, verifyGrant, ipcMain, accounts, approve, previous, confirmUndo, hosting, quiet,
}) {
  const reviews = attachReviews({ ipcMain, trusted, verifyGrant, confirmUndo });
  const turns = new Map();
  const stop = () => {
    // A reloaded renderer must wait for the exiting CLI to release its chat.
    for (const turn of turns.values()) {
      turn.abandoned = true;
      turn.controller.abort();
    }
    reviews.clear();
  };
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) stop();
  });
  contents.on("destroyed", stop);
  contents.on("render-process-gone", stop);
  ipcMain.handle("syl:stop", (event, id, turnId) => {
    if (!trusted(event)) return false;
    const turn = turns.get(id);
    if (!turn || turn.turnId !== turnId || turn.exited || turn.abandoned) return false;
    const target = turn.agent ?? turn.controller;
    if (target.signal.aborted) return false;
    target.abort();
    return true;
  });
  ipcMain.handle("syl:review-turn", (event, id, turnId) => {
    if (!trusted(event)) return false;
    const turn = turns.get(id);
    if (!turn?.review || turn.turnId !== turnId || turn.controller.signal.aborted) return false;
    turn.review();
    delete turn.review;
    return true;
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
    const { id, turnId, expectedScope, provider, project, history, text,
      options = agentDefaults, editable = false } = request;
    if (!validSessionId(turnId)) return { error: "Start a new turn and try again." };
    if (!["Codex", "Claude Code"].includes(provider) || !validOptions(options) ||
        typeof editable !== "boolean") return { error: "Check the agent settings." };
    if (!project && (editable || options.remember)) return { error: "Choose a project first." };
    if (turns.has(id)) return { error: "Wait for the current reply or stop it." };
    const link = request.linkTicket && hosting?.claim(request.linkTicket, id, text);
    if (request.linkTicket !== undefined && !link) return { error: "This shared request expired." };
    const turn = { turnId, controller: new AbortController() };
    // Revocation cancels a pending approval or startup. A running turn already belongs to this computer.
    const revoke = () => turn.controller.abort();
    link?.signal.addEventListener("abort", revoke, { once: true });
    const { signal } = turn.controller;
    turns.set(id, turn);
    let runSignal = signal;
    let scope;
    let started = false;
    let capture;
    const onProgress = (update) => {
      if (turns.get(id) === turn && !signal.aborted && !turn.agent?.signal.aborted) {
        contents.send("syl:progress", { id, turnId, ...update });
      }
    };
    try {
      const grant = project === null ? null : await verifyGrant(project.root, project.path);
      const cwd = grant?.path ?? null;
      const account = await accounts.resolve(provider, options.account);
      const current = sessionScope(grant, provider, account, options, editable);
      hosting?.checkScope(id, current, link);
      if (expectedScope !== undefined && expectedScope !== current) {
        throw new Error("The project, sign-in or agent settings changed. Check them before sending.");
      }
      scope = current;
      signal.throwIfAborted();
      if (editable || link?.confirmLogin) {
        // Reviewing only brings up the normal native question. The renderer
        // cannot grant file access, even when quiet mode delays the dialog.
        if (!link && quiet?.()) {
          const review = new Promise((resolve) => { turn.review = resolve; });
          onProgress({ action: "Waiting for approval", deferred: true });
          signal.throwIfAborted();
          await Promise.race([once(signal, "abort"), review]);
        } else onProgress({ action: "Waiting for approval" });
        signal.throwIfAborted();
        const allowed = await Promise.race([
          once(signal, "abort"),
          approve({
            provider, account: options.account, cwd,
            ...(link && { shared: true, editable, confirmLogin: link.confirmLogin }),
          }, signal, text),
        ]);
        signal.throwIfAborted();
        if (!allowed) return { error: editable ? "Edits declined." : "Request declined.", declined: true };
      }
      const prior = options.remember ? await previous(id) : undefined;
      signal.throwIfAborted();
      if (prior && (!validSession(prior) || prior.scope !== scope)) {
        return { error: "The project or sign-in changed. Start a fresh session in agent settings." };
      }
      if (editable) {
        await verifyGrant(project.root, cwd);
        signal.throwIfAborted();
        capture = await reviews.begin(grant, signal);
      }
      if (account && (editable || link)) await accounts.resolve(provider, options.account, account);
      signal.throwIfAborted();
      // Stop targets the CLI once dispatched. If it finishes first, the
      // original signal must still allow file review. Navigation cancels both.
      turn.agent = new AbortController();
      runSignal = AbortSignal.any([signal, turn.agent.signal]);
      const { answer, sessionId } = await runAgent({
        provider, cwd, history, text, editable, accountHome: account?.path, onProgress,
        signal: runSignal,
        projectGrant: grant, accountGrant: account, onFileEdit: capture?.report,
        // Local and queued replies also become visible to linked devices.
        beforeStart: (env) => hosting?.checkScope(id, current, link, env),
        // Once the process exits, cleanup and file review still own the chat.
        // A late stop must not discard that result or dispatch a replacement.
        onExit() { turn.exited = true; },
        onStart() {
          link?.signal.removeEventListener("abort", revoke);
          started = true;
          link?.started();
          onProgress({ action: "Working" });
        },
        model: options.model, effort: options.effort, persist: options.remember,
        sessionId: prior?.id,
      });
      signal.throwIfAborted();
      const session = { id: sessionId, scope };
      const review = await capture?.finish();
      signal.throwIfAborted();
      return { answer, scope, session: validSession(session) ? session : undefined, review };
    } catch (error) {
      if (!scope) hosting?.checkScope(id, null);
      const stopped = runSignal.aborted && error === runSignal.reason;
      const message = stopped || turn.abandoned ? "Stopped." : error.message;
      return {
        error: message + (editable && started ? " Check the project for edits before retrying." : ""),
        interrupted: started,
        ...(turn.abandoned ? { abandoned: true } : stopped && { stopped: true, scope }),
      };
    } finally {
      link?.signal.removeEventListener("abort", revoke);
      capture?.release();
      if (turns.get(id) === turn) turns.delete(id);
    }
  });
}
