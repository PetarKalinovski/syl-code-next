import { isUtf8 } from "node:buffer";
import fs from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { folderName } from "./projects.mjs";

function absolute(path) {
  if (
    typeof path !== "string" ||
    !path.isWellFormed() ||
    !isAbsolute(path) ||
    path.includes("\0") ||
    path.split("/").includes("..")
  ) {
    throw new Error("Choose a folder inside the selected location.");
  }
  return resolve(path);
}

function accessError(error) {
  switch (error.code) {
    case "EEXIST":
      throw new Error("A file or folder already exists with that name. Choose another name.");
    case "ENOENT":
    case "ENOTDIR":
      throw new Error("This folder is no longer available. Choose a folder again.");
    case "EACCES":
    case "EPERM":
    case "EROFS":
      throw new Error("You don’t have permission to use this folder. Choose another folder.");
    case "ENAMETOOLONG":
      throw new Error("This folder path is too long. Choose a shorter path.");
    default:
      throw new Error("Couldn’t access this folder. Check its location and permissions.");
  }
}

async function directory(path) {
  const info = await fs.lstat(path, { bigint: true }).catch(accessError);
  if (info.isSymbolicLink()) throw new Error("Choose a folder instead of a symbolic link.");
  if (!info.isDirectory()) throw new Error("Choose a folder instead of a file.");
  return info;
}

export async function createLocalFolders(selectedAbsolutePath) {
  const selected = absolute(selectedAbsolutePath);
  const original = await directory(selected);
  // System ancestors such as /tmp on macOS may be links. The selected folder itself may not.
  const root = await fs.realpath(selected).catch(accessError);

  function childPath(target) {
    const child = relative(root, target);
    if (child === ".." || child.startsWith("../")) {
      throw new Error("Choose a folder inside the selected location.");
    }
    return child;
  }

  async function open(path) {
    const target = absolute(path);
    const child = childPath(target);
    const current = await directory(root);
    if (current.dev !== original.dev || current.ino !== original.ino) {
      throw new Error("The selected folder has changed. Choose it again.");
    }
    if (!child) return root;
    let parent = root;
    for (const name of child.split("/")) {
      parent = join(parent, name);
      await directory(parent);
    }
    const canonical = await fs.realpath(target).catch(accessError);
    childPath(canonical);
    return canonical;
  }

  async function list(path) {
    const parent = await open(path);
    const children = await fs
      .readdir(parent, { withFileTypes: true, encoding: "buffer" })
      .catch(accessError);
    await open(parent);
    return children
      .filter((entry) => entry.isDirectory() && isUtf8(entry.name))
      .map((entry) => join(parent, entry.name.toString()))
      .sort();
  }

  async function create(existingParent, names) {
    const parent = absolute(existingParent);
    if (!Array.isArray(names) || !names.length) throw new Error("Enter a folder name.");
    const chain = [];
    const limit = process.platform === "darwin" ? 1024 : 4096;
    let bytes = parent === "/" ? 0 : Buffer.byteLength(parent);
    for (const value of names) {
      const name = folderName(value);
      if (!name || !name.isWellFormed()) {
        throw new Error("Use one folder name up to 80 characters. Avoid paths, . and .. or No project.");
      }
      bytes += 1 + Buffer.byteLength(name);
      if (bytes >= limit) {
        throw new Error("This folder path is too long. Choose a shorter path.");
      }
      chain.push(name);
    }

    let current = await open(parent);
    let created = false;
    try {
      for (const name of chain) {
        const target = join(current, name);
        await fs.mkdir(target).catch(accessError);
        created = true;
        current = await open(target);
      }
    } catch (error) {
      if (!created) throw error;
      throw new Error(`${error.message} Some folders were created and left in place.`);
    }
    return current;
  }

  await open(root);
  return { root, list, open, create };
}
