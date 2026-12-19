"""Inspect one explicitly opened checkout. Stage only a confirmed, unchanged merge side."""
from contextlib import contextmanager
from hashlib import sha256
import json
import os
import re
import stat
import subprocess
import sys

sys.path.insert(0, os.path.dirname(__file__))
from change_files import (DIRECTORY, MAX_FILE, SKIP, check, components, folder, identity,
                          lookup, read_text, undo, version)


def digest(data):
    return sha256(data).hexdigest()


def fingerprint(value):
    return digest(json.dumps(value, sort_keys=True).encode())


def git(*args, optional=False, index=None, binary=False, remote=False):
    # No inherited repository, replacement objects, lazy fetch, hooks or shell.
    env = dict(PATH="/usr/bin:/bin", LC_ALL="C", GIT_CONFIG_GLOBAL="/dev/null",
               GIT_CONFIG_NOSYSTEM="1", GIT_ALLOW_PROTOCOL="", GIT_TERMINAL_PROMPT="0",
               GIT_OPTIONAL_LOCKS="0", GIT_NO_LAZY_FETCH="1", GIT_NO_REPLACE_OBJECTS="1")
    if remote:
        # Include the user's URL rewrites when checking the effective origin.
        for key in ("HOME", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"):
            env.pop(key, None)
            if key in os.environ:
                env[key] = os.environ[key]
    if index:
        env["GIT_INDEX_FILE"] = index
    command = ["/usr/bin/git", "--literal-pathspecs", "-c", "core.hooksPath=/dev/null",
               "-c", "core.fsmonitor=false", *args]
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env=env, timeout=8)
    if optional and result.returncode:
        return ""
    check(result.returncode == 0 and len(result.stdout) <= 8 * 1024 * 1024)
    return result.stdout if binary else result.stdout.decode().removesuffix("\n")


def read(parent, name, limit=2 * 1024 * 1024):
    fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=parent)
    try:
        info = os.fstat(fd)
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= limit and
              info.st_uid == os.geteuid())
        data = os.read(fd, info.st_size + 1)
        check(len(data) == info.st_size and version(info) == version(os.fstat(fd)))
        return data
    finally:
        os.close(fd)


@contextmanager
def directory(parent, name):
    fd = os.open(name, DIRECTORY, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def metadata(project):
    marker = os.stat(".git", dir_fd=project, follow_symlinks=False)
    check(stat.S_ISDIR(marker.st_mode) or stat.S_ISREG(marker.st_mode))
    check(git("rev-parse", "--show-toplevel") == os.getcwd())
    path = git("rev-parse", "--absolute-git-dir")
    common = git("rev-parse", "--path-format=absolute", "--git-common-dir")
    check(os.path.realpath(path) == path and os.path.realpath(common) == common)
    if stat.S_ISDIR(marker.st_mode):
        check(path == common == os.path.join(os.getcwd(), ".git"))
    else:
        # An arbitrary gitdir pointer must not give access to another repository.
        check(os.path.dirname(path) == os.path.join(common, "worktrees"))
        with directory(None, path) as linked:
            back = read(linked, "gitdir", 4096).decode().removesuffix("\n")
            check(os.path.normpath(os.path.join(path, back)) == os.path.join(os.getcwd(), ".git"))
    return path, common


def origin():
    fetch = git("remote", "get-url", "--all", "origin", remote=True, optional=True)
    push = git("remote", "get-url", "--push", "--all", "origin", remote=True, optional=True)
    match = re.fullmatch(r"(?:https://github\.com/|git@github\.com:|ssh://git@github\.com/)"
                         r"([a-zA-Z0-9][a-zA-Z0-9-]{0,38}/[\w.-]+?)(?:\.git)?/?", fetch, re.ASCII)
    name = match[1] if match and fetch == push and match[1].split("/")[1] not in (".", "..") else None
    return name, digest(fetch.encode()) if name else fingerprint([fetch, push])


def approved_run(common, local):
    """Validate repo-flow's local hash chain. Its records are not identity credentials."""
    with directory(None, common) as root, directory(root, "repo-flow") as runs, \
            directory(runs, digest(local["branch"].encode())) as branch:
        state = json.loads(read(branch, "current.json"))
        check(state["branch"] == local["branch"] and state["head"] == local["head"] and
              state["remote"] == local["remote"] and re.fullmatch("[a-f0-9]{32}", state["id"]) and
              state["phase"] in ("published", "ready_to_push", "awaiting_owner"))
        scope = {k: state[k] for k in ("head", "base", "target")}
        check(re.fullmatch("origin/[A-Za-z0-9_./-]+", scope["target"]) and
              git("rev-parse", "--verify", "refs/remotes/" + scope["target"] + "^{commit}") == scope["base"])
        with directory(root, "verify") as verify, directory(root, "conventions-v2") as records, \
                directory(records, fingerprint(scope)) as review:
            proof = read(verify, scope["head"] + ".json")
            record = read(review, "review.json")
            report = read(review, "report.md")
        data = json.loads(proof)
        item = json.loads(record)
        check(digest(record) == state["review"] and item["action"] == "record" and
              item["scope"] == scope and item["reviewer"] == "independent agent" and
              item["verdict"] == "approve" and item["report"] == digest(report) and
              re.findall(rb"^Verdict: (.+)$", report, re.MULTILINE) == [b"approve"] and
              re.search(rb"^Summary: \S", report, re.MULTILINE) and
              re.search(rb"^## Important\s+(?:- )?None\.?\s*(?=^## |\Z)", report, re.MULTILINE | re.I) and
              digest(proof) == state["proof"] == item["evidence"] and
              data["status"] == "passed" and data["run"] == state["id"] and
              all(data[k] == v for k, v in scope.items()) and
              isinstance(data["observations"], list) and any(data["observations"]) and
              isinstance(data["checks"], list) and
              all(type(c["exit"]) is int and c["exit"] == 0 and c["command"].strip() for c in data["checks"]) and
              {"check", "behavior"}.issubset({c.get("kind") for c in data["checks"]}))
        return {**scope, "record": state["review"], "checks": len(data["checks"])}


def merge_entries():
    result = {}
    for line in git("ls-files", "--unmerged", "-z").split("\0")[:-1]:
        info, path = line.split("\t", 1)
        mode, oid, stage = info.split()
        result.setdefault(path, {})[stage] = (mode, oid)
    return result


def working(grant, path):
    parts = components(path)
    with folder(grant, parts[:-1]) as (parent, parents):
        info = lookup(parent, parts[-1])
        check(info is not None)
        text = read_text(parent, parts[-1], info)
        return dict(path=path, after=text, version=version(info), parents=parents,
                    origin=[grant["root"], grant["path"], path])


def conflict(grant, path, entries, merge):
    check(merge and set(entries) in ({"1", "2", "3"}, {"2", "3"}))
    check(entries["2"][0] == entries["3"][0] and entries["2"][0] in ("100644", "100755"))
    current = working(grant, path)
    for stage in ("2", "3"):
        oid = entries[stage][1]
        check(int(git("cat-file", "-s", oid)) <= MAX_FILE)
        blob = git("cat-file", "blob", oid, binary=True)
        check(not re.search(rb"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", blob))
        current[stage] = blob.decode()
    return current


def committed_files(local):
    # Compare against a named, local ref only. Never fetch to populate the card.
    target = local.get("run", {}).get("target")
    ref = "refs/remotes/" + target if target else git(
        "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD", optional=True)
    refs = [ref] if ref else ["refs/remotes/origin/main", "refs/remotes/origin/master",
                               "refs/heads/main", "refs/heads/master"]
    for ref in refs:
        if not ref.startswith(("refs/remotes/origin/", "refs/heads/")):
            continue
        base = git("rev-parse", "--verify", ref + "^{commit}", optional=True)
        if not base:
            continue
        if base == local["head"]:
            return
        changes = git("diff", "--no-ext-diff", "--no-textconv", "--name-status", "-z",
                      "--no-renames", base + "..." + local["head"], "--", optional=True)
        values = changes.split("\0")[:-1]
        if values:
            return {"target": ref.split("/", 2)[2], "base": base, "total": len(values) // 2,
                    "files": [{"path": path, "state": state}
                              for state, path in zip(values[:200:2], values[1:200:2])]}
        return


def checkout(grant, gitdir, common):
    head = git("rev-parse", "--verify", "HEAD^{commit}", optional=True)
    ref = git("symbolic-ref", "--quiet", "HEAD", optional=True)
    branch = ref.removeprefix("refs/heads/") if ref.startswith("refs/heads/") else ""
    repository, remote = origin()
    changes = []
    entries = merge_entries()
    operations = [name for name in ("index.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge",
                  "rebase-apply", "sequencer", "BISECT_LOG") if os.path.lexists(os.path.join(gitdir, name))]
    merge = read(None, os.path.join(gitdir, "MERGE_HEAD"), 4096).decode() if operations == ["MERGE_HEAD"] else ""
    # A status refresh can otherwise run external clean filters on a modified file.
    filters = git("config", "--null", "--name-only", "--get-regexp", r"^filter\..*\.(clean|process)$", optional=True)
    extra = [arg for key in filters.split("\0")[:-1] for arg in
             ("-c", key + "=", "-c", key.rsplit(".", 1)[0] + ".required=false")]
    status = git(*extra, "status", "--porcelain=v1", "--no-renames", "-z",
                 "--untracked-files=all", "--ignore-submodules=dirty")
    rows = status.split("\0")[:-1]
    if entries:
        rows.sort(key=lambda row: row[3:] not in entries)
    for row in rows[:100]:
        path = row[3:]
        item = {"path": path, "state": row[:2], "conflict": path in entries}
        if item["conflict"] and len(entries) <= 20:
            try:
                file = conflict(grant, path, entries[path], merge)
                item.update(guard=fingerprint([file, merge, entries[path]]),
                            current=entries[path]["2"][1], incoming=entries[path]["3"][1])
            except SKIP:
                pass
        changes.append(item)
    local = dict(branch=branch, head=head, remote=remote, repository=repository,
                 changes=changes, total=len(rows), conflicts=len(entries), operations=operations,
                 metadata=identity(os.lstat(gitdir)), status=fingerprint([status, entries, merge]))
    if repository and branch and head:
        try:
            local["run"] = approved_run(common, local)
        except SKIP + (AttributeError,):
            pass
    if head:
        local["committed"] = committed_files(local)
    return local


def ensure_current(grant, gitdir, local):
    with folder(grant, []) as (project, _):
        check(metadata(project)[0] == gitdir and identity(os.lstat(gitdir)) == local["metadata"])
    check(git("rev-parse", "HEAD") == local["head"] and
          git("symbolic-ref", "HEAD") == "refs/heads/" + local["branch"] and
          origin()[1] == local["remote"])


def save(fd, name, content):
    handle = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd)
    with os.fdopen(handle, "wb") as out:
        out.write(content)
        out.flush()
        os.fsync(handle)


def confirmed_file(grant, meta, item):
    path = item["path"]
    entries = merge_entries()[path]
    merge = read(meta, "MERGE_HEAD", 4096).decode()
    file = conflict(grant, path, entries, merge)
    check(item["guard"] == fingerprint([file, merge, entries]))
    return file, merge, entries


def resolve(grant, gitdir, local, index, side):
    check(side in ("2", "3") and type(index) is int and 0 <= index < len(local["changes"]))
    item = local["changes"][index]
    path = item["path"]
    ensure_current(grant, gitdir, local)
    with directory(None, gitdir) as meta:
        # Own Git's lock through both comparison and publication. Build the new index
        # separately so no other staged paths change and a failed edit cannot stage.
        lock = os.open("index.lock", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=meta)
        recovery = None
        try:
            staged = read(meta, "index", 32 * 1024 * 1024)
            file, merge, entries = confirmed_file(grant, meta, item)
            os.fchmod(lock, os.stat("index", dir_fd=meta, follow_symlinks=False).st_mode & 0o777)
            mode, oid = entries[side]
            temp = "syl-recovery-" + os.urandom(12).hex()
            os.mkdir(temp, mode=0o700, dir_fd=meta)
            with directory(meta, temp) as stage:
                for name, text in (("working", file["after"]), ("current", file["2"]), ("incoming", file["3"])):
                    save(stage, name, text.encode())
                recovery = os.path.join(gitdir, temp)
                save(stage, "index", staged)
                pending = os.path.join(recovery, "index")
                git("update-index", "--add", "--cacheinfo", mode, oid, path, index=pending)
                check(git("ls-files", "--stage", "-z", "--", path, index=pending) == f"{mode} {oid} 0\t{path}\0")
                replacement = read(stage, "index", 32 * 1024 * 1024)
                os.unlink("index", dir_fd=stage)
                with os.fdopen(lock, "wb", closefd=False) as out:
                    out.write(replacement)
                    out.flush()
                    os.fsync(lock)
                ensure_current(grant, gitdir, local)
                check(read(meta, "MERGE_HEAD", 4096).decode() == merge)
                if file["after"] != file[side]:
                    result = undo(grant, {**file, "before": file[side], "mode": file["version"][3] & 0o777})
                    if result.get("error"):
                        return {"error": result["error"], "recovery": recovery}
                current = working(grant, path)
                check(current["after"] == file[side] and current["parents"] == file["parents"])
                ensure_current(grant, gitdir, local)
                check(read(meta, "index", 32 * 1024 * 1024) == staged and
                      read(meta, "MERGE_HEAD", 4096).decode() == merge and
                      os.path.samestat(os.fstat(lock), os.stat("index.lock", dir_fd=meta, follow_symlinks=False)))
                os.replace("index.lock", "index", src_dir_fd=meta, dst_dir_fd=meta)
                return {"resolved": path, "recovery": recovery}
        except SKIP + (subprocess.TimeoutExpired,):
            return {"error": "Resolution stopped. Check the working file and index before retrying.",
                    "recovery": recovery}
        finally:
            try:
                if os.path.samestat(os.fstat(lock), os.stat("index.lock", dir_fd=meta, follow_symlinks=False)):
                    os.unlink("index.lock", dir_fd=meta)
            except FileNotFoundError:
                pass
            os.close(lock)


def main():
    request = json.load(sys.stdin)
    grant = request["grant"]
    with folder(grant, []) as (project, _):
        os.fchdir(project)
        gitdir, common = metadata(project)
        local = checkout(grant, gitdir, common)
        if "expected" in request:
            if request["expected"] != local:
                return {"error": "The branch or file changed. Review the latest version before continuing."}
            if request.get("preview"):
                with directory(None, gitdir) as meta:
                    file, _, _ = confirmed_file(grant, meta, local["changes"][request["index"]])
                    return {"current": file["2"], "incoming": file["3"]}
            return resolve(grant, gitdir, local, request["index"], request["side"])
        return local


if __name__ == "__main__":
    try:
        print(json.dumps(main(), ensure_ascii=False))
    except FileExistsError:
        print(json.dumps({"error": "Git is busy. Finish the other operation and refresh."}))
    except (ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired):
        print(json.dumps({"error": "Open a local Git checkout at its top level, then refresh the review."}))
