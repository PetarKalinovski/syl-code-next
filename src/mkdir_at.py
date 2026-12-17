"""Create one directory relative to an opened parent without following links."""
from contextlib import contextmanager
import errno
import os
import sys

FLAGS = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY


@contextmanager
def open_parent(root, device, inode, parts):
    if not parts or any(name in ("", ".", "..") or "/" in name for name in parts):
        raise OSError(errno.EINVAL, "Invalid path component")
    parent = os.open(root, FLAGS)
    try:
        identity = os.fstat(parent)
        if (identity.st_dev, identity.st_ino) != (device, inode):
            raise OSError(errno.ESTALE, "The chosen folder changed")
        for part in parts[:-1]:
            child = os.open(part, FLAGS, dir_fd=parent)
            os.close(parent)
            parent = child
        yield parent
    finally:
        os.close(parent)


def mkdir_at(root, device, inode, parts):
    with open_parent(root, device, inode, parts) as parent:
        os.mkdir(parts[-1], dir_fd=parent)


if __name__ == "__main__":
    root, device, inode, *parts = sys.argv[1:]
    try:
        mkdir_at(root, int(device), int(inode), parts)
    except OSError as error:
        print(errno.errorcode.get(error.errno, "EIO"))
    else:
        print("OK")
