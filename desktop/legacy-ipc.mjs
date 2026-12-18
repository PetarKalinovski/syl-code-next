import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { basename, join } from "node:path";
import { localCopies, newRecords, readLegacyCopy } from "../src/legacy-import.mjs";

function summary({ projects, chats }, copy, saved) {
  const names = new Map([...copy.projects, ...(saved.legacyProjects ?? [])].map((p) => [p.key, p.name]));
  return {
    projects: projects.map((p) => p.name),
    chats: chats.map(({ title, settled, history, legacy }) => ({
      title, settled,
      parent: Boolean(legacy.parent), project: names.get(legacy.project),
      messages: history.length,
    })),
    duplicates: copy.chats.length - chats.length,
    knownProjects: copy.projects.length - projects.length,
    skipped: copy.skipped,
    attachments: copy.attachments,
  };
}

function revision(saved) {
  return createHash("sha256").update(JSON.stringify(saved)).digest("hex");
}

function keepRecovery(path, saved) {
  let fd;
  try {
    fd = fs.openSync(path, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(saved));
    fs.fsyncSync(fd);
  } catch {
    if (fd !== undefined) {
      try { fs.unlinkSync(path); } catch { /* Keep the workspace untouched even if cleanup fails. */ }
    }
    throw new Error("Couldn’t save the recovery copy. Check free space and permissions, then choose the database again.");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function attachLegacyImport({ win, contents, trusted, dialog, ipcMain, profile, load }) {
  let pending;
  function discard() {
    pending?.controller.abort();
    pending = undefined;
  }
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) discard();
  });
  contents.once("destroyed", discard);

  ipcMain.handle("syl:legacy", async (event, action, token, index) => {
    if (!trusted(event)) return { error: "Import is unavailable here." };
    if (action === "cancel") {
      if (pending?.token === token) discard();
      return {};
    }
    if (action === "sample") {
      const chat = Number.isSafeInteger(index) && pending?.delta?.chats[index];
      if (!chat || token !== pending.token) return { error: "Text preview unavailable." };
      return { value: chat.history.slice(0, 3).map(({ role, text }) => ({
        role, text: text.length > 480 ? text.slice(0, 480).toWellFormed() + "…" : text,
      })) };
    }
    if (action === "prepare") {
      if (!pending?.delta || pending.token !== token)
        return { error: "Preview this copy again before importing." };
      const { delta, recovery, expected } = pending;
      discard();
      try {
        const saved = load();
        if (!saved || revision(saved) !== expected)
          return { error: "The workspace changed. Preview this copy again." };
        keepRecovery(recovery, saved);
        return { value: localCopies(delta, saved) };
      } catch (error) {
        return { error: error.code ? "Check the workspace and recovery folder." : error.message };
      }
    }
    if (action !== "preview" || !token || typeof token !== "string")
      return { error: "Choose a database to preview." };
    discard();
    const controller = new AbortController();
    pending = { controller, token };
    try {
      const chosen = await dialog.showOpenDialog(win, {
        title: "Choose a copy of statev2.sqlite",
        buttonLabel: "Preview",
        properties: ["openFile"],
        filters: [{ name: "Syl Code database copy", extensions: ["sqlite"] }],
      });
      if (chosen.canceled || !trusted(event) || controller.signal.aborted) return {};
      const path = chosen.filePaths[0];
      const copy = await readLegacyCopy(path, controller.signal);
      if (!trusted(event) || controller.signal.aborted) return {};
      const saved = load();
      if (!saved) return { error: "Save the local workspace before importing." };
      const delta = newRecords(copy, saved);
      const count = delta.projects.length + delta.chats.length;
      const recovery = count ? join(profile, "workspace-before-import-" + randomUUID() + ".json") : null;
      if (count) pending = { controller, token, delta, recovery, expected: revision(saved) };
      return { value: { file: basename(path), recovery, ...summary(delta, copy, saved) } };
    } catch (error) {
      if (controller.signal.aborted) return {};
      return { error: error.code ? "Couldn’t open this copy. Choose a readable database." : error.message };
    } finally {
      if (!controller.signal.aborted && !pending?.delta) discard();
    }
  });
}
