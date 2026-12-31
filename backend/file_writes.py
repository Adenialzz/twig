"""本地登记与编辑共用的文件写入；失败时原子回滚本次改动。"""
from contextlib import contextmanager
import fcntl
import os
from pathlib import Path
import tempfile


def _atomic_write_bytes(path: Path, data: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


@contextmanager
def wiki_write_lock(root: Path):
    lock_path = root / ".agent-wiki/.wiki.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+") as stream:
        fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def write_files(writes: dict[Path, str | None]):
    previous = {path: path.read_bytes() if path.exists() else None for path in writes}
    written = []
    try:
        for path, text in writes.items():
            if text is None:
                path.unlink()
            else:
                _atomic_write_bytes(path, text.encode("utf-8"))
            written.append(path)
    except OSError:
        for path in reversed(written):
            if previous[path] is None:
                path.unlink(missing_ok=True)
            else:
                _atomic_write_bytes(path, previous[path])
        raise
