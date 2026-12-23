"""Project browsing, bounded working-tree snapshots and guarded, single-file undo."""
import base64
from contextlib import contextmanager
import ctypes
from itertools import islice
import json
import os
import re
import stat
import sys
import time
import unicodedata

DIRECTORY = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
MAX_FILE = 256 * 1024
MAX_ENTRIES = 8192
MAX_DEPTH = 24
EXCLUDED = {
    "node_modules", "vendor", "vendors", "third_party", "deps", "build", "dist", "out",
    "target", "coverage", "deriveddata", "pods", "venv", "__pycache__", "cache",
    "credentials", "secrets", "auth.json", "token.json", "tokens.json", "package-lock.json",
    "pnpm-lock.yaml", "yarn.lock", "id_rsa", "id_dsa", "id_ed25519", "id_ecdsa",
}
SKIP = (OSError, ValueError, KeyError, TypeError)


class Changed(ValueError):
    pass


def check(condition):
    if not condition:
        raise Changed()


def key(name):
    return unicodedata.normalize("NFD", name.casefold())


def allowed(name):
    normalized = key(name)
    return (name and len(name.encode()) <= 255 and "\\" not in name and
            not any(unicodedata.category(c) in ("Cc", "Cf", "Zl", "Zp") for c in name) and
            normalized not in EXCLUDED and
            not normalized.startswith((".", "secrets.", "credentials.")) and
            not normalized.endswith((".pem", ".key", ".p12", ".pfx", ".min.js", ".map")))


def components(path):
    parts = path.split("/")
    check(len(path.encode()) <= 1024 and len(parts) <= MAX_DEPTH and all(map(allowed, parts)))
    return parts


def identity(info):
    return [str(info.st_dev), str(info.st_ino), getattr(info, "st_birthtime", None), info.st_mode]


def version(info):
    return identity(info) + [info.st_nlink, info.st_size, str(info.st_mtime_ns), str(info.st_ctime_ns)]


def lookup(parent, name):
    try:
        info = os.stat(name, dir_fd=parent, follow_symlinks=False)
    except FileNotFoundError:
        return None
    # A successful lookup can resolve an alias on case-insensitive filesystems.
    with os.scandir(parent) as scan:
        check(any(item.name == name for item in islice(scan, MAX_ENTRIES)))
    return info


@contextmanager
def folder(grant, names):
    root, path = grant["root"], grant["path"]
    for location in (root, path):
        check(location.encode() and os.path.isabs(location) and not location.startswith("//") and
              os.path.normpath(location) == location)
    check(os.path.commonpath([root, path]) == root)
    fd = os.open("/", DIRECTORY)
    try:
        for part in path.split("/")[1:]:
            if part:
                child = os.open(part, DIRECTORY, dir_fd=fd)
                os.close(fd)
                fd = child
        parents = [identity(os.fstat(fd))]
        check(parents[0][:2] == [grant["device"], grant["inode"]])
        for name in names:
            info = lookup(fd, name)
            check(info and stat.S_ISDIR(info.st_mode))
            child = os.open(name, DIRECTORY, dir_fd=fd)
            os.close(fd)
            fd = child
            current = identity(os.fstat(fd))
            check(current == identity(info) and current[0] == grant["device"])
            parents.append(current)
        yield fd, parents
    finally:
        os.close(fd)


def read_bytes(parent, name, info, limit):
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= limit and
          not info.st_mode & 0o7000 and info.st_uid == os.geteuid() and
          info.st_dev == os.fstat(parent).st_dev)
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        check(version(os.fstat(fd)) == version(info))
        data = os.read(fd, info.st_size + 1)
        check(len(data) == info.st_size and version(os.fstat(fd)) == version(info))
        check(version(os.stat(name, dir_fd=parent, follow_symlinks=False)) == version(info))
        return data
    finally:
        os.close(fd)


def read_text(parent, name, info):
    data = read_bytes(parent, name, info, MAX_FILE)
    check(not re.search(rb"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", data))
    return data.decode("utf-8")


def list_folder(fd, device):
    entries = []
    with os.scandir(fd) as scan:
        for item in islice(scan, MAX_ENTRIES):
            try:
                if not allowed(item.name):
                    continue
                info = item.stat(follow_symlinks=False)
                directory = stat.S_ISDIR(info.st_mode)
                if str(info.st_dev) != device or not (directory or (
                        stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.geteuid())):
                    continue
                entries.append({"name": item.name, "directory": directory, "size": info.st_size})
            except SKIP:
                continue
        partial = next(scan, None) is not None
    entries.sort(key=lambda entry: (not entry["directory"], key(entry["name"])))
    return {"entries": entries, "partial": partial}


def view_file(fd, name):
    info = lookup(fd, name)
    check(info and stat.S_ISREG(info.st_mode))
    ext = os.path.splitext(name)[1].lower()
    images = {".png": ("png", b"\x89PNG\r\n\x1a\n"), ".jpg": ("jpeg", b"\xff\xd8\xff"),
              ".jpeg": ("jpeg", b"\xff\xd8\xff"), ".gif": ("gif", b"GIF8"), ".webp": ("webp", b"RIFF")}
    if ext in images:
        mime, signature = images[ext]
        data = read_bytes(fd, name, info, 4 * 1024 * 1024)
        check(data.startswith(signature) and (mime != "webp" or data[8:12] == b"WEBP"))
        return {"image": "data:image/" + mime + ";base64," + base64.b64encode(data).decode("ascii")}
    return {"contents": read_text(fd, name, info)}


def browse(grant, path, directory):
    parts = [] if directory and path == "" else components(path)
    names = parts if directory else parts[:-1]
    with folder(grant, names) as (fd, parents):
        result = list_folder(fd, grant["device"]) if directory else view_file(fd, parts[-1])
        with folder(grant, names) as (_, current):
            check(parents == current)
        return result


class Snapshot:
    def __init__(self):
        self.remaining = 8 * 1024 * 1024
        self.entries = MAX_ENTRIES
        self.until = time.monotonic() + 1.5

    def scan(self, folder_fd, depth=0):
        info = os.fstat(folder_fd)
        names = {}
        complete = False
        invalid = False
        with os.scandir(folder_fd) as scan:
            for item in scan:
                if not self.entries or time.monotonic() >= self.until:
                    break
                self.entries -= 1
                try:
                    item.name.encode()
                except UnicodeEncodeError:
                    invalid = True
                    continue
                names[item.name] = None
            else:
                complete = not invalid
        # Record even unreadable or skipped entries so they can never look newly added.
        for name in sorted(names, key=lambda n: (n not in ("src", "lib", "app", "apps"), n)):
            if self.remaining <= 0 or time.monotonic() >= self.until:
                break
            if not allowed(name):
                continue
            try:
                entry = os.stat(name, dir_fd=folder_fd, follow_symlinks=False)
                if entry.st_dev != info.st_dev:
                    continue
                if stat.S_ISDIR(entry.st_mode) and depth + 1 < MAX_DEPTH:
                    child = os.open(name, DIRECTORY, dir_fd=folder_fd)
                    try:
                        check(identity(os.fstat(child)) == identity(entry))
                        names[name] = self.scan(child, depth + 1)
                    finally:
                        os.close(child)
                elif stat.S_ISREG(entry.st_mode) and entry.st_size <= min(MAX_FILE, self.remaining):
                    self.remaining -= entry.st_size
                    names[name] = [read_text(folder_fd, name, entry), stat.S_IMODE(entry.st_mode)]
            except SKIP:
                continue
        return {"id": identity(info), "names": names,
                "complete": complete and info.st_ctime_ns == os.fstat(folder_fd).st_ctime_ns}


def prior(tree, parts, parents):
    for part, expected in zip(parts, parents):
        check(isinstance(tree, dict) and tree["id"] == expected)
        names = tree["names"]
        if part not in names:
            check(tree["complete"] and all(key(part) != key(name) for name in names))
            return None, None
        tree = names[part]
        check(tree is not None)
    check(isinstance(tree, list))
    return tree


def changes(grant, paths, snapshot):
    check(grant == snapshot["grant"])
    files = []
    partial = False
    remaining = 2 * 1024 * 1024
    for path in paths:
        try:
            parts = components(path)
            with folder(grant, parts[:-1]) as (fd, parents):
                before, mode = prior(snapshot["tree"], parts, parents)
                info = lookup(fd, parts[-1])
                after = read_text(fd, parts[-1], info) if info else None
                if before == after:
                    continue
                size = sum(len(text.encode()) for text in (before, after) if text is not None)
                check(size <= remaining)
                remaining -= size
                files.append({"path": path, "before": before, "after": after, "mode": mode,
                              "origin": [grant["root"], grant["path"], path],
                              "parents": parents, "version": version(info) if info else None})
        except SKIP:
            partial = True
    return {"files": files, "partial": partial}


def move(source, name, destination, target):
    # Neither publishing nor rolling a conflict back may overwrite a newer entry.
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename, exclusive = libc.renameatx_np, 4  # RENAME_EXCL
    else:
        rename, exclusive = libc.renameat2, 1  # RENAME_NOREPLACE
    if rename(source, os.fsencode(name), destination, os.fsencode(target), exclusive):
        raise OSError(ctypes.get_errno(), "Cannot move file")


def undo(grant, file):
    parts = components(file["path"])
    name = parts[-1]
    before, after = file["before"], file["after"]
    check(file["origin"] == [grant["root"], grant["path"], file["path"]])
    check(before != after)
    with folder(grant, parts[:-1]) as (fd, parents):
        check(parents == file["parents"])
        info = lookup(fd, name)
        check((version(info) if info else None) == file["version"])
        check((read_text(fd, name, info) if info else None) == after)

        temp = ".syl-undo-" + os.urandom(12).hex()
        os.mkdir(temp, mode=0o700, dir_fd=fd)
        stage = os.open(temp, DIRECTORY, dir_fd=fd)
        moved = False
        staged = published = None
        try:
            if before is not None:
                check(0 <= file["mode"] <= 0o777 and len(before.encode()) <= MAX_FILE)
                restored = os.open("restore", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=stage)
                with os.fdopen(restored, "wb") as output:
                    staged = os.fstat(restored)
                    output.write(before.encode())
                    output.flush()
                    os.fchmod(restored, file["mode"])
                    os.fsync(restored)
                    staged = os.fstat(restored)
            with folder(grant, parts[:-1]) as (_, current):
                check(current == parents)
            if after is not None:
                check(version(os.stat(name, dir_fd=fd, follow_symlinks=False)) == file["version"])
                move(fd, name, stage, "current")
                moved = True
                saved = os.stat("current", dir_fd=stage, follow_symlinks=False)
                # Renaming changes ctime. Verify the moved entry itself before discarding anything.
                check(version(saved)[:-1] == file["version"][:-1])
                check(read_text(stage, "current", saved) == after)
                with folder(grant, parts[:-1]) as (_, current):
                    check(current == parents)
            if staged:
                check(version(os.stat("restore", dir_fd=stage, follow_symlinks=False)) == version(staged))
                move(stage, "restore", fd, name)
                published, staged = staged, None
                candidate = lookup(fd, name)
                check(candidate and version(candidate)[:-1] == version(published)[:-1])
            else:
                check(lookup(fd, name) is None)
            # An open directory descriptor follows a folder even if it moves
            # outside the grant during publication. Keep the original until this check.
            with folder(grant, parts[:-1]) as (_, current):
                check(current == parents)
            if moved:
                check(version(os.stat("current", dir_fd=stage, follow_symlinks=False)) == version(saved))
                os.unlink("current", dir_fd=stage)
        except SKIP:
            if published:
                try:
                    candidate = lookup(fd, name)
                    check(candidate and version(candidate)[:-1] == version(published)[:-1])
                    check(read_text(fd, name, candidate) == before)
                    move(fd, name, stage, "restore")
                    recovered = os.stat("restore", dir_fd=stage, follow_symlinks=False)
                    check(version(recovered)[:-1] == version(candidate)[:-1])
                    check(read_text(stage, "restore", recovered) == before)
                    staged = recovered
                except SKIP:
                    return {"error": "Undo stopped because the file or folder moved. Check the file and " +
                                     temp + " in the original folder before continuing."}
            if moved:
                try:
                    move(stage, "current", fd, name)
                except OSError:
                    return {"error": "Undo stopped because the file changed. Check the file and " +
                                     temp + "/current beside it."}
            raise
        finally:
            try:
                if staged and version(staged) == version(os.stat("restore", dir_fd=stage, follow_symlinks=False)):
                    os.unlink("restore", dir_fd=stage)
                if os.path.samestat(os.fstat(stage), os.stat(temp, dir_fd=fd, follow_symlinks=False)):
                    os.rmdir(temp, dir_fd=fd)
            except OSError:
                pass  # Never remove a nonempty recovery folder.
            os.close(stage)
    return {}


def main():
    action = sys.argv[1]
    request = json.loads(sys.stdin.buffer.readline())
    grant = request["grant"]
    if action == "browse":
        return browse(grant, request["path"], request["directory"])
    if action == "preview":
        parts = components(request["path"])
        with folder(grant, parts[:-1]) as (fd, parents):
            info = lookup(fd, parts[-1])
            check(info)
            contents = read_text(fd, parts[-1], info)
            with folder(grant, parts[:-1]) as (_, current):
                check(parents == current)
            return {"contents": contents}
    if action == "capture":
        with folder(grant, []) as (fd, _):
            return {"grant": grant, "tree": Snapshot().scan(fd)}
    if action == "changes":
        return changes(grant, request["paths"], json.load(sys.stdin.buffer))
    if action == "undo":
        try:
            return undo(grant, request["file"])
        except (Changed, FileNotFoundError, NotADirectoryError, FileExistsError):
            return {"error": "This file or its folder changed after the reply. Your newer changes are safe."}
        except SKIP:
            return {"error": "Cannot undo this edit. Check the file and folder permissions."}
    raise ValueError("Unknown operation")


if __name__ == "__main__":
    print(json.dumps(main(), ensure_ascii=False, separators=(",", ":")))
