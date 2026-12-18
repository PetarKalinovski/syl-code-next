import { escape, icon } from "../prototype/icons.mjs";
import { sameMedia } from "../src/media.mjs";
import { sameDestination } from "../src/remote-catalog.mjs";

const kind = (media) => media.mimeType.split("/")[0];
const label = { video: "Play video", audio: "Play audio", image: "View image" };
export const readOnlyFeedback = "This chat is read only.";

export function mediaButtons(message) {
  if (!message.media?.length) return "";
  return '<span class="media-list">' + message.media.map((media, i) => `
    <button type="button" data-media-message="${escape(message.id)}" data-media-index="${i}"
      title="${escape(media.path ?? media.name)}" aria-haspopup="dialog">
      ${icon("file", 17)}<span class="clip">${escape(media.name)}</span>
      <small>${label[kind(media)]}</small>
    </button>`).join("") + "</span>";
}

async function thumbnail(response, dimensions) {
  // The host has no thumbnail endpoint. Progressive images can paint before
  // the download finishes. Other formats get a small first decode.
  if (globalThis.ImageDecoder) {
    let decoder;
    try {
      const scale = dimensions && Math.min(1, 320 / Math.max(dimensions.width, dimensions.height));
      decoder = new ImageDecoder({
        data: response.body, type: response.headers.get("content-type"),
        ...(scale && {
          desiredWidth: Math.max(1, Math.round(dimensions.width * scale)),
          desiredHeight: Math.max(1, Math.round(dimensions.height * scale)),
        }),
      });
      const { image } = await decoder.decode({ frameIndex: 0, completeFramesOnly: false });
      return image;
    } catch {
      return null;
    } finally {
      decoder?.close();
      if (!decoder) response.body.cancel().catch(() => {});
    }
  }
  response.body.cancel().catch(() => {});
}

async function loadImage({ url, dimensions }, media, stage, signal, status) {
  const response = await fetch(url, { signal, credentials: "omit", redirect: "error", cache: "no-store" });
  if (!response.ok) throw new Error();
  const preview = thumbnail(response.clone(), dimensions);
  const download = response.blob().catch(() => null);
  let first = await preview;
  if (!first) {
    const blob = await download;
    signal.throwIfAborted();
    if (blob) first = await createImageBitmap(blob).catch(() => null);
  }
  if (first) {
    try {
      signal.throwIfAborted();
      const canvas = document.createElement("canvas");
      const width = first.displayWidth ?? first.width;
      const height = first.displayHeight ?? first.height;
      const scale = Math.min(1, 320 / Math.max(width, height));
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext("2d").drawImage(first, 0, 0, canvas.width, canvas.height);
      canvas.setAttribute("aria-label", "Preview of " + media.name);
      stage.replaceChildren(canvas);
      status("Loading full resolution…");
      await new Promise(requestAnimationFrame);
    } finally {
      first.close();
    }
  }
  const blob = await download;
  signal.throwIfAborted();
  if (!blob) throw new Error();
  const image = new Image();
  image.alt = media.name;
  const src = URL.createObjectURL(blob);
  image.src = src;
  signal.addEventListener("abort", () => URL.revokeObjectURL(src), { once: true });
  await image.decode();
  signal.throwIfAborted();
  stage.replaceChildren(image);
  return image;
}

const elapsed = (seconds) => Math.floor(seconds / 60) + ":" +
  String(Math.floor(seconds % 60)).padStart(2, "0");

export function mediaViewer({ api, reconnect, annotate }) {
  const dialog = document.createElement("dialog");
  dialog.className = "media-viewer";
  dialog.setAttribute("aria-labelledby", "media-name");
  dialog.innerHTML = `
    <div class="media-heading">
      <strong id="media-name" class="clip"></strong><small></small>
      <button class="square" aria-label="Close preview" autofocus>${icon("close")}</button>
    </div>
    <div class="media-stage"></div>
    <div class="media-actions"><span role="status"></span>
      <button class="retry" hidden></button>
      <span class="annotation" hidden>
        <button class="annotate" aria-haspopup="dialog">${icon("write", 16)}Annotate</button>
        <span hidden></span>
      </span>
    </div>`;
  const find = (selector) => dialog.querySelector(selector);
  const stage = find(".media-stage");
  const retry = find(".retry");
  const annotation = find(".annotation");
  const mark = find(".annotate");
  const reason = find(".annotation > span");
  let target, available, current, loading;

  function status(text, action, onClick = load) {
    find('[role="status"]').textContent = text;
    retry.hidden = !action;
    retry.textContent = action ?? "";
    retry.onclick = action ? onClick : null;
  }

  function stop() {
    if (!loading) return;
    const { controller, ref, token, element, ready } = loading;
    loading = null;
    controller.abort();
    if (element instanceof HTMLMediaElement) {
      if (ready && !element.error) {
        current.time = element.currentTime;
        current.playing = !element.paused;
      }
      element.pause();
      element.removeAttribute("src");
      element.load();
    }
    stage.replaceChildren();
    annotation.hidden = true;
    api.releaseMedia(ref, token).catch(() => {});
  }

  function close() {
    stop();
    current = null;
    dialog.close();
    dialog.remove();
  }
  find(".square").onclick = close;
  dialog.oncancel = (event) => { event.preventDefault(); close(); };
  mark.onclick = () => {
    if (!loading?.element || annotation.hidden || mark.hidden) return;
    const { element, ref } = loading;
    if (element instanceof HTMLVideoElement) element.pause();
    try {
      annotate({
        element, ref, media: current.media, messageId: current.messageId,
        origin: { machine: target.host.label, chat: current.chat?.title ?? target.reader.title },
        signal: loading.controller.signal, done: close,
      });
    } catch {
      status("Couldn’t capture this preview. Reload it and try again.", "Retry");
    }
  };

  function playback(task, url) {
    const saved = current;
    const tag = kind(saved.media);
    const player = document.createElement(tag);
    const { signal } = task.controller;
    task.element = player;
    player.controls = true;
    player.playsInline = true;
    player.crossOrigin = "anonymous";
    player.preload = "metadata";
    player.setAttribute("aria-label", saved.media.name);
    const on = (event, handler) => player.addEventListener(event, handler, { signal });
    on("loadedmetadata", () => {
      if (saved.time > 0) player.currentTime = saved.time;
      task.ready = true;
      if (saved.playing) player.play().catch((error) => {
        if (loading === task && !player.error && error.name !== "AbortError") status("Press play to continue.");
      });
    });
    on("play", () => { saved.playing = true; });
    on("playing", () => status(""));
    on("pause", () => { if (!player.error) saved.playing = false; });
    on("timeupdate", () => {
      if (task.ready && !player.error) saved.time = player.currentTime;
    });
    on("seeking", () => {
      saved.time = player.currentTime;
      annotation.hidden = true;
      status("Seeking…", "Retry");
    });
    for (const event of ["loadeddata", "seeked", "canplay"]) on(event, () => {
      if (!player.seeking && player.readyState >= 2) {
        annotation.hidden = !annotate || tag === "audio";
        status("");
      }
    });
    on("waiting", () => status("Buffering…", "Retry"));
    on("stalled", () => {
      if ((player.seeking || !player.paused) && player.readyState < 3) status("Buffering…", "Retry");
    });
    on("error", () => {
      annotation.hidden = true;
      status("Playback interrupted at " + elapsed(saved.time) + ". Check the connection or file format.", "Retry");
    });
    player.src = url;
    stage.replaceChildren(player);
  }

  function load() {
    if (!available) {
      status("Reconnecting…");
      return reconnect(target);
    }
    stop();
    if (!current.unversioned) return requestMedia();
    current.playing = false;
    const position = kind(current.media) === "image" ? "" : " Last position " + elapsed(current.time) + ".";
    status("Can’t verify this file’s version." + position, "Open current file", requestMedia);
  }

  async function requestMedia() {
    const { media, messageId, index, previewId } = current;
    const ref = Object.freeze({ ...target.ref });
    const token = crypto.randomUUID();
    const controller = new AbortController();
    const task = { ref, token, controller };
    loading = task;
    status("Loading " + kind(media) + "…");
    try {
      const reply = await api.media(ref, { messageId, index, asset: media.id ?? media.path, token, previewId });
      if (loading !== task) return;
      if (reply.invalid) {
        current.invalid = true;
        stop();
        return status(reply.error);
      }
      if (reply.error) return status(reply.error, "Retry");
      current.previewId ??= token;
      current.unversioned = Boolean(media.path && !reply.fileRevision);
      if (kind(media) !== "image") return playback(task, reply.url);
      task.element = await loadImage(reply, media, stage, controller.signal, status);
      if (loading !== task) return;
      annotation.hidden = !annotate;
      status(task.element.naturalWidth + " × " + task.element.naturalHeight);
    } catch {
      if (loading === task) status("Couldn’t load this media.", "Retry");
    }
  }

  function revoke(token) {
    if (!current?.media.path || loading?.token !== token) return;
    stop();
    current.invalid = true;
    status("Project access ended. Close this preview and open it again.");
  }

  function update(next, connected) {
    target = next;
    available = connected;
    if (!current) return;
    if (target.ref.machineId !== current.ref.machineId || target.ref.chatId !== current.ref.chatId ||
        target.ref.environmentId !== current.ref.environmentId) return close();
    current.chat = target.host.catalog?.chats.find((chat) => chat.id === current.ref.chatId);
    reason.textContent = current.chat?.closed ? "Reopen the chat to annotate." :
      current.chat?.readOnly ? readOnlyFeedback : "";
    mark.hidden = Boolean(reason.textContent);
    reason.hidden = !mark.hidden;
    if (current.media.path && current.chat?.closed) {
      current.invalid = true;
      stop();
      return status("Reopen this chat to preview project files.");
    }
    if (current.invalid) return;
    if (target.host.live && (target.host.environmentId !== current.ref.environmentId ||
        (target.reader && !target.error && !available))) {
      current.invalid = true;
      stop();
      return status("This computer or project changed. Choose the chat again.");
    }
    if (!available) {
      stop();
      const message = kind(current.media) === "image" ? "Image unavailable." :
        "Playback paused at " + elapsed(current.time) + ".";
      if (target.host.connecting || (target.host.live && !target.reader && !target.error))
        return status("Reconnecting…");
      return status(message + " Reconnect to " + target.host.label + " to continue.", "Reconnect");
    }
    const media = target.view.messages.find((m) => m.id === current.messageId)?.media?.[current.index];
    if (!sameDestination(target.reader, current.reader) ||
        !sameMedia(media, current.media)) {
      current.invalid = true;
      stop();
      return status("This chat or file changed. Close the preview and open it again.");
    }
    if (!loading) load();
  }

  function open(messageId, index) {
    const media = target.view?.messages.find((m) => m.id === messageId)?.media?.[index];
    if (!media || !target.reader) return;
    if (current) close();
    current = {
      messageId, index, media: Object.freeze({ ...media }), reader: target.reader,
      ref: { ...target.ref }, time: 0, playing: true,
    };
    find("#media-name").textContent = media.name;
    find("small").textContent = target.host.label;
    document.body.append(dialog);
    dialog.showModal();
    update(target, available);
  }

  return { open, update, revoke, remove: close };
}
