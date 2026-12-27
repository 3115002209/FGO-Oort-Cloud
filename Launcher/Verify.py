"""Offline test using an isolated copy and a headless stand-in, never the application."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
STUB = r"""
import sys, os, json, time
args = sys.argv[1:]
data = {'args': args, 'cwd': os.getcwd(), 'runtime': os.path.basename(sys.executable),
        'flags': [sys.flags.isolated, sys.flags.no_site, sys.flags.dont_write_bytecode, sys.flags.utf8_mode]}
if '--self-test' in args:
    print(json.dumps(data, ensure_ascii=False))
    sys.stderr.buffer.write(b'diagnostic\n')
    sys.exit(17)
if '--mcp' in args:
    for line in sys.stdin.buffer:
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()
    sys.stderr.buffer.write(b'eof\n')
    sys.exit(0)
if '--headless-stub' in args:
    with open('instances', 'a', encoding='utf8') as f:
        print(json.dumps(data), file=f)
    for _ in range(150):
        if os.path.exists('finish'):
            break
        time.sleep(.05)
"""


def verify():
    with tempfile.TemporaryDirectory(dir=HERE, prefix="便携 路径 & ") as temp:
        app = Path(temp)
        exe = app / "FGO Oort Cloud.exe"
        shutil.copy2(ROOT / exe.name, exe)
        runtime = app / "runtime"
        runtime.mkdir()
        host = Path(sys.base_prefix)
        for item in ("python.exe", "pythonw.exe", "python312.dll", "python3.dll",
                     "vcruntime140.dll", "vcruntime140_1.dll"):
            if (host / item).is_file():
                shutil.copy2(host / item, runtime / item)
        # Use only the test interpreter's existing standard library.
        (runtime / "python312._pth").write_text(
            "\n".join(str(host / p) for p in ("Lib", "DLLs", "python312.zip")), encoding="utf8")
        run = dict(cwd=HERE, capture_output=True, timeout=10)
        result = subprocess.run([exe, "--self-test"], **run)
        assert result.returncode != 0 and not result.stdout and b'Start.py' in result.stderr, result
        (app / "Start.py").write_text(STUB, encoding="utf8")
        args = ["--self-test", "", '"quoted"', "FGO 奥尔特云", "a\tb", "A&B|C%TEMP%!",
                "trailing \\", 'a\\\\"xyz', "🗝️", "--", "two\nlines"]
        result = subprocess.run([exe, *args], input=b'', **run)
        assert result.returncode == 17 and result.stderr == b"diagnostic\n", result
        actual = json.loads(result.stdout)
        assert actual == dict(args=args, cwd=str(app), runtime="python.exe", flags=[1, 1, 1, 1]), actual

        jobs = []
        try:
            for _ in range(2):
                jobs.append(subprocess.Popen([exe, "--mcp"], cwd=HERE, stdin=subprocess.PIPE,
                                             stdout=subprocess.PIPE, stderr=subprocess.PIPE))
            for i, job in enumerate(jobs):
                msg = ('{"请求": %d}\r\n' % i).encode("utf8")
                job.stdin.write(msg)
                job.stdin.flush()
                # Ensure a reply arrives before EOF, as in an interactive MCP session.
                from concurrent.futures import ThreadPoolExecutor
                pool = ThreadPoolExecutor(max_workers=1)
                try:
                    assert pool.submit(job.stdout.readline).result(timeout=5) == msg
                finally:
                    pool.shutdown(wait=False)
            for job in jobs:
                block = b"\x00\x01\xfe" + b"x"*240000 + b"\r\n"
                out, err = job.communicate(block, timeout=10)
                assert job.returncode == 0 and out == block and err == b"eof\n", (job.returncode, len(out), err)
        finally:
            for job in jobs:
                if job.poll() is None:
                    job.kill()
                    job.wait()
        # The pythonw.exe test stub records the first call without drawing a window.
        first = subprocess.Popen([exe, "--headless-stub"], cwd=HERE)
        try:
            instances = app / "instances"
            for _ in range(100):
                if instances.is_file() and instances.stat().st_size:
                    break
                time.sleep(.04)
            assert instances.is_file(), "GUI stub did not start. Close other GUI copies before testing."
            other = subprocess.run([exe, "--headless-stub"], **run)
            assert other.returncode == 0 and first.poll() is None
        finally:
            (app / "finish").touch()
            first.wait(timeout=10)
        calls = instances.read_text(encoding="utf8").splitlines()
        assert len(calls) == 1, calls
        assert json.loads(calls[0]) == dict(args=["--headless-stub"], cwd=str(app),
                                            runtime="pythonw.exe", flags=[1, 1, 1, 1])
    print("PASS: portable paths, flags, quoting, errors, exit code, concurrent MCP pipes and GUI mutex")


if __name__ == "__main__":
    verify()
