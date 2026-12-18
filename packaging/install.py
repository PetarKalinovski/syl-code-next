#!/usr/bin/env python3
"""Install or switch a checked Syl Code Next build for the current Fedora user."""

import argparse
from contextlib import ExitStack
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile


def check(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(path):
    hasher = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            hasher.update(block)
    return hasher.hexdigest()


def verify(folder):
    manifest = folder / "manifest.json"
    payload = folder / "app"
    check(not manifest.is_symlink() and not payload.is_symlink(), "Unexpected link in the build.")
    data = json.loads(manifest.read_bytes())
    revision = data["revision"]
    check(re.fullmatch(r"[a-f0-9]{40}", revision), "Invalid build ID.")
    records = data["files"]
    check("syl-code-next" in records and "syl.png" in records, "Incomplete build.")
    found = {}
    for path in payload.rglob("*"):
        mode = path.lstat().st_mode
        if stat.S_ISDIR(mode):
            continue
        check(stat.S_ISREG(mode) and not (mode & 0o6000), "Unexpected link or special file.")
        found[path.relative_to(payload).as_posix()] = [sha256(path), bool(mode & stat.S_IXUSR)]
    check(records == found and records["syl-code-next"][1], "Build contents changed. Download it again.")
    return revision


def remove_created(path, identity):
    try:
        if os.path.samestat(path.lstat(), identity):
            path.unlink()
    except FileNotFoundError:
        pass


def points_to(link):
    if not link.is_symlink():
        check(not link.exists(), "Unexpected file where a build link belongs.")
        return None
    value = os.readlink(link)
    check(re.fullmatch(r"builds/[a-f0-9]{40}", value), "Unrecognized build link.")
    return value


def install(source, home, rollback):
    check(home.is_absolute() and not re.search(r'[\x00-\x1f%"\\`$]', str(home)), "Unsupported home directory name.")
    local = home / ".local"
    root = local / "share/syl-code-next"
    launcher = local / "bin/syl-code-next"
    entry = local / "share/applications/syl-code-next.desktop"
    current, previous = root / "current", root / "previous"
    script = """#!/bin/sh
set -eu
unset ELECTRON_RUN_AS_NODE
exec "$HOME/.local/share/syl-code-next/current/app/syl-code-next" --class=syl-code-next "$@"
"""
    desktop = f"""[Desktop Entry]
Type=Application
Name=Syl Code Next
Exec="{launcher}"
Icon={current}/app/syl.png
Terminal=false
StartupWMClass=syl-code-next
Categories=Development;
"""
    for directory in (root, root / "builds", launcher.parent, entry.parent):
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        check(not directory.is_symlink(), "Unexpected installation directory link.")
    shortcuts = ((launcher, script, 0o755), (entry, desktop, 0o644))
    with tempfile.TemporaryDirectory(dir=root) as work, ExitStack() as undo:
        staging = Path(work)
        active = points_to(current)
        fallback = points_to(previous)
        if rollback:
            check(fallback and fallback != active, "No previous build is available.")
            target = fallback
        else:
            target = "builds/" + verify(source)
        destination = root / target
        check(not destination.is_symlink(), "Unexpected build directory link.")
        if not rollback and not destination.exists():
            staged = staging / "build"
            staged.mkdir()
            shutil.copytree(source / "app", staged / "app", symlinks=True)
            shutil.copyfile(source / "manifest.json", staged / "manifest.json")
            check(verify(staged) == destination.name, "Build changed during installation.")
            staged.rename(destination)
        else:
            check(verify(destination) == destination.name, "Unexpected installed build.")
        for path, content, mode in shortcuts:
            check(not path.is_symlink(), f"Unexpected link at {path}.")
            if path.exists():
                check(path.is_file(), f"Refusing to replace {path}.")
                with path.open("rb") as stream:
                    check(os.fstat(stream.fileno()).st_nlink == 1 and
                          stream.read(len(content.encode()) + 1) == content.encode(), f"Refusing to replace {path}.")
                    os.fchmod(stream.fileno(), mode)
            else:
                with path.open("x", encoding="utf-8") as stream:
                    undo.callback(remove_created, path, os.fstat(stream.fileno()))
                    stream.write(content)
                    os.fchmod(stream.fileno(), mode)
        if active != target:
            next_build = staging / "current"
            next_build.symlink_to(target)
            if active:
                # Reserve the rollback link before switching, even if the disk fills up.
                prior = staging / "prior"
                if fallback:
                    prior.symlink_to(fallback)
                new_previous = staging / "previous"
                new_previous.symlink_to(active)
                new_previous.replace(previous)
                if fallback:
                    undo.callback(prior.replace, previous)
                else:
                    undo.callback(previous.unlink)
            next_build.replace(current)
        undo.pop_all()
    print(f"Syl Code Next {destination.name[:12]} selected. Reopen the app to use it.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rollback", action="store_true", help="Select the previously installed build.")
    options = parser.parse_args()
    try:
        home = Path.home()
        root = home / ".local/share/syl-code-next"
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        lock = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            install(Path(__file__).resolve().parent, home, options.rollback)
        finally:
            os.close(lock)
    except (OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"Could not change Syl Code Next. {error}")
