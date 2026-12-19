import { listRepositories } from "../src/git-clone.mjs";

export async function githubRepositories() {
  const names = await listRepositories();
  if (!names.length) throw new Error("No repositories are visible to gh on github.com.");
  return names;
}
