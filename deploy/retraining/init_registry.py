"""Prepare only the dedicated, flat registry volume before either consumer starts."""

import os
import stat

REGISTRY = "/app/model_registry"
WRITER = 10002
READERS = 10003


def set_permissions(fd: int, mode: int) -> None:
    info = os.fstat(fd)
    if info.st_uid not in (0, WRITER):
        raise RuntimeError("Unexpected registry owner")
    if (info.st_uid, info.st_gid) != (WRITER, READERS):
        os.fchown(fd, WRITER, READERS)
    if stat.S_IMODE(info.st_mode) != mode:
        os.fchmod(fd, mode)


def main() -> None:
    if not os.path.ismount(REGISTRY):
        raise RuntimeError("Missing registry mount")
    root = os.open(REGISTRY, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        directory = os.fstat(root)
        if directory.st_uid not in (0, WRITER):
            raise RuntimeError("Unexpected registry owner")
        # Reject unexpected layouts before migration. Never recurse or follow links.
        entries = {}
        for name in os.listdir(root):
            info = os.stat(name, dir_fd=root, follow_symlinks=False)
            if not (
                (name in {"active.json", "active.json.tmp"} or name.endswith(".joblib"))
                and stat.S_ISREG(info.st_mode)
                and info.st_dev == directory.st_dev
                and info.st_nlink == 1
                and info.st_uid in (0, WRITER)
            ):
                raise RuntimeError("Unexpected registry entry")
            entries[name] = info

        for name, info in entries.items():
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=root)
            try:
                current = os.fstat(fd)
                if not os.path.samestat(info, current) or current.st_nlink != 1:
                    raise RuntimeError("Registry changed during initialization")
                set_permissions(fd, 0o640)
            finally:
                os.close(fd)
        set_permissions(root, 0o750)
    finally:
        os.close(root)


if __name__ == "__main__":
    main()
