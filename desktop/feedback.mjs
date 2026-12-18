import { escape, icon } from "../prototype/icons.mjs";
import { fileSize } from "../prototype/attachments.mjs";
import { frameTime } from "../src/attachments.mjs";

const clamp = (n, low, high) => Math.max(low, Math.min(high, n));

// Keep marks in image coordinates so resizing the window never moves them.
export function feedbackMark(start, end, bounds) {
  const { width, height } = bounds;
  if (Math.abs(start.x - end.x) * width < 5 || Math.abs(start.y - end.y) * height < 5)
    return { x: start.x, y: start.y };
  return {
    x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y),
  };
}

export function feedbackNotes(marks) {
  const percent = (n) => Math.round(n * 1000) / 10 + "%";
  const position = (x, y) => "(" + percent(x) + ", " + percent(y) + ")";
  return marks.map(({ x, y, right, bottom, note }, i) => {
    const label = right ? "Area " + position(x, y) + " to " + position(right, bottom) : "Point " + position(x, y);
    return (i + 1) + ". " + label + (note.trim() ? " — " + note.trim() : "");
  }).join("\n");
}

function snapshot(element) {
  const video = element instanceof HTMLVideoElement;
  const seconds = video ? element.currentTime : null;
  const w = video ? element.videoWidth : element.naturalWidth;
  const h = video ? element.videoHeight : element.naturalHeight;
  if (!w || !h || (video && (!element.paused || element.seeking || element.readyState < 2 ||
      !Number.isFinite(seconds) || seconds < 0))) throw new Error("No readable frame.");
  // Leave headroom for a 10 MiB PNG even with incompressible RGBA pixels.
  const side = Math.max(w, h);
  const scale = Math.min(Math.max(1, 640 / side), 2400 / side, Math.sqrt(2400000 / (w * h)));
  const frame = document.createElement("canvas");
  frame.width = Math.max(1, Math.round(w * scale));
  frame.height = Math.max(1, Math.round(h * scale));
  const ctx = frame.getContext("2d");
  ctx.drawImage(element, 0, 0, frame.width, frame.height);
  ctx.getImageData(0, 0, 1, 1);
  return { frame, seconds };
}

function drawMark(ctx, mark, number, width, height) {
  const x = mark.x * width, y = mark.y * height;
  const cx = clamp(x + (x < width - 40 ? 20 : -20), 14, width - 14);
  const cy = clamp(y + (y > 40 ? -20 : 20), 14, height - 14);
  const gold = "#ffcf72", ink = "#29211b";
  ctx.beginPath();
  if (mark.right) ctx.rect(x, y, mark.right * width - x, mark.bottom * height - y);
  ctx.moveTo(cx, cy);
  ctx.lineTo(x, y);
  ctx.lineJoin = ctx.lineCap = "round";
  for (const [color, size] of [[ink, 5], [gold, 2.5]]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = size;
    ctx.stroke();
  }
  for (const [a, b, radius] of [[x, y, 4], [cx, cy, 12]]) {
    ctx.beginPath();
    ctx.arc(a, b, radius, 0, 2 * Math.PI);
    ctx.fillStyle = gold;
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.fillStyle = ink;
  ctx.font = "bold 14px system-ui";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(number, cx, cy, 20);
  return { x: cx / width, y: cy / height, rx: 12 / width, ry: 12 / height };
}

export function annotate({ element, media, origin, signal, attach, done }) {
  if (signal.aborted) return;
  const { frame, seconds } = snapshot(element);
  const dialog = document.createElement("dialog");
  dialog.className = "feedback";
  dialog.setAttribute("aria-labelledby", "feedback-title");
  dialog.innerHTML = `
    <div class="feedback-title">
      <strong id="feedback-title">Visual feedback</strong>
      <span class="clip" title="${escape(media.name)}">${escape(media.name)}</span>
      ${seconds == null ? "" : "<time>" + frameTime(seconds) + "</time>"}
    </div>
    <div class="feedback-stage">
      <canvas tabindex="0" aria-label="Mark ${escape(media.name)}" aria-describedby="feedback-tip feedback-keys"></canvas>
    </div>
    <div class="feedback-edit">
      <span id="feedback-keys">Move with arrows. Hold Shift to draw a box. Press Enter to mark.</span>
      <div class="feedback-tools">
        <span id="feedback-tip">${matchMedia("(pointer: coarse)").matches ? "Tap" : "Click"} for a point or drag to outline an area.</span>
        <div class="feedback-marks"></div>
        <button class="undo" title="Undo last mark">${icon("reopen", 16)}Undo</button>
        <button class="remove">Remove</button>
      </div>
      <textarea rows="2" maxlength="10000"></textarea>
    </div>
    <div role="alert"></div>
    <fieldset hidden>
      <legend>Choose files to remove when you add this image</legend>
      <div class="feedback-files"></div>
    </fieldset>
    <footer>
      <span class="feedback-origin">${icon("chat", 16)}${escape(origin.machine)}
        <span class="clip" title="${escape(origin.chat)}">${escape(origin.chat)}</span>
      </span>
      <button class="cancel">Cancel</button>
      <button class="add">${icon("plus", 16)}Add to draft</button>
    </footer>`;
  const find = (selector) => dialog.querySelector(selector);
  const canvas = find("canvas");
  const ctx = canvas.getContext("2d");
  const tools = find(".feedback-edit");
  const input = find("textarea");
  const chips = find(".feedback-marks");
  const add = find(".add");
  const undo = find(".undo");
  const remove = find(".remove");
  const error = find("[role=alert]");
  const options = find("fieldset");
  const list = find(".feedback-files");
  let files = [];
  function offerRemoval(existing) {
    if (files.length === existing.length && files.every((file, i) => file === existing[i])) return;
    files = existing;
    options.hidden = !files.length;
    list.innerHTML = files.map((file) => `
      <label><input type="checkbox">
        <bdi class="clip" title="${escape(file.name)}">${escape(file.name)}</bdi>
        <span>${fileSize(file.size)}</span>
      </label>`).join("");
  }
  const marks = [];
  let active = -1, drag, badges, busy = false;
  const { width, height } = frame;
  canvas.width = width;
  canvas.height = height;
  canvas.style.setProperty("--ratio", width / height);
  document.body.append(dialog);
  dialog.showModal();
  const size = Math.max(canvas.clientWidth, canvas.clientHeight);
  const scale = Math.max(width, height) / clamp(size, 320, 760);

  function draw(preview) {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(frame, 0, 0);
    ctx.save();
    ctx.scale(scale, scale);
    const paint = (m, i) => drawMark(ctx, m, i + 1, width / scale, height / scale);
    badges = marks.map(paint);
    if (preview) paint(preview, marks.length);
    ctx.restore();
  }

  function select(index) {
    active = index;
    const mark = marks[index];
    chips.innerHTML = marks.map((m, i) => `
      <button data-mark="${i}" aria-pressed="${i === index}"
        aria-label="${m.right ? "Area" : "Point"} ${i + 1}">${i + 1}</button>`).join("");
    find("#feedback-tip").hidden = Boolean(mark);
    undo.hidden = remove.hidden = !mark;
    input.disabled = add.disabled = !mark;
    input.value = mark?.note ?? "";
    input.placeholder = mark ? "Add a note for mark " + (index + 1) + "…" : "Mark the image to add a note…";
    input.setAttribute("aria-label", mark ? "Note for mark " + (index + 1) : "Note");
    error.textContent = "";
    draw();
    chips.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function place(mark, focus = true) {
    marks.push({ ...mark, note: "" });
    select(marks.length - 1);
    if (focus) input.focus({ preventScroll: true });
  }

  function position(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
    };
  }
  let cursor, anchor;
  const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const keyboardMark = () => feedbackMark(anchor ?? cursor, cursor, canvas.getBoundingClientRect());
  canvas.onkeydown = (event) => {
    if (busy || drag) return;
    if (event.key === "Enter" && !event.repeat) {
      event.preventDefault();
      cursor ??= { x: 0.5, y: 0.5 };
      place(keyboardMark());
      return;
    }
    if (!Object.hasOwn(directions, event.key)) return;
    event.preventDefault();
    const [dx, dy] = directions[event.key];
    cursor ??= { x: 0.5, y: 0.5 };
    anchor = event.shiftKey ? (anchor ?? cursor) : null;
    cursor = { x: clamp(cursor.x + dx / 50, 0, 1), y: clamp(cursor.y + dy / 50, 0, 1) };
    draw(keyboardMark());
  };
  canvas.onblur = () => {
    if (cursor) { cursor = anchor = null; draw(); }
  };
  canvas.onpointerdown = (event) => {
    if (busy || drag || !event.isPrimary || event.button !== 0) return;
    cursor = anchor = null;
    canvas.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, start: position(event) };
    draw(drag.start);
  };
  const badgeAt = (point) => badges.findLastIndex(({ x, y, rx, ry }) =>
    Math.hypot((point.x - x) / rx, (point.y - y) / ry) <= 1);
  canvas.onpointermove = (event) => {
    if (drag?.id === event.pointerId)
      draw(feedbackMark(drag.start, position(event), canvas.getBoundingClientRect()));
    else if (marks.length) canvas.style.cursor = badgeAt(position(event)) >= 0 ? "pointer" : "crosshair";
  };
  canvas.onpointerup = (event) => {
    if (drag?.id !== event.pointerId) return;
    const mark = feedbackMark(drag.start, position(event), canvas.getBoundingClientRect());
    drag = null;
    const index = mark.right ? -1 : badgeAt(mark);
    if (index < 0) place(mark, event.pointerType !== "touch");
    else {
      select(index);
      input.focus();
    }
  };
  canvas.onlostpointercapture = (event) => {
    if (drag?.id === event.pointerId) { drag = null; draw(); }
  };
  input.oninput = () => { marks[active].note = input.value; };
  chips.onclick = (event) => {
    if (!event.target.dataset.mark) return;
    select(Number(event.target.dataset.mark));
    input.focus();
  };
  undo.onclick = () => { marks.pop(); select(marks.length - 1); };
  remove.onclick = () => { marks.splice(active, 1); select(Math.min(active, marks.length - 1)); };

  function close() {
    signal.removeEventListener("abort", close);
    dialog.close();
    dialog.remove();
  }
  dialog.oncancel = (event) => { event.preventDefault(); close(); };
  find(".cancel").onclick = close;
  signal.addEventListener("abort", close, { once: true });
  add.onclick = async (event) => {
    if (busy || drag || !marks.length) return;
    busy = add.disabled = tools.inert = options.inert = true;
    error.textContent = "";
    try {
      draw();
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!dialog.open || signal.aborted) return;
      if (!blob) throw new Error();
      const base = media.name.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_.-]+/gu, "-")
        .slice(0, 160).toWellFormed();
      const suffix = seconds == null ? "" : "-" + seconds.toFixed(3) + "s";
      const file = new File([blob], "notes-" + base + suffix + ".png", { type: "image/png" });
      const omit = files.map((staged, index) =>
        list.children[index].querySelector("input").checked ? staged : null);
      const pointer = event.detail ? { x: event.clientX, y: event.clientY } : null;
      const result = attach({ file, seconds, notes: feedbackNotes(marks), omit, pointer });
      if (!result.ok) {
        error.textContent = result.error;
        if (result.files) offerRemoval(result.files);
        return;
      }
      close();
      done();
    } catch {
      error.textContent = "Couldn’t attach this image. Your notes are still here. Try again.";
    } finally {
      busy = add.disabled = tools.inert = options.inert = false;
    }
  };
  select(-1);
}
