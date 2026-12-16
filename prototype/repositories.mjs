import { spawnSync } from "node:child_process";

export function githubRepositories() {
  const { error, status, stdout } = spawnSync(
    "gh",
    [
      "api",
      "--hostname", "github.com",
      "--paginate",
      "user/repos?visibility=all&affiliation=owner,collaborator,organization_member&per_page=100&sort=updated",
      "--jq", ".[].full_name",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024 },
  );
  if (error || status !== 0) {
    throw new Error("Could not list repositories. Install gh and check gh auth status on github.com.");
  }

  const names = stdout.split(/\r?\n/).filter(Boolean);
  if (!names.length) throw new Error("No repositories are visible to gh on github.com.");
  if (names.some((name) => !/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(name))) {
    throw new Error("GitHub returned an invalid repository name.");
  }
  return [...new Set(names)];
}
