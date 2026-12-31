"""一起运行本地后端和 Vite，任一退出时停止另一进程组。"""

import os
import signal
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def stop(signum, frame):
    raise SystemExit(128 + signum)


def main():
    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)
    processes = []
    try:
        for command in ([sys.executable, "-m", "backend.server"],
                        ["npm", "--prefix", "web", "run", "dev"]):
            processes.append(subprocess.Popen(command, cwd=ROOT, start_new_session=True))
        while True:
            for process in processes:
                code = process.poll()
                if code is not None:
                    return code if code >= 0 else 128 - code
            time.sleep(0.2)
    finally:
        for process in processes:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        for process in processes:
            process.wait()


if __name__ == "__main__":
    sys.exit(main())
