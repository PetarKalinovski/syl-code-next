import { lstat } from "node:fs/promises";
import { cloneRepository } from "../src/git-clone.mjs";
import { createLocalFolders } from "../src/local-folders.mjs";

async function identify(path, root) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory()) throw new Error("Choose this folder again.");
  return { root, path, device: String(info.dev), inode: String(info.ino) };
}

export function projectAccess(saved = []) {
  const roots = new Map();
  const grants = new Map(saved.map((item) => [item.path, item]));

  async function verifyGrant(root, path) {
    const known = grants.get(path);
    if (!known || known.root !== root) throw new Error("Use Open folder to choose this project again.");
    const scope = roots.get(root) ?? (await createLocalFolders(root));
    const current = await identify(await scope.open(path), root);
    if (current.path !== path || current.device !== known.device || current.inode !== known.inode) {
      throw new Error("This project folder has changed. Use Open folder to choose it again.");
    }
    return known;
  }

  async function verify(root, path) {
    return (await verifyGrant(root, path)).path;
  }

  return {
    verify,
    verifyGrant,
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
      let project;
      if (action === "open") project = await scope.open(path);
      else if (action === "create") project = await scope.create(path, names);
      else if (action === "clone") {
        const { repository, name, signal } = names ?? {};
        project = await cloneRepository({ repository, parent: path, name, signal }, scope);
      } else throw new Error("Unknown folder action.");
      const identity = await identify(project, root);
      grants.set(project, identity);
      return project;
    },
  };
}
