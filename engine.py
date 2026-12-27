"""Load the existing WitchGO 0.5.3 module archive from this local installation."""
from __future__ import annotations


from importlib import util
from importlib.machinery import ModuleSpec
from importlib.abc import Loader, MetaPathFinder
from importlib.machinery import SourcelessFileLoader
from importlib.resources.readers import FileReader
import marshal
import os
from pathlib import Path
import re
import struct
import sys
from types import CodeType
import zlib

ROOT = Path(__file__).resolve().parent
PROJECT = Path(__file__).resolve().parent
VERSION = "0.5.3"
TITLE = "FGO: Oort Cloud"
_DLLS = []

# In the pinned 0.5.3 engine these captions, tray tooltips and AI help texts
# are literals, without a translation hook. Adapt only presentation modules,
# before formatting with any user data. Keep paths, named events, update
# checks, service keys and HTTP header names identical to the original.
_CAPTION_MODULES = frozenset("witchalice_app." + name for name in (
    "__main__", "ball", "tray", "popup", "window_shot", "tasks_api",
    "agent", "agent_setup", "agent_schema", "agent_guide", "agent_tools",
    "team_import", "team_picture", "quests", "resources",
))
_OLD_CAPTION = re.compile(r"(?<![/\\\w-])WitchGO(?![/\\\w-])")


def _captions(code: CodeType) -> CodeType:
    consts = tuple(_captions(item) if isinstance(item, CodeType) else
                   _OLD_CAPTION.sub(TITLE, item) if isinstance(item, str) else item
                   for item in code.co_consts)
    return code if consts == code.co_consts else code.replace(co_consts=consts)


class Bundle(MetaPathFinder, Loader):
    """Expose modules in memory with ordinary on-disk package resource paths."""

    def __init__(self, root: Path):
        self.internal = root / "_internal"
        self.pyz = (self.internal / "engine.pyz").read_bytes()
        self.end, = struct.unpack_from("!I", self.pyz, 8)
        if not 12 <= self.end < len(self.pyz):
            raise RuntimeError("Invalid module table")
        self.table = dict(marshal.loads(self.pyz[self.end:]))
        if VERSION not in self.get_code("witchalice").co_consts:
            raise RuntimeError("Only the installed WitchGO 0.5.3 is supported")

    def find_spec(self, fullname, path=None, target=None):
        if fullname.partition(".")[0] in sys.stdlib_module_names:
            return None
        entry = self.table.get(fullname)
        # PyInstaller records PEP 420 namespace packages separately.
        if entry and entry[0] == 3:
            spec = ModuleSpec(fullname, None, is_package=True)
            spec.submodule_search_locations = [str(self.internal.joinpath(*fullname.split(".")))]
            return spec
        if not entry or entry[0] not in (0, 1):
            return None
        return util.spec_from_file_location(
            fullname, self.get_filename(fullname), loader=self,
            submodule_search_locations=[] if entry[0] == 1 else None,
        )

    def is_package(self, fullname):
        return self.table[fullname][0] == 1

    def get_filename(self, fullname):
        path = self.internal.joinpath(*fullname.split("."))
        if self.is_package(fullname):
            path = path / "__init__"
        return str(path.with_suffix(".pyc"))

    def get_code(self, fullname):
        kind, offset, n = self.table[fullname]
        if kind not in (0, 1) or not (12 <= offset < offset + n <= self.end):
            raise ImportError(fullname)
        code = marshal.loads(zlib.decompress(self.pyz[offset:offset+n]))
        if not isinstance(code, CodeType):
            raise ImportError(fullname)
        return code

    def exec_module(self, module):
        code = self.get_code(module.__name__)
        if module.__name__ in _CAPTION_MODULES:
            code = _captions(code)
        exec(code, module.__dict__)

    def get_source(self, fullname):
        return None

    def get_data(self, path):
        return Path(path).read_bytes()

    def get_resource_reader(self, fullname):
        if not self.is_package(fullname):
            return None
        return FileReader(SourcelessFileLoader(fullname, self.get_filename(fullname)))


def prepare(root: Path = ROOT) -> Bundle:
    if sys.implementation.name != "cpython" or sys.version_info[:2] != (3, 12) or sys.maxsize < 2**32:
        raise RuntimeError("This bundle requires 64-bit CPython 3.12")
    root = Path(root).resolve(strict=True)
    bundle = Bundle(root)
    internal = bundle.internal
    for path in (internal, internal / "numpy.libs", internal / "cv2"):
        if path.is_dir():
            _DLLS.append(os.add_dll_directory(str(path)))
    sys.dont_write_bytecode = True
    sys._MEIPASS = str(internal)
    sys.frozen = True
    sys.path[:0] = [str(PROJECT), str(internal)]
    sys.meta_path.insert(0, bundle)
    return bundle
