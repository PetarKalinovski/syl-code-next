import { computers } from "../src/connection-options.mjs";
import { openStream } from "../src/live-stream.mjs";
import { mediaResource, sameMedia } from "../src/media.mjs";
import { MediaVersionChanged, rangeReader, signedMediaUrl } from "../src/media-range.mjs";
import { phonePairing } from "../src/phone-pairing.mjs";
import { sameDestination } from "../src/remote-catalog.mjs";

const stale = { error: "Open this chat again to preview its media." };
const failed = { error: "Couldn’t open this media. Check its computer and try again." };

export function remoteMedia({ protocol, origin, request, Socket, approveMedia, notify }) {
  let viewer;
  // A validator identifies a version of one resource, even across fresh signed URLs.
  let preview;

  protocol?.handle("syl-media", async (client) => {
    if (!viewer?.read || client.url !== viewer.url) return new Response(null, { status: 404 });
    try {
      return await viewer.read(client);
    } catch {
      return new Response(null, { status: 502 });
    }
  });

  function release(watch, token) {
    if (!viewer || viewer.watch !== watch || (token !== undefined && token !== viewer.token)) return;
    viewer.controller.abort();
    viewer = null;
  }

  function revokeProject(watch, revoked = false) {
    watch.mediaAccess?.controller.abort();
    watch.mediaAccess = null;
    if (!viewer?.project || viewer.watch !== watch) return;
    const { host, token, read } = viewer;
    release(watch);
    if (revoked && read)
      notify(host, { watchId: watch.watchId, chatId: watch.route.id, mediaRevoked: token });
  }

  async function projectAccess(host, watch, path, signal) {
    const { route } = watch;
    const previous = watch.mediaAccess;
    if (!previous) {
      const label = computers.find(([id]) => id === host.machineId)[1];
      const allowed = await approveMedia?.({
        label, title: route.title, root: route.worktreePath ?? route.workspaceRoot, path,
      }, signal);
      signal.throwIfAborted();
      if (!allowed) return;
    }
    if (!await host.live.checkPreview(route)) throw new Error("Project changed.");
    signal.throwIfAborted();
    if (previous) {
      previous.controller.signal.throwIfAborted();
      return previous;
    }

    // A separate read-only credential never changes the chat's permissions.
    const pairing = phonePairing(origin, request, "Syl Code Next", host.session.checkAccess,
      { filesFor: host.session.environmentId });
    const session = await pairing.connect(host.machine, signal);
    signal.throwIfAborted();
    const controller = new AbortController();
    const access = { controller, check: session.checkAccess };
    function closed() {
      if (watch.mediaAccess === access) revokeProject(watch, true);
      else controller.abort();
    }
    session.revoked.addEventListener("abort", closed, { signal: controller.signal, once: true });
    signal.addEventListener("abort", closed, { once: true });
    try {
      access.call = await openStream(session, {
        signal: controller.signal, onClose: closed,
      }, Socket);
      signal.throwIfAborted();
      controller.signal.throwIfAborted();
      watch.mediaAccess = access;
      return access;
    } catch (error) {
      closed();
      throw error;
    } finally {
      signal.removeEventListener("abort", closed);
    }
  }

  async function open(host, ref, input) {
    const watch = host.watch;
    if (!protocol || !watch?.chat || watch.watchId !== ref.watchId || watch.route.id !== ref.chatId ||
        !input || typeof input.messageId !== "string" || !Number.isSafeInteger(input.index) ||
        typeof input.token !== "string" || !/^[a-f0-9-]{36}$/.test(input.token)) return stale;
    const item = () => watch.view.messages.find((m) => m.id === input.messageId)?.media?.[input.index];
    const media = item();
    if (!media || (media.id ?? media.path) !== input.asset) return stale;
    const recovery = input.previewId !== undefined;
    if (recovery && (input.previewId !== preview?.id ||
        ref.machineId !== preview.machineId || ref.environmentId !== preview.environmentId ||
        input.messageId !== preview.messageId || input.index !== preview.index ||
        !sameDestination(watch.route, preview.route) || !sameMedia(media, preview.media))) return stale;
    if (viewer) release(viewer.watch);
    const validator = recovery ? preview : {
      id: input.token, machineId: ref.machineId, environmentId: ref.environmentId,
      messageId: input.messageId, index: input.index, route: watch.route, media,
    };
    if (recovery && media.id && !validator.etag && !validator.revision)
      return { invalid: true, error: "Can’t verify this attachment’s version. Close this preview and open it again." };
    const controller = new AbortController();
    const signal = controller.signal;
    const active = { controller, token: input.token, host, watch, project: Boolean(media.path) };
    viewer = active;
    let access;
    function check() {
      host.session.checkAccess(signal);
      access?.controller.signal.throwIfAborted();
      access?.check(signal);
      const route = host.live.route(ref.chatId);
      if (host.watch !== watch || viewer !== active || !sameMedia(item(), media) ||
          !sameDestination(route, watch.route) || (media.path && route.closed)) throw new Error("Media changed.");
    }
    try {
      check();
      const resource = mediaResource(media, watch.route.worktreePath ?? watch.route.workspaceRoot);
      if (media.path) {
        access = await projectAccess(host, watch, media.path, signal);
        if (!access) return { error: "Project preview canceled." };
        check();
      }
      const asset = await (access ? access.call("assets.createUrl", { resource }) :
        watch.chat.createAsset(resource));
      check();
      const url = signedMediaUrl(host.machine.origin ?? origin, asset);
      const { imageDimensions, fileRevision } = asset;
      if (imageDimensions && (!Number.isSafeInteger(imageDimensions.width) || imageDimensions.width < 1 ||
          !Number.isSafeInteger(imageDimensions.height) || imageDimensions.height < 1 ||
          imageDimensions.width * imageDimensions.height > 64_000_000))
        return { error: "This image is too large to preview." };
      if (fileRevision !== undefined && (typeof fileRevision !== "string" || !fileRevision.length || fileRevision.length > 256))
        return failed;
      if (validator.revision && validator.revision !== fileRevision)
        return { invalid: true, error: "The file changed. Close this preview and open it again." };
      const read = rangeReader({
        request, url, media, validator,
        signal: access ? AbortSignal.any([signal, access.controller.signal]) : signal,
        checkAccess() {
          check();
          if (asset.expiresAt <= Date.now()) throw new Error("Preview expired.");
        },
      });
      if (validator.etag) {
        await read(new Request(url), { verify: true });
        check();
      }
      validator.revision = fileRevision;
      preview = validator;
      active.read = read;
      active.url = "syl-media://preview/" + crypto.randomUUID();
      const dimensions = imageDimensions && { width: imageDimensions.width, height: imageDimensions.height };
      return { url: active.url, fileRevision, dimensions };
    } catch (error) {
      host.session.revoked.throwIfAborted();
      if (error instanceof MediaVersionChanged)
        return { invalid: true, error: "Can’t verify this file’s version. Close this preview and open it again." };
      return media.path ? { error: "Check the project and its file read permission, then try again." } : failed;
    } finally {
      if (!active.read && viewer === active) release(watch);
    }
  }

  return { open, revokeProject, release };
}
