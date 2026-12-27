"""Prepare an offline Windows checkout. See Prepare-Local.md for usage."""
from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
ENGINE = "_internal/engine.pyz"
CARE = "Care/care-settings.json"
CAMPAIGN = "Campaign/medusa.npz"
CAMPAIGN_TEAM = "Campaign/枪柱α-剑美杜莎-双斯卡蒂.json"
SWITCHES = {"lanterns", "embers", "grails"}
EMPTY_DIRS = ("config", "teams", "runs", "captures")

# Pin the already-prepared module archive and two 0.5.3 resource markers.
# No original launcher is unpacked or executed.
PINS = {
    ENGINE: "cdf25d24a9ddb6bcfa63e8e3ea3d88ffd704f236f7234d4c6c0765859d597c08",
    "_internal/layouts/CH.json": "06f6946ae1dc4c42ae1f6919f362884f2c7db4b6ea2d97fc2e58276969da7438",
    "_internal/templates/screens.json": "c210581eb1eaf067f7fada753ad6947971f3bd37868bf55ec1df1a25c0ce7407",
}
REQUIRED = (
    "runtime/python.exe", "runtime/pythonw.exe", "runtime/python312.dll",
    "runtime/python3.dll", "runtime/Lib/os.py", "runtime/Lib/encodings/__init__.py",
    "runtime/DLLs/_ctypes.pyd", "runtime/DLLs/_socket.pyd",
    "_internal/adb/adb.exe", "_internal/cv2/cv2.pyd", "_internal/templates/CH.json",
    "_internal/webview/lib/Microsoft.Web.WebView2.Core.dll",
    "_internal/pythonnet/runtime/Python.Runtime.dll",
    "assets/data/servant_info_CH.json", "assets/atlas/support/CN/servants.json",
    "assets/atlas/userdata/CN/servants.json", "assets/atlas/userdata/CN/ces.json",
    "assets/atlas/quests/CN/wars.json", "assets/data/ocr/text_recognition_CRNN_EN_2021sep.onnx",
)
# One complete application file set, shared with the archive verifier.
SOURCE_FILES = (
    "Campaign/grand_gear.py", "Campaign/sortie.py", "Care/care/lanterns.py",
    "_internal/ui/core/smart/grand-gear.js", "_internal/ui/core/battle-advice.js",
    "_internal/ui/components/care-bonds.js",
    "_internal/ui/styles/oort.css", "_internal/ui/img/astra.png", "_internal/ui/img/oort.png", "_internal/ui/favicon.png", "_internal/ui/img/mark.png",
    "Campaign/repeat.py", "Campaign/reserves.py", "Campaign/substitution.py",
    "Campaign/__init__.py", "Campaign/battle_form.py", "Campaign/party_gear.py",
    "Launcher/privacy.py", "Launcher/auto_return.py", "Launcher/Program.cs",
    "Launcher/raid_window.py", "Campaign/raid_support_gone.py",
    "Care/care/__init__.py", "Care/care/bondprogress.py", "Care/care/bondbanner.py",
    "Care/care/flow.py", "Care/care/faces.py", "Care/care/vision.py", "Care/care/numbers.py",
    "Care/care/materials.py", "Care/care/materials.npz", "Care/care/palingenesis.py",
    "Care/care/grail.py", "Care/care/grail_vision.py", "Care/care/max_face.py",
    "_internal/ui/core/smart/kits.js", "_internal/ui/core/smart/bond-gear.js",
    "_internal/ui/core/smart/support-trial.js", "_internal/ui/core/smart/observed.js",
    "Launcher/support_boards.py", "Campaign/support_proof.py",
    CAMPAIGN_TEAM, "_internal/ui/core/inventory-report.js",
    "Launcher/support_equipment.py", "Campaign/formation.py", "Campaign/trial.py", "_internal/ui/components/sortie/trial.js",
    "_internal/ui/core/sim/panel.js", "_internal/ui/core/smart/raid.js", "_internal/ui/core/smart/mechanics.js",
    "_internal/ui/core/finder.js", "_internal/ui/pages/smart.js", "_internal/ui/styles/smart.css",
    "_internal/ui/core/smart/index.js", "_internal/ui/core/smart/worker.js", "_internal/ui/core/smart/solver.js",
    "_internal/ui/core/smart/prepare.js", "_internal/ui/core/smart/bench.js", "_internal/ui/core/smart/relay.js",
    "Launcher/raid_map.py", "_internal/ui/components/raid-map.js", "_internal/ui/core/smart/rotation.js",
    "Campaign/shared_sweep.py", "Campaign/loan_group.py",
    "Start.py", "engine.py", "_internal/ui/pages/era.js", "_internal/ui/styles/era.css",
    "Care/care/integration.py", "Campaign/campaign.py", "Launcher/Build.ps1",
    "Care/care/bond15.py", "Campaign/priority.py", "Campaign/mumu_scroll.py",
    "Campaign/support_speed.py", "Launcher/snapshot_only.py", "Launcher/support_finder.py",
    "Launcher/shop.py", "_internal/ui/pages/shop.js", "_internal/ui/styles/shop.css",
    "Care/care/planner.py", "Care/care/profile.py", "Care/care/refs.npz", "Care/care/numbers.npz",
    "Care/care/settings.py", "Care/care/imports.py", "Campaign/rotation.py", "Campaign/rotation_party.py",
    "Campaign/coverage.py", "Campaign/list_edge.py", "Campaign/recovery.py", "Campaign/safety.py",
    "Campaign/raid_closed.py", "Campaign/raid_notice.py", "Campaign/raid_alpha.py",
    "Launcher/rotation_mcp.py", "Launcher/rotation_presets.py", "Launcher/mcp_integration.py",
    "_internal/ui/pages/workflow.js", "_internal/ui/core/workflow.js", "_internal/ui/styles/workflow.css",
    "_internal/ui/components/flowcanvas.js", "_internal/ui/components/flowturn.js",
    "_internal/ui/components/recovery.js", "_internal/ui/components/sortie/rotation.js",
)
RUNTIME_FILES = {
    "python.exe", "pythonw.exe", "python312.dll", "python3.dll",
    "vcruntime140.dll", "vcruntime140_1.dll", "LICENSE.txt",
}
PACKAGES = {
    "adb", "aioquic", "backports", "bcrypt", "certifi", "clr_loader", "cryptography",
    "cv2", "layouts", "markupsafe", "mitmproxy_rs", "numpy", "numpy.libs", "pylsqpack", "pythonnet",
    "setuptools", "templates", "webview",
}
ASSETS = {
    "atlas", "bg", "cards", "charagraph", "classcard", "classicon", "data", "fonts",
    "masterequip", "masterface", "masterfigure", "servant_skill", "servantface",
    "UIimage", "wallpapers",
}

# Retain static game tables only. In particular, atlas/userdata contains
# reference lists and icons, never an account export in this format.
TABLE = re.compile(r"""(?x)
    data/(?:bond_(?:CN|JP|TW)|master_info|servant_info_(?:CH|JP|CNTW))\.json
  | atlas/levels/(?:CN|JP|TW)\.json
  | atlas/(?:quests/)?(?:CN|JP|TW)/(?:events|wars|war/\d+)\.json(?:\.hash)?
  | atlas/support/(?:CN|JP|TW|NA)/(?:ces|enemies|servants|(?:commands|faces|figures|portraits)/\d+/(?:commands|faces))\.json
  | atlas/userdata/(?:CN|JP|TW)/(?:boards|ccs|ces|gachas|items|servants)\.json
  | atlas/sim/(?:raw/)?(?:CN|JP|TW)/(?:boards/all|rules/[A-Za-z_]+|(?:cc|equip|fieldai|mc|quest|skill|svt|svtai)/\d+(?:_\d+)?)\.json(?:\.gz)?
""")


def asset_file(name):
    return (name.endswith((".webp", ".jpg", ".png", ".svg", ".ttf"))
            or name in {"wallpapers/CREDITS.txt", "data/ocr/text_recognition_CRNN_EN_2021sep.onnx"}
            or TABLE.fullmatch(name))


def package_file(name):
    package, _, file = name.partition("/")
    if not file:
        return name.endswith((".dll", ".pyd")) or name in {"base_library.zip", "CHANGELOG.md"}
    if package.endswith(".dist-info") or package == "setuptools":
        return file.rsplit("/", 1)[-1] in {"METADATA", "WHEEL", "LICENSE", "LICENSE.txt", "top_level.txt"}
    if package == "adb":
        return file in {"adb.exe", "AdbWinApi.dll", "AdbWinUsbApi.dll", "NOTICE.txt"}
    if package == "certifi":
        return file == "cacert.pem"  # Package's public CA bundle.
    if package == "layouts":
        return file == "CH.json"
    if package == "templates":
        return file in {"CH.json", "screens.json"} or file.endswith((".png", ".jpg"))
    if package == "webview":
        return file.endswith((".js", ".dll"))
    if package == "pythonnet":
        return file in {"runtime/Python.Runtime.deps.json", "runtime/Python.Runtime.dll"}
    return file.endswith((".pyd", ".dll")) or (package == "cv2" and file.endswith(".py"))


def runtime_file(name):
    # The portable runtime's ssl.py requires this exact public CA policy file.
    # Ordinary CPython installations do not ship it.
    if name == "Lib/codex-rejected-cas.pem":
        return True
    if name.startswith("DLLs/"):
        return name.endswith((".pyd", ".dll"))
    if name.startswith("Lib/"):
        top = name.split("/")[1].removesuffix(".py")
        return top in sys.stdlib_module_names and name.endswith((".py", ".css", "Grammar.txt"))
    return name in RUNTIME_FILES


def local(path):
    if str(path).startswith(("\\\\", "//")):
        raise ValueError("Use a local Windows directory.")
    path = path.resolve(strict=True)
    if not path.is_dir() or path.drive.startswith("\\\\"):
        raise ValueError(f"Expected a local directory: {path}")
    return path


def regular(path):
    """Reject links, junctions and non-regular files, including broken links."""
    try:
        meta = path.lstat()
    except FileNotFoundError:
        return None
    if meta.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"Refusing a reparse point: {path}")
    if not (stat.S_ISREG(meta.st_mode) or stat.S_ISDIR(meta.st_mode)):
        raise ValueError(f"Unexpected file type: {path}")
    return meta


def files(root, allowed_dir, allowed_file):
    """Walk approved dependency subtrees only, never UI or account folders."""
    def scan(directory, prefix=""):
        with os.scandir(directory) as entries:
            for e in entries:
                if e.name in {"__pycache__", "site-packages", "config", "accounts", ".git"}:
                    continue
                name = prefix + e.name
                folder = e.is_dir(follow_symlinks=False)
                if folder and not prefix and not allowed_dir(e.name):
                    continue
                if not folder and not allowed_file(name):
                    continue
                meta = e.stat(follow_symlinks=False)
                if meta.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
                    raise ValueError(f"Refusing a reparse point: {e.path}")
                if folder:
                    yield from scan(e.path, name + "/")
                elif stat.S_ISREG(meta.st_mode):
                    yield name, Path(e.path), meta.st_size
    regular(root)
    yield from scan(root)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def check_x64(path):
    with path.open("rb") as f:
        f.seek(60)
        f.seek(struct.unpack("<I", f.read(4))[0])
        if f.read(6) != b"PE\0\0\x64\x86":
            raise ValueError(f"Expected Windows x64: {path}")


def candidates(source, vendor, python):
    for sub, origin, directories, accept in (
        ("runtime", python, lambda n: n in {"Lib", "DLLs"}, runtime_file),
        ("_internal", vendor / "_internal", lambda n: n in PACKAGES or n.endswith(".dist-info"), package_file),
        ("assets", vendor / "assets", ASSETS.__contains__, asset_file),
    ):
        for name, path, size in files(origin, directories, accept):
            yield f"{sub}/{name}", path, size
    for name in (ENGINE, CAMPAIGN, CARE):
        path = source / name
        regular(path.parent)
        meta = regular(path)
        if name in {CAMPAIGN, CARE} and regular(ROOT / name):
            continue
        if name == CAMPAIGN and not meta:
            print("No local support template. The special Medusa team will remain unavailable.")
            continue
        if name == CARE:
            # A blank installation never inherits permission to consume materials.
            flags = {k: False for k in sorted(SWITCHES)}
            data = (json.dumps(flags, indent=2) + "\n").encode()
            yield name, data, len(data)
        elif not meta or not path.is_file() or not meta.st_size:
            raise ValueError(f"Missing required Oort Cloud dependency: {name}")
        else:
            yield name, path, meta.st_size


def plan(source, vendor, python):
    dirs = {}

    def directory(folder):
        if folder == ROOT:
            return True
        if folder not in dirs:
            meta = regular(folder) if directory(folder.parent) else None
            if meta and not stat.S_ISDIR(meta.st_mode):
                raise ValueError(f"A file blocks a needed directory: {folder}")
            dirs[folder] = meta is not None
        return dirs[folder]

    for name in SOURCE_FILES:
        path = ROOT / name
        meta = regular(path) if directory(path.parent) else None
        if not meta or not stat.S_ISREG(meta.st_mode) or not meta.st_size:
            raise ValueError(f"Incomplete source checkout: {name}")
    for name in EMPTY_DIRS:
        directory(ROOT / name)
    needed = set(REQUIRED) | set(PINS)
    pending, counts, total = [], Counter(), 0
    for name, src, size in candidates(source, vendor, python):
        if name.endswith(".pem"):
            # Never transfer a private key or a mixed-purpose PEM.
            certs = re.sub(rb"(?m)^\s*#[^\r\n]*", b"", src.read_bytes())
            if not re.fullmatch(rb"(?:\s*-----BEGIN (?:TRUSTED )?CERTIFICATE-----\s+"
                                rb"[A-Za-z0-9+/=\s]+-----END (?:TRUSTED )?CERTIFICATE-----\s*)+", certs):
                raise ValueError(f"Expected public certificates only: {name}")
        if name in needed and size:
            needed.remove(name)
        if name in PINS and digest(src) != PINS[name]:
            raise ValueError(f"Expected the pinned WitchGO 0.5.3 build: {name}")
        if name in {"runtime/python.exe", "runtime/pythonw.exe", "runtime/python312.dll"}:
            check_x64(src)
        dst = ROOT / name
        existing = regular(dst) if directory(dst.parent) else None
        if existing:
            if (not stat.S_ISREG(existing.st_mode) or existing.st_size != size
                    or isinstance(src, bytes) or digest(dst) != digest(src)):
                raise ValueError(f"Conflict, no file was overwritten: {name}")
            counts["unchanged"] += 1
            continue
        pending.append((src, dst, size))
        counts[name.split("/")[0]] += 1
        total += size
    if needed:
        raise ValueError("Missing dependencies: " + ", ".join(sorted(needed)))
    print(f"Target {ROOT}\nMissing {len(pending):,} files ({total/2**20:.1f} MiB). {dict(counts)}")
    if total > shutil.disk_usage(ROOT).free:
        raise ValueError("Insufficient free space.")
    return pending, [d for d, exists in dirs.items() if not exists]


def apply(pending, folders):
    for folder in folders:
        folder.mkdir()  # Parents appear before children. Do not follow newly added links.
    for index, (src, dst, size) in enumerate(pending, 1):
        # Exclusive creation never overwrites files, including concurrent additions.
        with dst.open("xb") as out:
            try:
                if isinstance(src, bytes):
                    out.write(src)
                else:
                    with src.open("rb") as inp:
                        shutil.copyfileobj(inp, out)
                out.flush()
                if out.tell() != size:
                    raise ValueError(f"Source changed during copy: {dst.name}")
            except BaseException:
                out.close()
                dst.unlink()
                raise
        if index % 10000 == 0:
            print(f"{index:,}/{len(pending):,}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True, help="Existing trusted FGO: Oort Cloud or compatible installation")
    parser.add_argument("--witchgo", type=Path, help="Optional WitchGO 0.5.3 resource directory")
    parser.add_argument("--python-home", type=Path, help="Optional full CPython 3.12 x64 installation")
    parser.add_argument("--apply", action="store_true", help="Create missing files after preflight")
    args = parser.parse_args()
    if sys.platform != "win32" or sys.implementation.name != "cpython" or sys.version_info[:2] != (3, 12) or sys.maxsize < 2**32:
        raise ValueError("Run with Windows CPython 3.12 x64.")
    source = local(args.source)
    vendor = local(args.witchgo or source)
    python = local(args.python_home or (source / "runtime"))
    for directory in (source, vendor, python):
        if ROOT.is_relative_to(directory) or directory.is_relative_to(ROOT):
            raise ValueError("Checkout and input directories must be separate.")
    pending, folders = plan(source, vendor, python)
    if args.apply:
        apply(pending, folders)
        print("Local dependencies ready. Build the launcher separately with Launcher\\Build.ps1.")
    else:
        print("Preflight only. Add --apply to create missing files.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, struct.error) as exc:
        sys.exit(f"Preparation failed: {exc}")
