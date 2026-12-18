import { computers } from "../src/connection-options.mjs";
import { fileReference, previewUnavailable, projectText } from "../src/file-links.mjs";
import { openStream } from "../src/live-stream.mjs";
import { phonePairing } from "../src/phone-pairing.mjs";
import { replyRoute, sameDestination } from "../src/remote-catalog.mjs";

const stale = { error: "Open this chat again to preview the file." };

function current(watch, catalog) {
  const route = replyRoute(catalog, watch.route.id);
  return sameDestination(route, watch.route) && !route.closed && route.projectId !== catalog.scratchId;
}

export function remoteFiles({ origin, request, Socket, approveFile, notify }) {
  function update(watch, catalog) {
    if (watch?.files && !current(watch, catalog)) watch.files.close();
  }

  function open(host, watch, info) {
    // Leaving the chat can keep an outgoing message alive, but must cancel even a pending prompt.
    const controller = new AbortController();
    const { signal } = controller;
    function close() {
      if (watch.files === access) watch.files = null;
      controller.abort();
    }

    function revoke() {
      if (watch.files !== access) return;
      close();
      notify(host, { watchId: watch.watchId, chatId: watch.route.id, previewRevoked: true });
    }

    async function authorize() {
      host.session.checkAccess(signal);
      const allowed = await approveFile?.(info, signal);
      host.session.checkAccess(signal);
      if (!allowed) return;
      if (!await host.live.checkPreview(watch.route)) throw new Error();
      host.session.checkAccess(signal);

      // A separate read-only credential never changes the chat's permissions.
      const pairing = phonePairing(origin, request, "Syl Code Next", host.session.checkAccess,
        { filesFor: host.session.environmentId });
      const session = await pairing.connect(host.machine, signal);
      session.checkAccess(signal);
      session.revoked.addEventListener("abort", revoke, { signal, once: true });
      const call = await openStream(session, { signal, onClose: revoke }, Socket);
      return { call, check: session.checkAccess };
    }

    const access = { signal, close };
    watch.files = access;
    access.ready = authorize();
    return access;
  }

  async function read(host, ref, input) {
    const watch = host.watch;
    if (!watch?.chat || watch.watchId !== ref.watchId || watch.route.id !== ref.chatId ||
        !current(watch, host.live.catalog) || typeof input?.path !== "string" ||
        !Number.isSafeInteger(input.line)) return stale;
    const root = watch.route.worktreePath ?? watch.route.workspaceRoot;
    const parsed = fileReference(input.path + ":" + input.line, root);
    if (!parsed || parsed.path !== input.path || parsed.line !== input.line) return stale;
    if (!host.live.filePreviewMethod) return previewUnavailable;
    const label = computers.find(([id]) => id === host.machineId)[1];
    const access = watch.files ?? open(host, watch, { label, title: watch.route.title, root, path: parsed.path });
    try {
      const grant = await access.ready;
      if (!grant) {
        access.close();
        return { error: "Project preview canceled." };
      }
      grant.check(access.signal);
      if (!await host.live.checkPreview(watch.route)) {
        access.close();
        return stale;
      }
      grant.check(access.signal);
      const method = host.live.filePreviewMethod;
      if (!method || !current(watch, host.live.catalog)) return stale;
      const result = await grant.call(method, { cwd: root, relativePath: parsed.path });
      grant.check(access.signal);
      if (!current(watch, host.live.catalog)) return stale;
      return projectText(result, parsed.path, label + " · " + root);
    } catch {
      access.close();
      host.session.revoked.throwIfAborted();
      return { error: "Check the file and grant access on its original computer." };
    }
  }

  return { read, update };
}
