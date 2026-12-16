import { lstat } from "node:fs/promises";
import { createLocalFolders } from "../src/local-folders.mjs";

async function identify(path, root) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory()) throw new Error("Choose this folder again.");
  return { root, path, device: String(info.dev), inode: String(info.ino) };
}

export function projectAccess(saved = []) {
  const roots = new Map();
  const grants = new Map(saved.map((item) => [item.path, item]));

  async function verify(root, path) {
    const known = grants.get(path);
    if (!known || known.root !== root) throw new Error("Use Open folder to choose this project again.");
    const scope = roots.get(root) ?? (await createLocalFolders(root));
    const current = await identify(await scope.open(path), root);
    if (current.path !== path || current.device !== known.device || current.inode !== known.inode) {
      throw new Error("This project folder has changed. Use Open folder to choose it again.");
    }
    return path;
  }

  return {
    verify,
    remember(projects) {
      return projects.flatMap(({ path, root }) => {
        const grant = grants.get(path);
        return grant?.root === root ? [grant] : [];
      });
    },
    async choose(path) {
      const scope = await createLocalFolders(path);
      roots.set(scope.root, scope);
      return scope.root;
    },
    async perform(action, root, path, names) {
      if (action === "verify") return verify(root, path);
      const scope = roots.get(root);
      if (!scope) throw new Error("Choose a folder on this computer first.");
      if (action === "list") return scope.list(path);
      if (action !== "open" && action !== "create") throw new Error("Unknown folder action.");
      const project = action === "create" ? await scope.create(path, names) : await scope.open(path);
      const identity = await identify(project, root);
      grants.set(project, identity);
      return project;
    },
  };
}
