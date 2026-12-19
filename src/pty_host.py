"""Bridge a single controlling terminal to the desktop process."""
import errno
import fcntl
import os
import select
import signal
import struct
import subprocess
import sys
import termios

CONTROL, STATUS = 3, 4
CHUNK = 64 * 1024


def enter_project(path, device, inode):
    # Project grants use canonical paths. Pin each component, including the
    # leaf, so renaming or replacing an entry cannot redirect shell startup.
    os.chdir("/")
    for name in path.split("/"):
        if name:
            folder = os.open(name, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
            try:
                os.fchdir(folder)
            finally:
                os.close(folder)
    here = os.stat(".")
    if (here.st_dev, here.st_ino) != (int(device), int(inode)):
        raise OSError(errno.ESTALE, "Project changed")
    os.environ["PWD"] = os.getcwd()


def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def controlling_terminal():
    fcntl.ioctl(0, termios.TIOCSCTTY, 0)


def read_terminal(master):
    try:
        return os.read(master, CHUNK)
    except BlockingIOError:
        return None
    except OSError as error:
        if error.errno == errno.EIO:  # Linux reports EIO when the slave closes.
            return b""
        raise


def relay(shell, master, events):
    for fd in (master, 1):
        os.set_blocking(fd, False)
    incoming = outgoing = sizes = b""
    tail_limit = CHUNK
    eof = False
    while True:
        if shell.returncode is not None and not outgoing:
            # A background job may still have the slave open. Drain queued
            # bytes without waiting for that job to close its descriptors.
            outgoing = read_terminal(master) if tail_limit > 0 else None
            if not outgoing:
                return shell.returncode
            tail_limit -= len(outgoing)

        readers = [CONTROL, events]
        writers = []
        if outgoing:
            writers.append(1)
        elif not eof:
            readers.append(master)
        if incoming and not eof:
            writers.append(master)
        elif not eof:
            readers.append(0)
        readable, writable, _ = select.select(readers, writers, [])
        if CONTROL in readable:
            chunk = os.read(CONTROL, CHUNK)
            if not chunk:
                return None
            sizes += chunk
            end = len(sizes) // 4 * 4
            if end:
                resize(master, *struct.unpack("!HH", sizes[end-4:end]))
                sizes = sizes[end:]
        if events in readable:
            if any(sig != signal.SIGCHLD for sig in os.read(events, CHUNK)):
                return None
            shell.poll()
        if 0 in readable:
            incoming = os.read(0, CHUNK)
            if not incoming:
                return None
        if master in readable:
            outgoing = read_terminal(master)
            eof = outgoing == b""
        if 1 in writable:
            try:
                outgoing = outgoing[os.write(1, outgoing):]
            except BlockingIOError:
                pass
        if master in writable and not eof:
            try:
                incoming = incoming[os.write(master, incoming):]
            except BlockingIOError:
                pass


def stop(shell, master, events):
    if shell.poll() is not None:
        return
    # Job control puts a running pipeline in a group separate from the shell.
    try:
        foreground = os.tcgetpgrp(master)
        if foreground > 0 and foreground != shell.pid:
            os.killpg(foreground, signal.SIGKILL)
    except OSError:
        pass
    try:
        os.killpg(shell.pid, signal.SIGHUP)
        # With job control off, workers share the shell's group. Keep its
        # PID reserved until the group has stopped, even if the shell obeys HUP.
        select.select([events], [], [], 0.25)
        os.killpg(shell.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        # Darwin can report EPERM when only the unreaped shell remains.
        shell.kill()


def main(path, device, inode, cols, rows):
    try:
        enter_project(path, device, inode)
    except OSError:
        return 2
    events, wakeup = os.pipe()
    os.set_blocking(wakeup, False)
    signal.set_wakeup_fd(wakeup)
    for sig in (signal.SIGCHLD, signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(sig, lambda *_: None)

    master, slave = os.openpty()
    resize(slave, int(cols), int(rows))
    try:
        shell = subprocess.Popen(
            [os.environ["SHELL"], "-i"], start_new_session=True,
            preexec_fn=controlling_terminal, stdin=slave, stdout=slave, stderr=slave,
        )
    except (OSError, subprocess.SubprocessError):
        return 3
    os.close(slave)
    try:
        os.write(STATUS, b"R")
        code = relay(shell, master, events)
        if code is not None:
            os.write(STATUS, b"X")
            return code if code >= 0 else 128 - code
    finally:
        try:
            stop(shell, master, events)
        finally:
            # Darwin can wait for queued TTY output while closing the last
            # slave. Release the master before waiting for the shell to exit.
            os.close(master)
        shell.wait()


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
