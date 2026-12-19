import { diffLines } from "diff";

export function lineChanges(before, after) {
  const parts = diffLines(before ?? "", after ?? "", { maxEditLength: 1200, timeout: 100 });
  if (!parts) return { tooLarge: true };

  const rows = [];
  let oldLine = 1;
  let newLine = 1;
  let added = 0;
  let removed = 0;
  for (const [index, part] of parts.entries()) {
    const kind = part.added ? "add" : part.removed ? "remove" : "context";
    if (part.added) added += part.count;
    if (part.removed) removed += part.count;
    const lines = part.value.split("\n");
    const first = kind !== "context" || index > 0 ? 0 : Math.max(0, part.count - 3);
    const last = kind !== "context" || index < parts.length - 1 ? part.count : Math.min(3, part.count);
    for (let i = first; i < last; i++) {
      if (kind === "context" && i >= 3 && i < last - 3) {
        rows.push({ skipped: last - i - 3 });
        i = last - 4;
        continue;
      }
      const end = i === lines.length - 1 ? "No final newline" : lines[i].endsWith("\r") ? "CRLF" : "";
      rows.push({
        kind, oldLine: part.added ? null : oldLine + i, newLine: part.removed ? null : newLine + i,
        text: end === "CRLF" ? lines[i].slice(0, -1) : lines[i], end,
      });
    }
    if (!part.added) oldLine += part.count;
    if (!part.removed) newLine += part.count;
  }
  return { rows, added, removed };
}
