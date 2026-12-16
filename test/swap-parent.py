"""Move the parent at the last possible moment, just before the mkdir syscall."""
import os
import runpy
import sys
from pathlib import Path
from unittest.mock import patch

mkdir_at = runpy.run_path(str(Path(__file__).resolve().parents[1] / "src" / "mkdir_at.py"))["mkdir_at"]
root, outside = sys.argv[1:]
identity = os.stat(root)
mkdir = os.mkdir


def replace_then_create(*args, **kwargs):
    parent = os.path.join(root, "Parent")
    os.rename(parent, os.path.join(root, "Moved"))
    os.symlink(outside, parent)
    mkdir(*args, **kwargs)


with patch.object(os, "mkdir", replace_then_create):
    mkdir_at(root, identity.st_dev, identity.st_ino, ["Parent", "New"])
