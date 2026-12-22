import { escape, icon } from "./icons.mjs";
import { fileReference } from "../src/file-links.mjs";
import { webLink } from "../src/web-links.mjs";
import { highlight } from "./highlight.mjs";

function fileButton(raw, root) {
  const ref = fileReference(raw, root);
  if (!ref) return;
  const label = escape(ref.path + (/(?::\d+|#L\d+)/.test(raw) ? ":" + ref.line : ""));
  return `<button type="button" class="file-link" data-file="${escape(ref.path)}" data-line="${ref.line}"
    aria-label="Open ${label}" aria-haspopup="dialog">${label}</button>`;
}

// A bounded Markdown subset with fixed tags. User input never supplies HTML,
// attribute names, image loads or app actions. A web address is only data on a
// button, checked here and again by the process that opens it.
const token = new RegExp([
  String.raw`\\(?<literal>[!-\/:-@\[-\x60{-~])`,
  String.raw`(?<image>!?)\[(?<label>[^\]\n]{0,512})\]\((?:<(?<angled>[^<>\n]{1,3072})>|(?<target>(?:[^()\n]|\([^()\n]{0,512}\)){1,3072}))\)`,
  String.raw`\x60(?<code>[^\x60\n]{1,2048})\x60`,
  String.raw`<(?<exact>https?:\/\/[^\s<>]{1,2048})>`,
  // Underscores before an address or path can be emphasis, so they don't hide it.
  String.raw`(?<![A-Za-z0-9.\/:@-]_{0,8})(?:(?<bare>https?:\/\/[^\s<>"\x60|]{1,2048})|(?<path>(?:\.?\/[\w@+-]|\.[\w@+-]|[A-Za-z0-9@+-])[\w./@+-]{0,511}?(?::[1-9]\d{0,7}(?::[1-9]\d{0,7})?|#L[1-9]\d{0,7}))(?!_{0,8}[A-Za-z0-9\/:-]))`,
].join("|"), "g");

const unescaped = (text) => text.replace(/\\([!-\/:-@[-`{-~])/g, "$1");

// Addresses can be written in more ways than a list can name. So a label hides
// the host only when each word is an ordinary one: letters of one script or a
// short number, with nothing inside but a hyphen, apostrophe or the like.
const signs = (never) => String.raw`(?:(?![${never}])[\p{P}\p{S}]\p{M}*)*`;
const joined = (letter) => String.raw`${letter}(?:${letter}|\p{M})*(?:['\u2019&_\u2010-\u2015-]${letter}(?:${letter}|\p{M})*)*`;
const latin = joined(String.raw`[\p{Script=Latin}\d]`), other = joined(String.raw`(?:(?!\p{Script=Latin})[\p{L}\d])`);
const after = signs(String.raw`\/\\@`);
const word = new RegExp(String.raw`^(?:${signs(String.raw`.\/\\:@`)}(?:${latin}|${other}|\p{Nd}+)${after}|${after})$`, "u");
// Local and numeric hosts, and letters drawn as a dot.
const suspect = /localhost|::|^0x|\d{8}|[\ua78f\u1427\u318d\ua4f8-\ua4fb]/i;

function plainWords(label) {
  if (/[^\S ]|[\p{Cc}\p{Cf}]/u.test(label)) return false;
  return label.normalize("NFKC").split(" ").every((part) => word.test(part) && !suspect.test(part));
}

function linkButton(raw, label) {
  const link = webLink(raw);
  if (!link) return;
  const shown = label.replace(/^https?:\/\//i, "").toLowerCase();
  const honest = shown.startsWith(link.host) && /^(?:$|[/?#])/.test(shown.slice(link.host.length));
  const host = honest || plainWords(label) ? "" : ` <span class="link-host">(${escape(link.host)})</span>`;
  return `<button type="button" class="web-link" data-url="${escape(link.href)}" title="${escape(link.href)}">${
    escape(label || link.host)}</button>${host}`;
}

// Emphasis pairs up as in CommonMark. It reads only the text between links, code
// and paths, so a mark inside one of those never ends the emphasis around it.
function emphasis(text) {
  const open = [], found = [];
  const blank = (char) => !char || /\s/.test(char);
  const edge = (char) => blank(char) || /[\p{P}\p{S}]/u.test(char);

  function close(run) {
    for (let i = open.length - 1; i >= 0 && run.size; i--) {
      const from = open[i];
      if (from.mark !== run.mark) continue;
      // CommonMark's rule of three keeps ** inside * apart.
      if ((from.both || run.both) && (from.length % 3 || run.length % 3) && (from.length + run.length) % 3 === 0) continue;
      const size = from.size > 1 && run.size > 1 ? 2 : 1;
      const tag = run.mark === "~" ? "s" : size === 2 ? "strong" : "em";
      from.size -= size;
      const start = from.start + from.size;
      found.push({ start, end: start + size, markup: "<" + tag + ">" },
        { start: run.start, end: run.start + size, markup: "</" + tag + ">" });
      run.start += size;
      run.size -= size;
      open.length = from.size ? i + 1 : i;
      if (from.size) i++;
    }
  }

  return {
    found,
    // Characters of each mark that could still close.
    waiting() {
      const count = { "*": 0, _: 0, "~": 0 };
      for (const { mark, size } of open) count[mark] += size;
      return count;
    },
    read(from, to) {
      for (const { 0: { length }, 1: mark, index } of text.slice(from, to).matchAll(/([*_~])\1*/g)) {
        if (length > 8 || (mark === "~" && length !== 2)) continue;
        const start = from + index;
        const prior = [...text.slice(Math.max(0, start - 2), start)].at(-1);
        const next = [...text.slice(start + length, start + length + 2)][0];
        const left = !blank(next) && (!edge(next) || edge(prior));
        const right = !blank(prior) && (!edge(prior) || edge(next));
        const opens = left && (mark !== "_" || !right || edge(prior));
        const closes = right && (mark !== "_" || !left || edge(next));
        const run = { mark, start, length, size: length, both: opens && closes };
        if (closes) close(run);
        if (!opens || !run.size) continue;
        open.push(run);
        // Bounded, so hostile text can't nest tags without end.
        if (open.length > 32) open.shift();
      }
    },
  };
}

// A bare address ends where the sentence or the emphasis around it does.
// Every other character belongs to it, or the link opens a different page.
function bareAddress(raw, prior, open) {
  const pairs = { ")": 0, "]": 0, "}": 0 };
  for (const char of raw) {
    if (char in pairs) pairs[char]++;
    else if ("([{".includes(char)) pairs[{ "(": ")", "[": "]", "{": "}" }[char]]--;
  }
  const marks = { ...open };
  let end = raw.length;
  while (end) {
    const last = raw[end - 1];
    let size = 1;
    if (last in pairs) {
      if (pairs[last]-- <= 0) break;
    } else if (last in marks) {
      if (last === "~" && raw[end - 2] === "~") size = 2;
      if (marks[last] < size || (last === "~" && size < 2)) break;
      marks[last] -= size;
    } else if (last === "'" ? prior !== "'" : !".,;:!?".includes(last)) break;
    end -= size;
  }
  return raw.slice(0, end);
}

function inline(text, root) {
  const marks = emphasis(text), fixed = [];
  let start = 0;
  for (const match of text.matchAll(token)) {
    const part = match.groups;
    let raw = match[0], markup;
    marks.read(start, match.index);
    if (part.literal) markup = escape(part.literal);
    else if (part.label !== undefined) {
      const target = part.angled ?? part.target;
      const label = part.label.replace(/\\([!-\/:-@[-`{-~])|[`*]/g, "$1").trim();
      markup = (!part.image && fileButton(target, root)) || linkButton(unescaped(target), label) || escape(raw);
    } else if (part.code) {
      const file = (part.code.includes("/") || /(:\d+|#L\d+)/.test(part.code)) && fileButton(part.code, root);
      markup = file || "<code>" + escape(part.code) + "</code>";
    } else if (part.exact) markup = linkButton(part.exact, part.exact) || escape(raw);
    else if (part.bare) {
      // The token stops at its limit, so a longer address would be cut short.
      const whole = raw.length <= 2048;
      if (whole) raw = bareAddress(raw, text[match.index - 1], marks.waiting());
      const url = unescaped(raw);
      markup = (whole && linkButton(url, url)) || escape(raw);
    }
    start = match.index + raw.length;
    fixed.push({ start: match.index, end: start, markup, path: part.path });
  }
  marks.read(start, text.length);

  let result = "", last = 0;
  for (const { start, end, markup, path } of fixed.concat(marks.found).sort((a, b) => a.start - b.start)) {
    let from = start;
    // Underscores that turned out not to be emphasis belong to the file name.
    if (path) while (from > last && text[from - 1] === "_") from--;
    const name = text.slice(from, end);
    result += escape(text.slice(last, from)) + (markup ?? (fileButton(name, root) || escape(name)));
    last = end;
  }
  return result + escape(text.slice(last));
}

const rule = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const heading = /^ {0,3}(#{1,6})\s+(.+)$/;
const quote = /^ {0,3}> ?/;
const bullet = /^( {0,3})(?:[-+*]|(\d{1,9})[.)])(?:\s+|$)/;
const spaces = (line) => line.length - line.trimStart().length;

function fenceAt(line) {
  const match = /^( *)(`{3,}|~{3,})(.*)$/.exec(line);
  return match && !(match[2][0] === "`" && match[3].includes("`")) ? match : null;
}

// A pipe inside inline code belongs to the code. Extra cells join the last
// column, so a row never loses text.
function cells(line, columns = Infinity) {
  const result = [""];
  for (const [part] of line.trim().replace(/^\|/, "").matchAll(/`[^`]+`|\\?[^]/g)) {
    if (part === "|") result.push("");
    else result[result.length - 1] += part.replaceAll("\\|", "|");
  }
  if (result.length > 1 && !result.at(-1).trim()) result.pop();
  if (result.length > columns) result.push(result.splice(columns - 1).join("|"));
  return result.map((cell) => cell.trim());
}

function tableAt(lines, i) {
  if (!lines[i].includes("|") || !lines[i + 1]?.includes("-")) return;
  const marks = cells(lines[i + 1]);
  if (!marks.every((mark) => /^:?-+:?$/.test(mark)) || marks.length !== cells(lines[i]).length ||
      (marks.length === 1 && !lines[i + 1].includes("|"))) return;
  return marks.map((mark) => mark.endsWith(":") ? mark.startsWith(":") ? "center" : "right" : "");
}

const startsBlock = (line) => rule.test(line) || heading.test(line) || quote.test(line) || Boolean(fenceAt(line));

// One list item owns its indented lines, so steps keep their nested points and code.
function itemAt(lines, start, mark) {
  const body = [lines[start].slice(mark[0].length)];
  const nested = mark[1].length + 2;
  let i = start + 1, open = fenceAt(body[0]), loose = false;
  for (; i < lines.length; i++) {
    const line = lines[i].replace(/^\t+/, (tabs) => "    ".repeat(tabs.length));
    if (!line.trim()) {
      let next = i + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      const indent = next < lines.length && (/^\t/.test(lines[next]) ? 4 : spaces(lines[next]));
      if (next === lines.length || indent < nested) break;
      for (; i < next; i++) body.push("");
      loose ||= !open;
      i--;
      continue;
    }
    const inside = spaces(line) >= nested;
    if (!inside && (open || !body.at(-1).trim() || bullet.test(line) || startsBlock(line))) break;
    const text = inside ? line.slice(Math.min(spaces(line), mark[0].length)) : line.trim();
    if (open) open = closes(text, open) ? null : open;
    else open = fenceAt(text);
    body.push(text);
  }
  return { body, loose, next: i };
}

function closes(line, fence) {
  const end = line.trim();
  return end.startsWith(fence[2]) && end === fence[2][0].repeat(end.length);
}

function listAt(lines, start, root, depth) {
  const opening = bullet.exec(lines[start]);
  const ordered = opening[2] !== undefined, first = Number(opening[2]);
  // Another bullet, or 1) after 1., starts a list with its own numbers.
  const style = (mark) => mark[0].trim().at(-1);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const mark = bullet.exec(lines[i]);
    if (!mark || style(mark) !== style(opening) || rule.test(lines[i])) break;
    const { body, loose, next } = itemAt(lines, i, mark);
    const task = /^\[([ xX])\]\s+/.exec(body[0]);
    if (task) body[0] = body[0].slice(task[0].length);
    const done = task && task[1] !== " ";
    items.push(`<li${task ? ' class="task-item"' : ""}>${task
      ? `<span class="task-box" role="img" aria-label="${done ? "Done" : "Not done"}">${done ? "✓" : ""}</span>` : ""}${
      blocks(body, root, depth + 1, !loose)}</li>`);
    i = next;
    let after = i;
    while (after < lines.length && !lines[after].trim()) after++;
    if (after < lines.length && bullet.test(lines[after])) i = after;
  }
  const tag = ordered ? "ol" : "ul";
  return { markup: `<${tag}${ordered && first !== 1 ? ` start="${first}"` : ""}>${items.join("")}</${tag}>`, next: i };
}

function blocks(lines, root, depth = 0, tight = false) {
  if (depth > 8) return "<p>" + inline(lines.join("\n"), root) + "</p>";
  const result = [];
  let body = [];
  function flush() {
    if (body.length) {
      const text = inline(body.join("\n"), root);
      result.push(tight ? text : "<p>" + text + "</p>");
    }
    body = [];
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { flush(); continue; }
    const fence = fenceAt(line);
    if (fence) {
      flush();
      // Agents often put a file name after the language, so show the whole label.
      const label = fence[3].trim();
      const language = label.split(/\s/, 1)[0].slice(0, 32);
      const code = [];
      while (++i < lines.length && !closes(lines[i], fence))
        code.push(lines[i].slice(Math.min(spaces(lines[i]), fence[1].length)));
      result.push(`<div class="code-block"><div><span>${escape(label || "Code")}</span>
        <button type="button" data-copy-code>${icon("copy", 14)}Copy code</button></div>
        <pre tabindex="0"><code>${highlight(code.join("\n"), language)}</code></pre></div>`);
      continue;
    }
    const title = heading.exec(line);
    if (title) {
      flush();
      const tag = "h" + Math.min(title[1].length + 1, 6);
      result.push("<" + tag + ">" + inline(title[2].trimEnd().replace(/ #+$/, ""), root) + "</" + tag + ">");
      continue;
    }
    if (rule.test(line)) { flush(); result.push("<hr>"); continue; }
    if (quote.test(line)) {
      flush();
      const quoted = [];
      for (; i < lines.length && quote.test(lines[i]); i++) quoted.push(lines[i].replace(quote, ""));
      i--;
      result.push("<blockquote>" + blocks(quoted, root, depth + 1) + "</blockquote>");
      continue;
    }
    const align = tableAt(lines, i);
    if (align) {
      flush();
      const row = (source, tag) => "<tr>" + cells(source, align.length).map((cell, n) =>
        `<${tag}${align[n] ? ` class="${align[n]}"` : ""}>${inline(cell, root)}</${tag}>`).join("") + "</tr>";
      const head = row(line, "th"), rows = [];
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) rows.push(row(lines[i], "td"));
      i--;
      result.push(`<div class="table" tabindex="0" role="region" aria-label="Table"><table><thead>${head}</thead><tbody>${
        rows.join("")}</tbody></table></div>`);
      continue;
    }
    const mark = bullet.exec(line);
    // Prose can wrap onto a line that starts with a number, so only 1. interrupts it.
    if (mark && (!body.length || mark[2] === undefined || mark[2] === "1")) {
      flush();
      const list = listAt(lines, i, root, depth);
      result.push(list.markup);
      i = list.next - 1;
      continue;
    }
    body.push(line);
  }
  flush();
  return result.join("");
}

export function markdown(text, root) {
  const content = text.length > 256 * 1024 ? "<p>" + escape(text) + "</p>" :
    blocks(text.replace(/\r\n?/g, "\n").split("\n"), root);
  return '<div class="markdown" dir="auto">' + content + "</div>";
}

// Desktop asks its main process to open the browser. The web and phone builds open a tab.
async function openLink(url) {
  if (globalThis.sylWeb) return globalThis.sylWeb.open(url);
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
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

async function copyText(button, text, target) {
  let label = "Copied";
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    window.getSelection()?.selectAllChildren(target);
    label = "Select and copy";
  }
  if (button.dataset.label) {
    button.dataset.label = label;
    button.setAttribute("aria-label", label);
  } else button.lastChild.textContent = label;
}

// The label is drawn by CSS, so selecting a reply never picks up the word itself.
export const copyReply = (index) => `<button type="button" class="copy-reply" data-copy-reply="${index}"
  data-label="Copy" aria-label="Copy reply">${icon("copy", 14)}</button>`;

export function messageActions(root, { read, output, onPreview, replyText } = {}) {
  root.addEventListener("click", async (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.hasAttribute("data-copy-code")) {
      const code = button.closest(".code-block").querySelector("code");
      await copyText(button, code.textContent, code);
    } else if (replyText && button.hasAttribute("data-copy-reply")) {
      const text = replyText(Number(button.dataset.copyReply));
      if (text) await copyText(button, text, button.closest(".response").querySelector(":scope > .markdown"));
    } else if (button.dataset.url && event.isTrusted) {
      const opened = await Promise.resolve(openLink(button.dataset.url)).catch(() => false);
      if (!opened && button.isConnected) button.title = "Couldn’t open " + button.dataset.url;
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
