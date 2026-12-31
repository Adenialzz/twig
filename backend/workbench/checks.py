"""仅对本轮修改的 Wiki 检查结构，不将已有工作区差异归给本轮。"""
import hashlib
import os
import subprocess
import sys


class WikiChecks:
    def __init__(self, root, program):
        self.program = program
        self.root = root
        self._hash_cache = {}

    def content_hashes(self):
        result = {}
        new_cache = {}
        old_cache = self._hash_cache
        for folder in ("wiki", "source"):
            base = self.root / folder
            if not base.exists():
                continue
            for path in base.rglob("*"):
                if not path.is_file() or path.is_symlink() or path.is_relative_to(self.root / "wiki/summaries"):
                    continue
                if path.name.startswith(".") and path.name.endswith(".tmp"):
                    continue
                rel = path.relative_to(self.root).as_posix()
                if rel == "wiki/annotations.json":
                    continue
                try:
                    st = path.stat()
                    meta = (st.st_mtime_ns, st.st_size)
                    cached = old_cache.get(rel)
                    digest = cached[1] if cached and cached[0] == meta else hashlib.sha256(path.read_bytes()).hexdigest()
                except FileNotFoundError:
                    continue
                result[rel] = digest
                new_cache[rel] = (meta, digest)
        self._hash_cache = new_cache
        return result

    @staticmethod
    def diff(before, after):
        lines = []
        for path in sorted(before.keys() | after.keys()):
            if before.get(path) != after.get(path):
                kind = "新增" if path not in before else "删除" if path not in after else "修改"
                lines.append(f"{kind}  {path}")
        return "\n".join(lines)

    def check_structure(self):
        result = subprocess.run([sys.executable, "scripts/lint.py"], cwd=self.program,
                                env={**os.environ, "AGENTIC_WIKI_HOME": str(self.root)},
                                capture_output=True, text=True, timeout=60)
        return {"ok": result.returncode == 0, "exit_code": result.returncode, "output": result.stdout + result.stderr}
