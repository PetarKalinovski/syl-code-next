import { previewFile } from "../src/change-files.mjs";
import { fileReference } from "../src/file-links.mjs";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { linkedProfile, ownerKey, profileKey } from "./agent-accounts.mjs";
import { attachReviews } from "./change-review.mjs";
import { modelSuggestions, runAgent } from "../src/agents.mjs";
import { NotInstalled, anyKey, readOwner } from "../src/agent-status.mjs";
import { localProviders, agentDefaults, chatContext, editLevels, validBrief, validOptions, validSession, validSessionId } from "../src/agent-options.mjs";

function identifyTurn(project, provider, account, options, editable) {
  const profile = profileKey(provider, options.account, account);
  if (options.profile && options.profile !== profile)
    throw new Error("The account sign-in changed. Choose an account in agent settings to start a new chat.");
  const fields = [project?.path, project?.device, project?.inode, provider, account,
    profile, options.model, options.effort, editable, options.remember, options.context ?? "recent"];
  return { profile, scope: createHash("sha256").update(JSON.stringify(fields)).digest("hex") };
}

export function sessionScope(project, provider, account, options, editable) {
  return identifyTurn(project, provider, account, options, editable).scope;
}

// Sessions saved before Auto recorded edit access as true or false. An Auto
// chat starts such a session over instead of refusing to send.
export function legacySession(project, provider, account, options, editable, session) {
  return editable === "auto" && validSession(session) &&
    [true, false].some((old) => sessionScope(project, provider, account, options, old) === session.scope);
}

const digest = (...fields) => createHash("sha256").update(JSON.stringify(fields)).digest("hex");

// Who a conversation goes to. A sign-in kept in a file is already part of the
// profile, so there is nothing to add. One in the keychain can be replaced
// without a trace, so ask the CLI. The result is empty when it can't say.
export async function signedIn(provider, account, owner = readOwner) {
  if (!linkedProfile(provider, account).confirmLogin) return;
  const who = await owner(provider, account?.path).catch((error) => {
    if (error instanceof NotInstalled) throw error;
    return "";
  });
  return who && ownerKey(provider, who);
}

// What the next message does with a saved session: `fits` continues it and
// `replaced` starts a new one. With neither it belongs to something else.
export function checkSession(session, { project, provider, account, options, editable }, who) {
  const scope = sessionScope(project, provider, account, options, editable);
  // A session holds a whole conversation, so it stays with the account it
  // began with. Without knowing that account it isn't reused.
  const bound = who === undefined ? scope : who && digest(scope, who);
  // One saved before accounts were checked could be anyone's.
  const unproven = !bound || (bound !== scope && session?.scope === scope);
  const replaced = unproven || legacySession(project, provider, account, options, editable, session);
  return { bound, replaced, fits: !replaced && validSession(session) && session.scope === bound };
}

function localChat(input) {
  return input?.machineId === "local" && typeof input.id === "string" && /^(chat|draft)-[1-9][0-9]*$/.test(input.id);
}

function fileScope({ machineId, id, provider }, grant, account, session, env) {
  const profile = linkedProfile(provider, account, env);
  const fields = [machineId, id, grant?.root, session, profile];
  return createHash("sha256").update(JSON.stringify(fields, (_, value) =>
    typeof value === "bigint" ? String(value) : value)).digest("hex");
}

export function attachAgents({
  contents, trusted, verifyGrant, ipcMain, accounts, status, approve, previous, confirmUndo, hosting, taskTools, owner = readOwner,
}) {
  const reviews = attachReviews({ ipcMain, trusted, verifyGrant, confirmUndo });
  const turns = new Map();
  // The page gets what the agent wrote until then.
  function halt(turn) {
    const target = turn.agent ?? turn.controller;
    if (turn.exited || turn.abandoned || target.signal.aborted) return false;
    target.abort();
    return true;
  }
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
    return Boolean(turn) && turn.turnId === turnId && halt(turn);
  });
  ipcMain.handle("syl:models", async (event, provider, label, profile) => {
    if (!trusted(event) || !localProviders.includes(provider) || !validOptions({ ...agentDefaults, account: label }))
      return [];
    try {
      const account = await accounts.resolve(provider, label);
      if (profileKey(provider, label, account) !== profile) return [];
      const models = await status?.models(provider, label) ?? await modelSuggestions(provider, account?.path);
      const current = await accounts.resolve(provider, label, account);
      return profileKey(provider, label, current) === profile ? models : [];
    } catch {
      return [];
    }
  });
  // Models, defaults and limits as the CLI reports them. Asking sends no message.
  ipcMain.handle("syl:status", async (event, provider, label, age) => {
    if (!status || !trusted(event) || !localProviders.includes(provider) || !validOptions({ ...agentDefaults, account: label }))
      return {};
    try {
      return await status.check(provider, label, Number.isFinite(age) ? Math.max(10_000, age) : undefined);
    } catch (error) {
      return { error: error.message };
    }
  });
  ipcMain.handle("syl:accounts", async (event, provider, label) => {
    if (!trusted(event) || !localProviders.includes(provider)) {
      return { error: "Choose a local agent." };
    }
    try {
      if (label === undefined) return { accounts: await accounts.list(provider) };
      if (!validOptions({ ...agentDefaults, account: label })) return { error: "Choose a CLI account." };
      const account = await accounts.resolve(provider, label);
      const profile = profileKey(provider, label, account);
      return { profile, report: accounts.report?.(profile) };
    } catch (error) {
      return { error: error.message };
    }
  });
  // Which account a sign-in leads to, written the way chats record theirs, so
  // the page can say whose chat it is about to quote. Where the CLI keeps its
  // sign-in in a file, or uses an API key, the profile tells accounts apart.
  // Antigravity has neither.
  ipcMain.handle("syl:owner", async (event, provider, label) => {
    if (!trusted(event) || !localProviders.includes(provider) || !validOptions({ ...agentDefaults, account: label })) return {};
    try {
      const account = await accounts.resolve(provider, label);
      const who = await signedIn(provider, account, owner);
      const profile = who === undefined || who === ownerKey(provider, anyKey) ? profileKey(provider, label, account) : undefined;
      return { ...(who !== undefined && { owner: who || undefined }), ...(profile && { profile }) };
    } catch {
      return {};
    }
  });
  ipcMain.handle("syl:project-file", async (event, project, ref) => {
    const blocked = { error: "Choose a UTF-8 file up to 256 KiB inside the current project. Links and private files are skipped." };
    if (!trusted(event) || typeof ref?.path !== "string" || !Number.isSafeInteger(ref.line)) return blocked;
    const parsed = fileReference(ref.path + ":" + ref.line, project?.path);
    if (!parsed || parsed.path !== ref.path || parsed.line !== ref.line) return blocked;
    try {
      const grant = await verifyGrant(project.root, project.path);
      return await previewFile(grant, parsed.path);
    } catch {
      return blocked;
    }
  });

  ipcMain.handle("syl:file-scope", async (event, input) => {
    if (!trusted(event) || !localChat(input)) return {};
    const { provider, options = agentDefaults, project, editable } = input;
    if (!localProviders.includes(provider) || !validOptions(options) || !editLevels.includes(editable)) return {};
    if (!project && (editable || options.remember)) return {};
    try {
      const grant = project === null ? null : await verifyGrant(project.root, project.path);
      const account = await accounts.resolve(provider, options.account);
      const current = sessionScope(grant, provider, account, options, editable);
      return { scope: fileScope(input, grant, account, current) };
    } catch {
      return {};
    }
  });
  ipcMain.handle("syl:agent", async (event, request) => {
    if (!trusted(event) || !localChat(request)) {
      return { error: "Choose a chat on this computer." };
    }
    const { id, turnId, expectedScope, expectedEffort, provider, project, history, text, files, taskKey, brief, quotes, leaveEffort, owner: expectedOwner,
      options = agentDefaults, editable = false } = request;
    if (!validSessionId(turnId)) return { error: "Start a new turn and try again." };
    if (!localProviders.includes(provider) || !validOptions(options) ||
        !editLevels.includes(editable)) return { error: "Check the agent settings." };
    if (brief !== undefined && (!editable || !validBrief(brief)))
      return { error: "A mission needs Auto or Full access and a brief up to 16 KiB." };
    if (!project && (editable || options.remember)) return { error: "Choose a project first." };
    if (options.remember && provider === "Antigravity") return { error: "Antigravity can’t keep a session." };
    if (files !== undefined && (!Array.isArray(files) || !files.length || !expectedScope || request.linkTicket !== undefined))
      return { error: "Select these files in a local chat." };
    if (turns.has(id)) return { error: "Wait for the current reply or stop it." };
    const link = request.linkTicket && hosting?.claim(request.linkTicket, id, text);
    if (request.linkTicket !== undefined && !link) return { error: "This shared request expired." };
    const turn = { turnId, controller: new AbortController() };
    const ended = new AbortController();
    // Revocation cancels a pending approval or startup. A running turn already belongs to this computer.
    const revoke = () => turn.controller.abort();
    link?.signal.addEventListener("abort", revoke, { once: true });
    const { signal } = turn.controller;
    turns.set(id, turn);
    let runSignal = signal;
    let scope;
    let fileError;
    let started = false;
    // Whether the agent has the message. Without it the message isn't part of the chat yet.
    let sent = false;
    let moved = false;
    // The session of this turn, and whether the agent got anywhere in it.
    let session, bound;
    let progressed = false;
    let capture, who, unverified;
    const tools = [];
    const onProgress = (update) => {
      if (turns.get(id) === turn && !signal.aborted && !turn.agent?.signal.aborted) {
        contents.send("syl:progress", { id, turnId, ...update });
      }
    };
    const saveable = () => validSession({ id: session, scope: bound }) ? { id: session, scope: bound } : undefined;
    try {
      const grant = project === null ? null : await verifyGrant(project.root, project.path);
      const cwd = grant?.path ?? null;
      const account = await accounts.resolve(provider, options.account);
      const { scope: current, profile } = identifyTurn(grant, provider, account, options, editable);
      hosting?.checkScope(id, current, link);
      // Syl can have corrected the effort since. Everything else must still be the same.
      const intended = expectedEffort === undefined ? current :
        sessionScope(grant, provider, account, { ...options, effort: expectedEffort }, editable);
      if (!files && expectedScope !== undefined && expectedScope !== intended) {
        throw new Error("The project, sign-in or agent settings changed. Check them before sending.");
      }
      scope = current;
      function checkFiles(env) {
        if (!files) return;
        try {
          if (expectedScope === fileScope(request, grant, account, current, env)) return;
        } catch {
          // Never pass profile paths from a failed metadata check to the renderer.
        }
        fileError = new Error("The chat, project, sign-in or agent settings changed. Select the files again.");
        throw fileError;
      }
      checkFiles();
      signal.throwIfAborted();
      // The CLI's own permission mode governs each action. Only a linked
      // request whose sign-in can't be verified needs the host's approval.
      if (link?.confirmLogin) {
        onProgress({ action: "Waiting for approval" });
        signal.throwIfAborted();
        const allowed = await Promise.race([
          once(signal, "abort"),
          approve({ provider, account: options.account, cwd, shared: true, editable, confirmLogin: true }, signal, text),
        ]);
        signal.throwIfAborted();
        if (!allowed) return { error: "Request declined.", declined: true };
      }
      if (editable) {
        await verifyGrant(project.root, cwd);
        signal.throwIfAborted();
        capture = await reviews.begin(grant, signal);
      }
      if (account && (editable || link || files)) await accounts.resolve(provider, options.account, account);
      signal.throwIfAborted();
      // Stop targets the CLI once dispatched. If it finishes first, the
      // original signal must still allow file review. Navigation cancels both.
      turn.agent = new AbortController();
      runSignal = AbortSignal.any([signal, turn.agent.signal]);
      // Tasks the agent starts belong to this chat. Tasks get no tools of their own.
      const taskAccess = editable && validSessionId(taskKey)
        ? await taskTools?.grant({ parentKey: taskKey, chat: id }, AbortSignal.any([runSignal, ended.signal])) : undefined;
      signal.throwIfAborted();
      const { answer, usage } = await runAgent({
        provider, cwd, history: chatContext(history, options.context), text, editable,
        accountHome: account?.path, files,
        onProgress(update) {
          progressed = true;
          onProgress(update);
        },
        onSession(id) { session = id; },
        onTool(result) {
          if (tools.length >= 16) tools.shift();
          tools.push(result);
        },
        signal: runSignal,
        projectGrant: grant, accountGrant: account, onFileEdit: capture?.report,
        // Someone can sign in to another account while a message is prepared, so this comes last.
        async chooseSession() {
          let saved;
          [who, saved] = await Promise.all([signedIn(provider, account, owner), options.remember ? previous(id) : undefined]);
          runSignal.throwIfAborted();
          // The conversation belongs to the account that wrote it, whatever model,
          // access or session comes next.
          if (expectedOwner !== undefined && who !== expectedOwner) {
            if (who === "") throw new Error(`Syl couldn’t check who is signed in to ${provider}, so nothing was sent. Try again.`);
            moved = true;
            throw new Error(`${provider} is signed in to another account now, so nothing was sent. Sign back in, or ` +
              (brief === undefined ? "start a new chat from agent settings." : "save the coordinator again in agent settings to go on with this account."));
          }
          const check = options.remember
            ? checkSession(saved, { project: grant, provider, account, options, editable }, who) : {};
          if (saved && !check.replaced && !check.fits)
            throw new Error("The project or sign-in changed. Start a fresh session in agent settings.");
          bound = check.bound;
          // Antigravity never says who it is. For the others this is a chat that could be anyone's.
          unverified = who === "" && provider !== "Antigravity";
          // A session nobody can be matched to is never used again, so the CLI shouldn't store it.
          return { persist: options.remember && !unverified, sessionId: check.fits ? saved.id : undefined };
        },
        // Local and queued replies also become visible to linked devices.
        beforeStart(env) {
          hosting?.checkScope(id, current, link, env);
          checkFiles(env);
          return profileKey(provider, options.account, account, env) === profile;
        },
        // Once the process exits, cleanup and file review still own the chat.
        // A late stop must not discard that result or dispatch a replacement.
        // Task access ends with the process.
        onExit() {
          turn.exited = true;
          ended.abort();
        },
        onStart() {
          link?.signal.removeEventListener("abort", revoke);
          started = true;
          link?.started();
          onProgress({ action: "Working" });
        },
        onSent() { sent = true; },
        // An effort the CLI may not have is left to its default. It still is the chat's setting and part of its scope.
        model: options.model, effort: leaveEffort ? "" : options.effort, tools: taskAccess, brief, quotes,
      });
      signal.throwIfAborted();
      accounts.recordUsage?.(profile, usage);
      status?.update(profile, usage?.limits, who);
      const review = await capture?.finish();
      signal.throwIfAborted();
      return { answer, scope, ...(who && { owner: who }), ...(unverified && { unverified }), ...(tools.length && { tools }), session: saveable(), review };
    } catch (error) {
      if (!scope) hosting?.checkScope(id, null);
      const stopped = runSignal.aborted && error === runSignal.reason;
      const message = stopped || turn.abandoned ? "Stopped." : (fileError ?? error).message;
      // The changes it made until then can be reviewed as well.
      const review = started && !signal.aborted ? await capture?.finish().catch(() => undefined) : undefined;
      return {
        error: message + (editable && sent && !error.unopened ? " Check the project for edits before retrying." : ""),
        // The next message goes on from what the agent did. A failure without any progress can come from the session itself.
        interrupted: sent, ...((stopped || progressed) && { session: saveable() }), ...(error.unopened && { unopened: true }), ...(moved && { moved }), ...(review && { review }),
        ...(started && { ...(who && { owner: who }), ...(unverified && { unverified }), ...(tools.length && { tools }) }),
        ...(turn.abandoned ? { abandoned: true } : stopped && { stopped: true, scope }),
      };
    } finally {
      ended.abort();
      link?.signal.removeEventListener("abort", revoke);
      capture?.release();
      if (turns.get(id) === turn) turns.delete(id);
    }
  });
  return { reserveProject: reviews.reserveProject, stopReplies: () => turns.forEach(halt) };
}
