"""Storage of signed checkpoints outside the server: append only, mode 600, atomic."""

from __future__ import annotations

import os
import re
import tempfile

from . import codec

_POINT_NAME = re.compile(r"ponto-\d{16}-\d{8}T\d{9}Z(?:-\d+)?\.json", re.ASCII)


def list_points(folder: str) -> list[str]:
    return sorted(os.path.join(folder, name) for name in os.listdir(folder) if _POINT_NAME.fullmatch(name))


def point_name(sequence: int, created_at_utc: str, attempt: int = 0) -> str:
    stamp = re.sub(r"[-:.]", "", created_at_utc)
    suffix = f"-{attempt}" if attempt else ""
    return f"ponto-{sequence:016d}-{stamp}{suffix}.json"


def write_new_file(folder: str, name: str, data: bytes) -> str:
    """Create `name` with `data` without ever overwriting; raises FileExistsError."""
    final = os.path.join(folder, name)
    descriptor, temporary = tempfile.mkstemp(prefix=".tmp-", dir=folder)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        try:
            os.link(temporary, final)
        except FileExistsError:
            raise
        except OSError:
            # filesystems without hard links (pen drives); callers hold the folder lock
            if os.path.lexists(final):
                raise FileExistsError(final) from None
            os.rename(temporary, final)
    finally:
        if os.path.lexists(temporary):
            os.unlink(temporary)
    directory = os.open(folder, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    return final


def store_point(folder: str, data: bytes, sequence: int, created_at_utc: str) -> str:
    attempt = 0
    while True:
        try:
            return write_new_file(folder, point_name(sequence, created_at_utc, attempt), data)
        except FileExistsError:
            attempt += 1


def read_point(path: str) -> bytes:
    return codec.read_small_file(path, 16 * 1024)
