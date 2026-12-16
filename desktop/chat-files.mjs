import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { link, open, unlink } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { decodeHandoff, encodeHandoff, maxHandoffBytes } from "../src/handoff.mjs";

const filters = [{ name: "Syl chat", extensions: ["sylchat"] }];

function checkExtension(path) {
  if (extname(path).toLowerCase() !== ".sylchat") throw new Error("Choose a .sylchat file.");
}

async function readChat(path) {
  checkExtension(path);
  const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = constants;
  const file = await open(path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Choose a regular chat file.");
    const { size } = stat;
    if (size > maxHandoffBytes) throw new Error("Choose a chat file no larger than 2 MiB.");
    // Keep the read bounded even if the file grows after stat.
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error("The file changed. Open it again.");
    return decodeHandoff(bytes.subarray(0, offset));
  } finally {
    await file.close();
  }
}

async function saveChat(path, encoded) {
  checkExtension(path);
  const temp = join(dirname(path), ".syl-" + randomUUID() + ".tmp");
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(encoded, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    // A same-directory link publishes the complete file without replacing an existing name.
    await link(temp, path);
  } finally {
    await unlink(temp);
  }
}

export function attachChatFiles({ win, trusted, dialog, ipcMain }) {
  let busy = false;
  ipcMain.handle("syl:chat-file", async (event, action, copy) => {
    if (!trusted(event)) return { error: "Chat files are unavailable here." };
    if (busy) return { error: "Finish choosing a file first." };
    busy = true;
    try {
      if (action === "open") {
        const result = await dialog.showOpenDialog(win, {
          title: "Open a chat file",
          properties: ["openFile"],
          filters,
        });
        if (result.canceled || !trusted(event)) return { value: null };
        return { value: await readChat(result.filePaths[0]) };
      }
      if (action !== "save") throw new Error("Choose another file action.");
      const encoded = encodeHandoff(copy);
      const result = await dialog.showSaveDialog(win, {
        title: "Save a chat copy",
        buttonLabel: "Save copy",
        defaultPath: "Conversation.sylchat",
        filters,
      });
      if (result.canceled || !trusted(event)) return { value: null };
      await saveChat(result.filePath, encoded);
      return { value: true };
    } catch (e) {
      if (e.code === "EEXIST")
        return { error: "This name is taken. Save a new copy with another name." };
      if (e.code)
        return {
          error:
            action === "open"
              ? "Couldn’t read this file. Choose an accessible chat file."
              : "Couldn’t save the chat. Check the folder and try another name.",
        };
      return { error: e.message };
    } finally {
      busy = false;
    }
  });
}
