import { escape, icon } from "./icons.mjs";
import { fileReference } from "../src/file-links.mjs";
import { webLink } from "../src/web-links.mjs";
import { highlight } from "./highlight.mjs";
import MarkdownIt from "../node_modules/markdown-it/dist/browser/markdown-it.esm.min.mjs";

function fileButton(raw, root) {
  const ref = fileReference(raw, root);
  if (!ref) return;
  const label = escape(ref.path + (/(?::\d+|#L\d+)/.test(raw) ? ":" + ref.line : ""));
  return `<button type="button" class="file-link" data-file="${escape(ref.path)}" data-line="${ref.line}"
    aria-label="Open ${label}" aria-haspopup="dialog">${label}</button>`;
}

// The site always follows the label. It is left out only when the label is letter
// for letter the address given, with the site spelled the way the browser reads it.
function linkButton(raw, label) {
  const link = webLink(raw);
  if (!link) return;
  const exact = label === raw && label.startsWith(new URL(link.href).origin);
  return `<button type="button" class="web-link" dir="auto" data-url="${escape(link.href)}" title="${escape(link.href)}">${
    escape(label.trim() || link.href)}</button>${exact ? "" : ` <bdi class="link-host">(${escape(link.host)})</bdi>`}`;
}

// markdown-it reads the reply. HTML stays text, and only the tags below are
// written. A web address is only data on a button, checked here and again by
// the process that opens it. Images and other addresses never load.
const reader = new MarkdownIt({ html: false, linkify: false, typographer: false });
const [ordinaryText] = reader.inline.ruler.getRules(""), [table] = reader.block.ruler.getRules("");
const [link, image, autolink] = reader.inline.ruler.getRules("").slice(7), reference = reader.block.ruler.getRules("")[6];
const otherBlocks = reader.block.ruler.getRules("paragraph").filter((rule) => rule !== table);
let project;
reader.normalizeLink = reader.normalizeLinkText = (address) => address;
reader.validateLink = () => true;
const opens = (address) => Boolean(webLink(address) || fileReference(address, project));
const { unescapeAll } = reader.utils;

// Inline code ends at the next run of exactly as many backticks. A run without
// one is ordinary text.
function codeSpans(text) {
  const runs = new Map(), spans = [];
  for (const { 0: { length }, index } of [...text.matchAll(/`+/g)].reverse()) {
    if (!runs.has(length)) runs.set(length, []);
    runs.get(length).push(index);
  }
  const walk = /\\[^]|`+/g;
  for (let match; (match = walk.exec(text));) {
    const { 0: { length }, index } = match, ends = text[index] === "`" ? runs.get(length) ?? [] : [];
    while (ends.at(-1) <= index) ends.pop();
    if (!ends.length) continue;
    walk.lastIndex = ends.at(-1) + length;
    spans.push([index, walk.lastIndex]);
  }
  return spans;
}

// Web addresses and file paths written without Markdown. Underscores before one
// can be emphasis, so they are left for the reader to pair.
const plainAddress = new RegExp(String.raw`(?<![A-Za-z0-9.\/:@-]_{0,8})(?:(?<web>[Hh][Tt][Tt][Pp][Ss]?:\/\/)|` +
  String.raw`(?<file>(?:\.?\/[\w@+-]|\.[\w@+-]|[A-Za-z0-9@+-])[\w./@+-]{0,511}?(?::[1-9]\d{0,7}(?::[1-9]\d{0,7})?|#L[1-9]\d{0,7}))(?!_{0,8}[A-Za-z0-9\/:-]))`, "g");

// Where one could start, and where the last run of each number of backticks is.
// How far an address runs is only read once the reader gets there, since what
// comes before it can turn out to be a link or code.
function findAddresses(src) {
  const found = new Map(), runs = new Map();
  for (const { index, groups: { web, file } } of src.matchAll(plainAddress)) found.set(index, { web: Boolean(web), raw: file });
  for (const { 0: { length }, index } of src.matchAll(/`+/g)) runs.set(length, index);
  return { found, runs };
}

// Brackets the reader left as text. Those in code, links and addresses don't count.
reader.inline.ruler.push("bracket", (state, silent) => {
  const char = state.src[state.pos];
  if (!silent && char === "[") state.open = (state.open ?? 0) + 1;
  if (!silent && char === "]" && state.open) state.open--;
  return false;
});

// Any character can be written as a code. These read the one at or before a place.
const decode = (code = "") => unescapeAll(code);
const charAt = (src, at) => src[at] === "&" ? decode(/^&#?\w{1,31};/.exec(src.slice(at, at + 34))?.[0] ?? "&") : src[at];
const charBefore = (src, at) => decode(/(?:&#?\w{1,31};|[^])$/.exec(src.slice(Math.max(0, at - 34), at))?.[0]);

// A web address runs until a space or "<", as on GitHub. It also stops at inline
// code, at the quote that opened right before it and where a bracket around it
// closes. The reader only looks ahead silently inside what may be a link's label.
function webAddress({ src, pos, posMax, open }, runs, silent) {
  const quoted = charBefore(src, pos) === '"';
  let end = pos, own = 0;
  for (; end < posMax; end++) {
    const char = src[end], next = src[end + 1], read = charAt(src, end);
    if (/^[\s<]$/.test(read) || (read === '"' && quoted)) break;
    if (char === "`") {
      const { length } = /^`+/.exec(src.slice(end, posMax))[0];
      if (runs.get(length) >= end + length) break;
      end += length - 1;
    }
    if (char === "[") own++;
    if (char === "]" && own) own--;
    else if (char === "]" && (silent || open)) break;
    if (char === "\\" && next && !/[\s<]/.test(next)) end++;
  }
  return src.slice(pos, Math.min(end, posMax));
}

// It leaves out the punctuation and marks that end the sentence around it. A
// closing bracket or quote stays if it opened inside the address.
const sentenceEnd = ".,:;!?*_~\u2026\u3002\uff0e\uff61\uff0c\u3001\uff1b\uff1a\uff01\uff1f";
const brackets = { ")": "(", "]": "[", "}": "{", ">": "<", "\uff09": "\uff08", "\u300d": "\u300c", "\u300f": "\u300e", "\u3011": "\u3010",
  "\u300b": "\u300a", "\u201d": "\u201c", "\u2019": "\u2018", "\u00bb": "\u00ab" };
const closing = Object.fromEntries(Object.entries(brackets).map(([close, open]) => [open, close]));

// An escape or an encoded character counts as the character it stands for.
function* marks(raw) {
  for (const [text] of raw.matchAll(/\\[!-\/:-@[-`{-~]|&#?\w{1,31};|[^]/g)) {
    const char = text.length > 1 ? decode(text) : text;
    if (char === text) for (const char of text) yield { char, length: 1 };
    else yield { char, length: text.length, escaped: text[0] === "\\" };
  }
}

function addressEnd(raw, prior) {
  const spare = { "'": 0, '"': 0 }, all = [...marks(raw)];
  let quoted = prior === "'", end = raw.length;
  for (const { char } of all) {
    if (char in brackets || char === "'" || char === '"') spare[char] = (spare[char] ?? 0) + 1;
    else if (char in closing) spare[closing[char]] = (spare[closing[char]] ?? 0) - 1;
  }
  for (const { char, length, escaped } of all.reverse()) {
    if (escaped) break;
    if (char === "'" || char === '"') {
      if (!(char === "'" && quoted) && spare[char] % 2 === 0) break;
      if (char === "'") quoted = false;
      spare[char]--;
    }
    else if (char in brackets ? spare[char]-- <= 0 : !sentenceEnd.includes(char)) break;
    end -= length;
  }
  return end;
}

const addresses = (state) => state.addresses ??= findAddresses(state.src);

reader.inline.ruler.before("text", "address", (state, silent) => {
  const { found, runs } = addresses(state), here = found.get(state.pos);
  // Nothing inside an address that can't open becomes a link either.
  if (!here || state.pos < state.refused) return false;
  const { web } = here, raw = web ? webAddress(state, runs, silent) : here.raw;
  if (state.pos + raw.length > state.posMax) return false;
  const end = web ? addressEnd(raw, charBefore(state.src, state.pos)) : raw.length;
  const address = web ? unescapeAll(raw.slice(0, end)) : raw;
  if (!(web ? webLink(address) : fileReference(raw, project))) {
    if (web) state.refused = state.pos + raw.length;
    return false;
  }
  if (!silent) {
    const token = state.push(web ? "web_address" : "file_path", "", 0);
    token.content = address;
    token.meta = { after: web && unescapeAll(raw.slice(end)) };
  }
  state.pos += end;
  return true;
});

// Ordinary text runs up to the next address instead of through it.
reader.inline.ruler.at("text", (state, silent) => {
  const start = state.pos;
  if (!ordinaryText(state, true)) return false;
  const end = state.pos;
  for (state.pos = start + 1; state.pos < end && !addresses(state).found.has(state.pos);) state.pos++;
  if (!silent) state.pending += state.src.slice(start, state.pos);
  return true;
});

// Marks after an address can end emphasis around it. They never start their own.
reader.inline.ruler2.before("balance_pairs", "address_marks", ({ tokens, delimiters }) => {
  const after = new Set();
  tokens.forEach(({ type, meta }, i) => {
    if (type !== "web_address") return;
    for (let left = meta.after.length; left > 0 && /^text/.test(tokens[++i]?.type); left -= tokens[i].content.length) after.add(i);
  });
  for (const mark of delimiters) if (after.has(mark.token)) mark.open = false;
});

// A mark beside an address that paired with nothing is part of the address,
// unless a bracket closed in between.
function joinMarks(tokens) {
  tokens.forEach((token, i) => {
    const near = tokens[i + (token.type === "file_path" ? -1 : 1)];
    if (near?.type !== "text") return;
    if (token.type === "web_address") {
      const own = /^[*_~.,:;!?]*[*_~]/.exec(near.content.slice(0, token.meta.after.length))?.[0] ?? "";
      token.content += own;
      near.content = near.content.slice(own.length);
    } else if (token.type === "file_path") {
      let from = near.content.length;
      while (near.content[from - 1] === "_") from--;
      token.content = near.content.slice(from) + token.content;
      near.content = near.content.slice(0, from);
    }
  });
}

// Hostile text can nest emphasis thousands deep, which a page can't build.
function limitDepth(tokens) {
  let depth = 0;
  for (const token of tokens) {
    if (token.nesting > 0) token.hidden = ++depth > 32;
    if (token.nesting < 0) token.hidden = depth-- > 32;
  }
}

const plainText = (tokens) => tokens.map(({ type, content, children }) =>
  type === "image" ? plainText(children) : type.endsWith("break") ? " " : content).join("");

// The library takes any destination. One that can't open keeps what the agent wrote
// around the label. Its definition, if it has one apart, stays readable as well,
// in a paragraph that ends where another definition starts.
for (const [name, rule] of Object.entries({ link, image, autolink })) reader.inline.ruler.at(name, (state, silent) => {
  const { pos, src } = state, first = state.tokens.length + (state.pending ? 1 : 0);
  if (!rule(state, silent)) return false;
  if (silent) return true;
  const token = state.tokens[first];
  if (name === "image") token.meta = { source: unescapeAll(src.slice(pos, state.pos)) };
  else if (!opens(token.attrGet("href"))) token.meta = { refused: name === "autolink" ? ["<", ">"] :
    ["[", unescapeAll(src.slice(reader.helpers.parseLinkLabel(state, pos, true), state.pos))] };
  return true;
});
reader.block.ruler.at("reference", (state, start, end, silent) => {
  const { env, tokens, line } = state, count = tokens.length, known = env.references ?? {};
  if (silent) return reference(state, start, end, true);
  env.references = {};
  const found = reference(state, start, end, false), [[label, link] = []] = Object.entries(env.references);
  env.references = known;
  if (!found) return false;
  known[label] ??= link;
  if (opens(link.href)) return true;
  const next = state.line;
  tokens.length = count;
  state.line = line;
  if (next >= end || !reference(state, next, end, true)) return false;
  state.line = next;
  state.push("paragraph_open", "p", 1).map = [start, next];
  Object.assign(state.push("inline", "", 0), { content: state.getLines(start, next, state.blkIndent, false).trim(), map: [start, next], children: [] });
  state.push("paragraph_close", "p", -1);
  return true;
});

// A link shows its label as plain text, so it never holds another button. Nothing
// in the label of one that can't open is a button either.
function joinLinks(tokens) {
  const result = [];
  const write = (token, content) => {
    if (result.at(-1)?.type === "text") result.at(-1).content += content;
    else result.push(Object.assign(token, { type: "text", tag: "", nesting: 0, content }));
  };
  for (let i = 0; i < tokens.length; i++) {
    const link = tokens[i], start = i;
    if (link.type !== "link_open") {
      if (link.type === "text") write(link, link.content);
      else result.push(link);
      continue;
    }
    // An address in angle brackets can stand inside a label.
    for (let depth = 1; depth; depth += { link_open: 1, link_close: -1 }[tokens[i].type] ?? 0) i++;
    const label = tokens.slice(start + 1, i), { refused } = link.meta ?? {};
    if (!refused) {
      result.push(Object.assign(link, { type: "link", nesting: 0, content: plainText(label) }));
      continue;
    }
    write(link, refused[0]);
    for (const token of label) {
      if (token.type === "link_open") write(token, "<");
      else if (token.type === "link_close") write(token, ">");
      else if (token.type === "image") write(token, token.meta.source);
      else if (/^(text|web_address|file_path)$/.test(token.type)) write(token, token.content);
      else result.push(token.type === "code_inline" ? Object.assign(token, { meta: { refused } }) : token);
    }
    write(tokens[i], refused[1]);
  }
  return result;
}

// A pipe inside inline code belongs to the code, in a table's heading too. The
// library splits a row before it looks for code, so those pipes are hidden from
// it. It never leaves a null character in the text, so one can stand for a pipe.
function hidePipes(line, pipes = /\\?\|/g) {
  if (!line.includes("`") || !line.includes("|")) return line;
  let result = "", at = 0;
  for (const [from, to] of codeSpans(line)) {
    result += line.slice(at, from) + line.slice(from, to).replace(pipes, "\0");
    at = to;
  }
  return result + line.slice(at);
}
const showPipes = (text) => text.replaceAll("\0", "|");

function cells(line) {
  const result = [""];
  for (const [part] of hidePipes(line.replace(/^[\s>]*\|?/, "").trimEnd()).matchAll(/\\[^]|\||[^\\|]+|\\$/g)) {
    if (part === "|") result.push("");
    else result[result.length - 1] += part === "\\|" ? "|" : showPipes(part);
  }
  if (result.length > 1 && !result.at(-1).trim()) result.pop();
  return result.map((cell) => cell.trim());
}

// The library sees the hidden pipes only while it reads a table, so other code
// stays as written. It already takes an escaped pipe as text. If the heading has
// another number of cells that way, it is read as on GitHub, where a line that
// starts a list, a code block or a title is never a table's heading.
reader.block.ruler.at("table", (state, start, end, silent) => {
  const { src, tokens } = state, first = tokens.length;
  const read = (text, silent) => {
    state.src = text;
    const found = table(state, start, end, silent);
    state.src = src;
    return found;
  };
  state.hidden ??= src.split("\n").map((line) => hidePipes(line, /(?<!\\)\|/g)).join("\n");
  const text = [state.hidden, src].find((text) => read(text, true));
  if (text === undefined || otherBlocks.some((rule) => rule(state, start, end, true))) return false;
  if (silent) return true;
  read(text, false);
  for (let i = first; i < tokens.length; i++) tokens[i].content = showPipes(tokens[i].content);
  return true;
}, { alt: ["paragraph", "reference"] });

// Extra cells join the last column, so a row never loses text.
reader.core.ruler.after("block", "rows", (state) => {
  let lines, row;
  state.tokens.forEach((token, i) => {
    if (token.type === "tr_open") row = { line: token.map[0], cells: [] };
    if (token.type === "inline" && state.tokens[i - 1].type === "td_open") row.cells.push(token);
    if (token.type !== "tr_close" || !row.cells.length) return;
    lines ??= state.src.split("\n");
    const values = cells(lines[row.line]), columns = row.cells.length;
    if (values.length > columns) values.push(values.splice(columns - 1).join(" | "));
    row.cells.forEach((cell, n) => { cell.content = values[n] ?? ""; });
  });
});

reader.core.ruler.push("replies", ({ tokens, Token }) => {
  tokens.forEach((token, i) => {
    if (token.type !== "inline") return;
    token.children = joinLinks(token.children);
    joinMarks(token.children);
    limitDepth(token.children);
    const [first] = token.children, item = tokens[i - 2];
    const task = item?.type === "list_item_open" && first?.type === "text" && /^\[([ xX])\]\s+/.exec(first.content);
    if (!task) return;
    first.content = first.content.slice(task[0].length);
    item.attrSet("class", "task-item");
    const box = new Token("task_box", "", 0);
    box.meta = task[1] !== " ";
    token.children.unshift(box);
  });
});

function codeBlock({ content, info }) {
  // Agents often put a file name after the language, so show the whole label.
  const label = unescapeAll(info).trim();
  const language = label.split(/\s/, 1)[0].slice(0, 32);
  return `<div class="code-block"><div><span>${escape(label || "Code")}</span>
    <button type="button" data-copy-code>${icon("copy", 14)}Copy code</button></div>
    <pre tabindex="0"><code>${highlight(content.replace(/\n$/, ""), language)}</code></pre></div>`;
}

// No line breaks between tags. The page shows those inside a quote.
reader.renderer.renderToken = (tokens, i) => {
  const { type, tag, nesting, hidden, attrs } = tokens[i];
  if (hidden) return "";
  const name = type.startsWith("heading") ? "h" + Math.min(Number(tag[1]) + 1, 6) : tag;
  const values = (attrs ?? []).map(([key, value]) => {
    if (key !== "style") return ` ${key}="${escape(value)}"`;
    const align = /center|right/.exec(value);
    return align ? ` class="${align}"` : "";
  }).join("");
  return `<${nesting < 0 ? "/" : ""}${name}${values}>`;
};
const show = (rules) => {
  for (const [type, rule] of Object.entries(rules)) reader.renderer.rules[type] = (tokens, i) => rule(tokens[i]);
};
show({
  text: ({ content }) => escape(content),
  hardbreak: () => "<br>",
  fence: codeBlock,
  code_block: codeBlock,
  code_inline: ({ content, meta }) => (!meta && (content.includes("/") || /:\d+|#L\d+/.test(content)) && fileButton(content, project)) ||
    "<code>" + escape(content) + "</code>",
  file_path: ({ content }) => fileButton(content, project) || escape(content),
  web_address: ({ content }) => linkButton(content, content) || escape(content),
  link: (token) => fileButton(token.attrGet("href"), project) || linkButton(token.attrGet("href"), token.content),
  image: (token) => linkButton(token.attrGet("src"), plainText(token.children)) || escape(token.meta.source),
  task_box: ({ meta: done }) => `<span class="task-box" role="img" aria-label="${done ? "Done" : "Not done"}">${done ? "✓" : ""}</span>`,
  table_open: () => '<div class="table" tabindex="0" role="region" aria-label="Table"><table>',
  table_close: () => "</table></div>",
});

export function markdown(text, root) {
  project = root;
  const content = text.length > 256 * 1024 ? "<p>" + escape(text) + "</p>" : reader.render(text);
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
