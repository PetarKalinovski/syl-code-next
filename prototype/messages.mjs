import { escape, icon } from "./icons.mjs";
import { fileReference } from "../src/file-links.mjs";

function fileButton(raw, root) {
  const ref = fileReference(raw, root);
  if (!ref) return;
  const label = escape(ref.path + ":" + ref.line);
  return `<button type="button" class="file-link" data-file="${escape(ref.path)}" data-line="${ref.line}"
    aria-label="Open ${label}" aria-haspopup="dialog">${label}</button>`;
}

// A bounded Markdown subset with fixed tags. User input never supplies HTML,
// attribute names, URLs, image loads or app actions.
const token = /!?(?:\[([^\]\n]{0,512})\]\((?:<([^<>\n]{1,3072})>|([^()\n]{1,3072}))\))|`([^`\n]{1,2048})`|\*\*([^*\n]{1,2048})\*\*|__([^_\n]{1,2048})__|~~([^~\n]{1,2048})~~|\*([^*\n]{1,2048})\*|(?<!\w)_([^_\n]{1,2048})_(?!\w)|(?<![\w./:@-])((?:\.?\/?[\w@+-])[\w./@+-]{0,511}?(?::[1-9]\d{0,7}(?::[1-9]\d{0,7})?|#L[1-9]\d{0,7}))(?![\w/:-])/g;

function inline(text, root) {
  let result = "", start = 0;
  for (const match of text.matchAll(token)) {
    const [raw, label, angled, url, code, bold, strong, strike, italic, emphasis, path] = match;
    result += escape(text.slice(start, match.index));
    start = match.index + raw.length;
    if (label !== undefined) {
      const href = angled ?? url;
      const file = !raw.startsWith("!") && fileButton(href, root);
      if (file) result += file;
      else if (/^https?:\/\//i.test(href)) result += escape(label || "Link") + " (" + escape(href) + ")";
      else result += escape(raw);
    } else if (code) {
      const file = (code.includes("/") || /(:\d+|#L\d+)/.test(code)) && fileButton(code, root);
      result += file || "<code>" + escape(code) + "</code>";
    } else if (bold || strong) result += "<strong>" + escape(bold ?? strong) + "</strong>";
    else if (strike) result += "<s>" + escape(strike) + "</s>";
    else if (italic || emphasis) result += "<em>" + escape(italic ?? emphasis) + "</em>";
    else result += fileButton(path, root) || escape(path);
  }
  return result + escape(text.slice(start));
}

export function markdown(text, root) {
  if (text.length > 256 * 1024) return '<div class="markdown"><p>' + escape(text) + '</p></div>';
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let group = "", body = [];
  function flush() {
    if (!group) return;
    const list = group === "ul" || group === "ol";
    const markup = list ? body.map((item) => "<li>" + inline(item, root) + "</li>").join("") :
      inline(body.join("\n"), root);
    blocks.push("<" + group + ">" + markup + "</" + group + ">");
    body = [];
    group = "";
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { flush(); continue; }
    const fence = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
    if (fence) {
      flush();
      const language = fence[2].trim().split(/\s+/)[0].slice(0, 32);
      const code = [];
      while (++i < lines.length) {
        const end = lines[i].trim();
        if (end.startsWith(fence[1]) && /^[~]+$|^`+$/.test(end)) break;
        code.push(lines[i]);
      }
      blocks.push(`<div class="code-block"><div><span>${escape(language || "Code")}</span>
        <button type="button" data-copy-code>${icon("copy", 14)}Copy code</button></div>
        <pre tabindex="0"><code>${escape(code.join("\n"))}</code></pre></div>`);
      continue;
    }
    const title = /^ {0,3}(#{1,6})\s+(.+)$/.exec(line);
    if (title) {
      flush();
      const tag = "h" + Math.min(title[1].length + 1, 6);
      blocks.push("<" + tag + ">" + inline(title[2], root) + "</" + tag + ">");
      continue;
    }
    if (/^ {0,3}(?:-{3,}|\*{3,})\s*$/.test(line)) { flush(); blocks.push("<hr>"); continue; }
    const lead = /^ {0,3}(>|[-+*]|\d{1,6}[.)])\s+/.exec(line);
    const kind = !lead ? "p" : lead[1] === ">" ? "blockquote" : /^\d/.test(lead[1]) ? "ol" : "ul";
    if (group !== kind) flush();
    group = kind;
    body.push(lead ? line.slice(lead[0].length) : line);
  }
  flush();
  return '<div class="markdown" dir="auto">' + blocks.join("") + '</div>';
}

export function toolDetails(tools) {
  return (tools ?? []).map(({ id, label, output }) => `
    <details class="tool-output"${output ? "" : ' data-tool="' + escape(id) + '"'}>
      <summary>${escape(label)}</summary><pre tabindex="0">${escape(output ?? "Loading output…")}</pre>
    </details>`).join("");
}

export function fileNames(files) {
  if (!files?.length) return "";
  return '<span class="sent-files">' + files.map(({ name }) =>
    '<span>' + icon("file", 14) + '<bdi>' + escape(name) + '</bdi></span>').join("") + '</span>';
}

function preview(ref, read, onPreview) {
  const dialog = document.createElement("dialog");
  dialog.className = "file-preview";
  dialog.setAttribute("aria-label", "File preview");
  dialog.innerHTML = '<div><bdi></bdi><button type="button" aria-label="Close file preview">' +
    icon("close") + '</button></div><p role="status"></p><pre tabindex="0"></pre>';
  const name = dialog.querySelector("bdi");
  const note = dialog.querySelector("p");
  const code = dialog.querySelector("pre");
  name.textContent = ref.path + ":" + ref.line;
  const controller = new AbortController();
  const close = () => {
    controller.abort();
    dialog.close();
    dialog.remove();
  };
  dialog.querySelector("button").onclick = dialog.oncancel = close;
  dialog.addEventListener("close", close, { signal: controller.signal });
  document.body.append(dialog);
  dialog.showModal();
  onPreview?.(close, controller.signal);
  note.textContent = "Reading this project’s file…";
  Promise.resolve(read(ref, controller.signal)).then((result) => {
    if (!dialog.open) return;
    if (result?.error || typeof result?.contents !== "string") {
      note.textContent = result?.error || "Open this file on its original computer.";
      return;
    }
    const lines = result.contents.split(/\r?\n/);
    if (ref.line > lines.length) {
      note.textContent = "Line " + ref.line + " is outside this file.";
      return;
    }
    note.textContent = result.label;
    for (let n = Math.max(1, ref.line - 60); n <= Math.min(lines.length, ref.line + 60); n++) {
      const line = document.createElement(n === ref.line ? "mark" : "span");
      line.textContent = String(n).padStart(5) + "  " + lines[n - 1] + "\n";
      code.append(line);
    }
    code.querySelector("mark").scrollIntoView({ block: "center" });
  }).catch(() => {
    if (dialog.open) note.textContent = "Couldn’t read the file. Check the project and try again.";
  });
}

export function messageActions(root, { read, output, onPreview } = {}) {
  root.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-copy-code")) {
      const code = button.closest(".code-block").querySelector("code");
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = "Copied";
      } catch {
        window.getSelection()?.selectAllChildren(code);
        button.textContent = "Select and copy";
      }
    } else if (read && button.dataset.file) {
      preview({ path: button.dataset.file, line: Number(button.dataset.line) }, read, onPreview);
    }
  });
  root.addEventListener("toggle", async ({ target }) => {
    if (!target.open || !target.dataset.tool || !output) return;
    const item = target.dataset.tool;
    delete target.dataset.tool;
    try {
      const result = await output(item);
      if (result?.output) {
        target.querySelector("pre").textContent = result.output;
        return;
      }
    } catch { /* Retry on the next expansion. */ }
    target.querySelector("pre").textContent = "Output unavailable. Reopen to retry.";
    target.dataset.tool = item;
  }, true);
}
