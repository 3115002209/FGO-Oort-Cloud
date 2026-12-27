r"""FGO Oort Cloud offline care tests. Run from the installation directory:

    runtime\python.exe -I -S -B -X utf8 Care\check.py

Optionally set FGO_CARE_FIXTURES to a folder of original CN test images.
Without it, only tests requiring those private images are skipped.
"""
from pathlib import Path
import logging
import sys
import unittest


def main():
    folder = Path(__file__).resolve().parent
    root = folder.parent

    def offline(event, args):
        if event in {"subprocess.Popen", "socket.connect", "socket.bind", "os.startfile", "os.system"}:
            raise RuntimeError(f"离线自检禁止该操作 {event}")

    sys.addaudithook(offline)
    sys.path.insert(0, str(root))
    import engine
    engine.prepare()
    sys.path.insert(0, str(folder))
    # Expected failure paths exercise stopping. unittest reports real errors.
    logging.disable(logging.CRITICAL)
    suite = unittest.defaultTestLoader.discover(str(folder / "tests"))
    if not suite.countTestCases():
        raise RuntimeError("未发现养成测试")
    result = unittest.TextTestRunner(verbosity=1).run(suite)
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
