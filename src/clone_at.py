"""Clone privately under a pinned directory and publish without replacing an entry."""
import ctypes
import errno
import os
import shutil
import signal
import subprocess
import sys

sys.path.insert(0, os.path.dirname(__file__))
from mkdir_at import FLAGS, open_parent

cancelled = False
worker = None


def cancel(*_):
    global cancelled
    cancelled = True
    if worker is not None and worker.returncode is None:
        try:
            os.killpg(worker.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def checkout(remote):
    global worker
    args = ["git", "-c", "core.hooksPath=/dev/null"]
    github_name = not remote.startswith(("https://", "git@"))
    if github_name:
        remote = "https://github.com/" + remote
    if remote.startswith("https://github.com/") and shutil.which("gh"):
        # A saved Git login can take precedence over the gh account that listed
        # the repository. Explicit URLs keep the user's normal Git helpers.
        if github_name:
            args.extend(["-c", "credential.https://github.com.helper="])
        args.extend(["-c", "credential.https://github.com.helper=!gh auth git-credential"])
    args.extend(["clone", "--", remote, "work"])
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="Never",
               GIT_ASKPASS="/usr/bin/false", SSH_ASKPASS="/usr/bin/false",
               GIT_SSH_COMMAND="ssh -oBatchMode=yes -oStrictHostKeyChecking=yes",
               GIT_CEILING_DIRECTORIES=os.path.dirname(os.getcwd()))
    for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"):
        env.pop(key, None)
    try:
        worker = subprocess.Popen(args, env=env, start_new_session=True, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except FileNotFoundError:
        return "NO_GIT"
    if cancelled:
        cancel()
    status = worker.wait()
    if cancelled:
        return "CANCELLED"
    return "GIT_FAILED" if status else "OK"


def publish(stage, parent, name):
    # POSIX rename can silently replace an empty directory. Both platforms offer
    # an exclusive variant that tests for a conflict in the rename itself.
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin":
        rename, exclusive = libc.renameatx_np, 4  # RENAME_EXCL
    else:
        rename, exclusive = libc.renameat2, 1  # RENAME_NOREPLACE
    if rename(stage, b"work", parent, os.fsencode(name), exclusive):
        raise OSError(ctypes.get_errno(), "Cannot publish clone")


def clone_at(remote, root, device, inode, parts):
    with open_parent(root, device, inode, parts) as parent:
        name = parts[-1]
        try:
            os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            return "EEXIST"

        temp = ".syl-clone-" + os.urandom(16).hex()
        os.mkdir(temp, mode=0o700, dir_fd=parent)
        stage = os.open(temp, FLAGS, dir_fd=parent)
        try:
            os.fchdir(stage)
            code = checkout(remote)
            if code != "OK":
                return code
            with open_parent(root, device, inode, parts) as current:
                if not os.path.samestat(os.fstat(parent), os.fstat(current)):
                    return "ESTALE"
                if cancelled:
                    return "CANCELLED"
                publish(stage, parent, name)
            return "OK"
        finally:
            if os.path.lexists("work"):
                shutil.rmtree("work")
            if os.path.samestat(os.fstat(stage), os.stat(temp, dir_fd=parent, follow_symlinks=False)):
                os.rmdir(temp, dir_fd=parent)
            os.close(stage)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, cancel)
    remote, root, device, inode, *parts = sys.argv[1:]
    try:
        print(clone_at(remote, root, int(device), int(inode), parts))
    except OSError as error:
        print(errno.errorcode.get(error.errno, "EIO"))
