import { escape } from "./icons.mjs";

const words = `abstract and as async await break case catch class const continue def default defer delete do elif
  else enum except export extends false False final finally fn for from func function go if impl implements import
  in interface is lambda let match mod mut namespace new nil None not null or override package pass private
  protected pub public raise readonly return select self static struct super switch this throw throws trait true
  True try type typeof undefined use var void when where while with yield`.trim().split(/\s+/).join("|");
const rest = String.raw`("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60(?:[^\x60\\]|\\[^]){0,4000}\x60)|\b(\d[\w.]*)|\b(${words})\b`;
const slash = new RegExp(String.raw`(\/\/[^\n]*|\/\*[^]{0,4000}?\*\/)|` + rest, "g");
const hash = new RegExp(String.raw`((?<![^\s])#[^\n]*)|` + rest, "g");
const families = [
  [slash, "js jsx mjs cjs ts tsx mts javascript typescript json jsonc json5 java kotlin kt swift go golang rust rs c h cpp cc cs csharp php dart scala css scss less"],
  [hash, "py python sh bash zsh shell console yaml yml toml ini rb ruby pl perl r make makefile dockerfile nix"],
];
const grammars = new Map(families.flatMap(([rule, names]) => names.split(" ").map((name) => [name, rule])));
const kinds = ["note", "text", "number", "word"];
const span = (kind, text) => `<span class="code-${kind}">${escape(text)}</span>`;

// Colour is a reading aid. Unknown languages and very long blocks stay plain.
export function highlight(code, language) {
  const name = language.toLowerCase();
  if (code.length > 20_000) return escape(code);
  if (name === "diff" || name === "patch") {
    return code.split("\n").map((line) => {
      const kind = { "+": "added", "-": "removed", "@": "note" }[line[0]];
      return kind ? span(kind, line) : escape(line);
    }).join("\n");
  }
  const rule = grammars.get(name);
  if (!rule) return escape(code);
  let result = "", start = 0;
  for (const match of code.matchAll(rule)) {
    const kind = kinds[match.slice(1).findIndex((part) => part !== undefined)];
    result += escape(code.slice(start, match.index)) + span(kind, match[0]);
    start = match.index + match[0].length;
  }
  return result + escape(code.slice(start));
}
