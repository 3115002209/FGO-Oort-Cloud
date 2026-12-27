"""Build, verify or install a clean Windows x64 archive from one local Git commit.

The trusted contents are the selected source commit and the pinned dependency
trees. Never stage the application directory, executable or user configuration.
See tools/Portable.md for integrity checks, offline installation and rollback.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from contextlib import nullcontext
import hashlib
import io
import json
import os
from pathlib import Path, PureWindowsPath
import re
import runpy
import shutil
import stat
import subprocess
import sys
import tempfile
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
PREP = runpy.run_path(str(ROOT / "tools/Prepare-Local.py"))
# Aggregate SHA-256 of sorted relative name, length and file SHA-256 records.
# Pin the full approved snapshot, including optional data, to prevent an extra
# file with a legal-looking name from leaking into an archive.
# These three trees are one approved set. No per-roster growth cache.
TREES = {
    "_internal": "5111ff3f49a8ea9c303e8a5290d06480f9171ef781faa564087e75b4a28fd392",
    "assets": "94f3de57c0e386e910c5cbf239f96aa73681cbeb02f04f5c53630d22133b5a52",
    "runtime": "a84d952baedcc4cb2797ddf684ebef670820a96b7a050a65c684afce9179810a",
}
EXE = "FGO Oort Cloud.exe"
LEGACY_EXE = "FGO New Era.exe"
LAUNCHERS = {EXE, LEGACY_EXE}
# Keep the format-1 manifest filename. Derive the install directory from the
# launcher's entry in the verified archive, independent of the ZIP filename.
MANIFEST = "NewEra-manifest.json"
OORT_UI = {"_internal/ui/img/oort.png", "_internal/ui/img/astra.png", "_internal/ui/styles/oort.css"}
LEGACY_BG = "_internal/ui/img/dawn.png"
LEGACY_BG_SHA = "182c32a41f98b82c9b21be8545e60999fd8bd393a5c44dfcb5715aec8e7c88fb"
CARE = PREP["CARE"]
# The campaign guard reads this exact public definition. It must never be
# replaced by an edited team or bundled with the local support fingerprint.
CAMPAIGN_TEAM = PREP["CAMPAIGN_TEAM"]
CAMPAIGN_SHA = "942ca498f805a51bae87082675a14d372111ac439c642ba8ceb1eb056d9ac1c8"
EMPTY = PREP["EMPTY_DIRS"]
DEFAULTS = (json.dumps({key: False for key in sorted(PREP["SWITCHES"])}, indent=2) + "\n").encode()
REQUIRED = (set(PREP["SOURCE_FILES"]) - {"Launcher/Build.ps1"}) | OORT_UI | {
    "Brand/new-era.ico", "Launcher/Program.cs", "_internal/ui/index.html",
    "_internal/ui/favicon.png", "_internal/ui/img/mark.png",
}
AUTH = runpy.run_path(str(ROOT / "tools/SourceArchive.py"))["AUTH"]
PRIVATE = re.compile(rb"(?i)" + AUTH + rb"|[a-z]:[\\/]+(?:users|data|tools|fgo-new-era|fgo-oort-cloud|witchgo)[\\/]")
HEX = re.compile("[0-9a-f]{64}")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def safe_name(name):
    parts = name.split("/")
    require(not re.search(r'[\x00-\x1f\\:*?"<>|]', name)
            and all(part and not part.endswith((".", " ")) and not PureWindowsPath(part).is_reserved()
                    for part in parts), "Unsafe Windows path")


def application(name):
    if name in {"Start.py", "engine.py", "Brand/new-era.ico", "Brand/new-era.png", CAMPAIGN_TEAM,
                "Launcher/Program.cs", "Care/care/materials.npz", "Care/care/numbers.npz",
                "Care/care/refs.npz", "tools/RunFacts.py"}:
        return True
    if re.fullmatch(r"(?:Care/care|Campaign|Launcher)/(?!test_|Verify\.)\w+\.py", name):
        return True
    return bool(re.fullmatch(
        r"_internal/ui/(?:[\w./-]+\.(?:css|js|html)|i18n/[\w-]+\.json|core/constants\.json"
        r"|vendor/(?:VERSIONS|licenses/[\w-]+)\.txt|favicon\.png|img/(?:oort|astra|mark|quartz)\.png)", name))


def git(*args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", GIT_NO_REPLACE_OBJECTS="1", GIT_NO_LAZY_FETCH="1",
               GIT_ALLOW_PROTOCOL="", GIT_OPTIONAL_LOCKS="0")
    return subprocess.check_output(["git", *args], cwd=ROOT, env=env)


def release(version, commit, *, legacy=False):
    require(isinstance(version, str) and re.fullmatch(r"[1-9][0-9]*(?:\.(?:0|[1-9][0-9]*)){2}", version)
            and isinstance(commit, str) and re.fullmatch("[0-9a-f]{40}(?:[0-9a-f]{24})?", commit),
            "Invalid release identity")
    prefix = "FGO-New-Era" if legacy else "FGO-Oort-Cloud"
    return f"{prefix}-{version}-{commit[:12]}-win-x64"


def source(ref):
    commit = git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").decode().strip()
    paths = set()
    for entry in git("ls-tree", "-rz", commit).rstrip(b"\0").split(b"\0"):
        attrs, name = entry.decode().split("\t", 1)
        if application(name):
            safe_name(name)
            require(attrs.split()[0] in ("100644", "100755"), "Not a regular Git file")
            paths.add(name)
    require({"Start.py", "Launcher/Program.cs", "Launcher/mcp_integration.py"} <= paths,
            "The commit lacks release metadata")
    with ZipFile(io.BytesIO(git("archive", "--format=zip", commit, "--", *sorted(paths)))) as archive:
        files = {info.filename: archive.read(info) for info in archive.infolist() if not info.is_dir()}
    require(paths == files.keys(), "The Git snapshot differs from the selected files")
    for name, data in files.items():
        require(not PRIVATE.search(data), f"Check source for sensitive data: {name}")
    version = re.search(r"""^VERSION\s*=\s*['"]([\d.]+)['"]""", files["Start.py"].decode(), re.M)
    mcp = re.search(r"""^APP_VERSION\s*=\s*['"]([\d.]+)['"]""",
                    files["Launcher/mcp_integration.py"].decode(), re.M)
    require(version and mcp and version[1] == mcp[1]
            and f'AssemblyInformationalVersion("{version[1]}")'.encode() in files["Launcher/Program.cs"],
            "Start.py, MCP and launcher versions are missing or inconsistent")
    release(version[1], commit)
    require(all(files.get(name) for name in REQUIRED),
            "The commit lacks required application source files")
    if CAMPAIGN_TEAM in files:
        require(sha(files[CAMPAIGN_TEAM]) == CAMPAIGN_SHA, "Unreviewed campaign definition")
    return version[1], commit, files


def launcher(folder, files):
    # Build with the same compiler and flags as Build.ps1 on two committed inputs.
    compiler = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    require(compiler.is_file(), "Windows .NET Framework 4.x compiler is required")
    (folder / "Program.cs").write_bytes(files.pop("Launcher/Program.cs"))
    (folder / "icon.ico").write_bytes(files["Brand/new-era.ico"])
    subprocess.run([compiler, "/nologo", "/target:winexe", "/platform:anycpu", "/optimize+", "/debug-",
                    "/codepage:65001", "/warnaserror+", "/reference:System.Windows.Forms.dll",
                    "/out:" + EXE, "/win32icon:icon.ico", "Program.cs"], cwd=folder, check=True)
    return (folder / EXE).read_bytes()


def dependencies(base):
    # Enumerate only static roots. Never inspect an installed Care or Campaign
    # directory, even when a local template or settings file is present.
    for prefix, origin, folders, accept in (
        ("runtime", base/"runtime", {"Lib", "DLLs"}.__contains__, PREP["runtime_file"]),
        ("_internal", base/"_internal",
         lambda n: n in PREP["PACKAGES"] or n.endswith(".dist-info"), PREP["package_file"]),
        ("assets", base/"assets", PREP["ASSETS"].__contains__,
         lambda name: "/" in name and PREP["asset_file"](name)),
    ):
        for name, path, size in PREP["files"](origin, folders, accept):
            yield prefix + "/" + name, path, size
    engine = PREP["ENGINE"]
    meta = PREP["regular"](base/engine)
    require(meta and stat.S_ISREG(meta.st_mode), "Missing required engine")
    yield engine, base/engine, meta.st_size


def dependency(name):
    return (name.startswith(("runtime/", "assets/"))
            or name.startswith("_internal/") and not name.startswith("_internal/ui/"))


def validate_trees(manifest):
    groups = defaultdict(hashlib.sha256)
    for name, (size, digest) in sorted(manifest.items()):
        require(not name.casefold().startswith("assets/data/bond_growth_"), "Local bond cache in archive")
        if dependency(name):
            groups[name.split("/")[0]].update(f"{name}\0{size}\0{digest}\n".encode())
    for group, pin in TREES.items():
        require(group in groups and groups[group].hexdigest() == pin,
                f"Unapproved {group} snapshot. Restore the trusted dependency set before building.")
    require(set(groups) == set(TREES), "Unexpected dependency group")


def preflight(base):
    entries = {}
    for name, path, size in dependencies(base):
        require(name not in entries, "Duplicate dependency")
        entries[name] = (size, PREP["digest"](path))
        progress(len(entries))
    validate_trees(entries)
    return entries


def progress(n):
    if n and n % 25000 == 0:
        print(f"  {n:,} files", flush=True)


def put(archive, name, data):
    safe_name(name)
    info = ZipInfo(name)
    info.compress_type = ZIP_STORED if name.endswith((".webp", ".png", ".jpg", ".gz")) else ZIP_DEFLATED
    archive.writestr(info, data)


def any_local_dir(path):
    folder = PREP["local"](path)
    require(not folder.is_relative_to(ROOT)
            and not any((parent / name).exists() for parent in (folder, *folder.parents)
                        for name in (*LAUNCHERS, PREP["ENGINE"])),
            "Use a directory outside existing checkouts and installations")
    return folder


def build(ref, output):
    output = any_local_dir(output)
    version, commit, files = source(ref)
    destination = output / (release(version, commit) + ".zip")
    sidecar = destination.with_suffix(".zip.sha256")
    require(not os.path.lexists(destination) and not os.path.lexists(sidecar), "Release already exists")
    print("Checking local dependencies...", flush=True)
    records = preflight(ROOT)
    require(shutil.disk_usage(output).free > sum(row[0] for row in records.values()) + 100*2**20,
            "Not enough space for the archive")
    with tempfile.TemporaryDirectory(dir=output, prefix=".build-") as work:
        temp = Path(work)
        files[EXE] = launcher(temp, files)
        files[CARE] = DEFAULTS
        archive = temp / "package.zip"
        print("Writing verified files...", flush=True)
        with ZipFile(archive, "x") as z:
            pending = set(records)
            for name, path, size in dependencies(ROOT):
                data = path.read_bytes()
                require(name in pending and (len(data), sha(data)) == records[name],
                        "Dependency changed during packaging")
                put(z, name, data)
                pending.remove(name)
                progress(len(records)-len(pending))
            require(not pending, "Dependencies disappeared during packaging")
            for name, data in sorted(files.items()):
                put(z, name, data)
                records[name] = (len(data), sha(data))
            meta = dict(format=1, version=version, commit=commit, files=records)
            put(z, MANIFEST, json.dumps(meta, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode())
            for folder in EMPTY:
                z.writestr(ZipInfo(folder+"/"), b"")
        digest = PREP["digest"](archive)
        verify(archive, digest)
        checksum = temp / "checksum"
        checksum.write_text(f"{digest}  {destination.name}\n", "ascii")
        archive.rename(destination)  # Windows rename refuses an existing file.
        checksum.rename(sidecar)
    print(destination.name, digest, flush=True)
    return destination, digest


def checked_files(z):
    entries = {}
    seen = set()
    for info in z.infolist():
        name = info.filename.removesuffix("/")
        safe_name(name)
        require(info.orig_filename == info.filename and name.casefold() not in seen
                and not stat.S_ISLNK(info.external_attr >> 16), "Ambiguous ZIP member")
        seen.add(name.casefold())
        if info.is_dir():
            require(name in EMPTY and not info.file_size, "Unexpected directory")
        else:
            entries[name] = info
    require(MANIFEST in entries and entries[MANIFEST].file_size <= 32*2**20,
            "Missing or oversized manifest")
    meta = json.loads(z.read(entries.pop(MANIFEST)))
    require(isinstance(meta, dict) and meta.get("format") == 1, "Unsupported archive")
    records = meta.get("files")
    require(isinstance(records, dict) and records.keys() == entries.keys()
            and {"Start.py", CARE} <= records.keys() and len(LAUNCHERS & records.keys()) == 1,
            "Unexpected or missing files")
    legacy = LEGACY_EXE in records
    folder = release(meta.get("version"), meta.get("commit"), legacy=legacy)
    required = (REQUIRED - {"Launcher/Program.cs"}) | {LEGACY_EXE if legacy else EXE}
    if legacy:
        # The retired banner is allowed only when verifying a historic 1.0.0
        # release. Never admit it to a new build or accept a mixed UI snapshot.
        require(meta["version"] == "1.0.0" and OORT_UI.isdisjoint(records), "Mixed release assets")
        required = (required - OORT_UI) | {LEGACY_BG}
    for name, row in records.items():
        require(name in LAUNCHERS or name == CARE or application(name) or dependency(name)
                or (legacy and name == LEGACY_BG), "Unapproved archive path")
        require(isinstance(row, list) and len(row) == 2 and type(row[0]) is int
                and row[0] == entries[name].file_size and 0 <= row[0] <= 256*2**20
                and isinstance(row[1], str) and HEX.fullmatch(row[1]), "Invalid file record")
    require(all(name in records and records[name][0] for name in required),
            "Missing or empty required application files")
    if legacy:
        require(records[LEGACY_BG][1] == LEGACY_BG_SHA, "Unreviewed legacy background")
    if CAMPAIGN_TEAM in records:
        require(records[CAMPAIGN_TEAM][1] == CAMPAIGN_SHA, "Unreviewed campaign definition")
    start = z.read(entries["Start.py"])
    version = re.search(r"""^VERSION\s*=\s*['"]([\d.]+)['"]""", start.decode(), re.M)
    require(sha(start) == records["Start.py"][1] and version and version[1] == meta["version"],
            "Entry script does not match release metadata")
    validate_trees(records)
    require(records[CARE] == [len(DEFAULTS), sha(DEFAULTS)], "Unsafe default settings")
    return folder, records


def verify_installation(root, records):
    # Compare to the trusted archive rather than any local copy of the manifest.
    # Never enter account, team, run or capture directories for this check.
    root = PREP["local"](root)
    visited = {root}
    for i, (name, (size, digest)) in enumerate(records.items(), 1):
        path = root / name
        for parent in reversed(path.parents):
            if parent not in visited and parent.is_relative_to(root):
                folder = PREP["regular"](parent)
                require(folder and stat.S_ISDIR(folder.st_mode), f"Missing directory for {name}")
                visited.add(parent)
        attr = PREP["regular"](path)
        require(attr and stat.S_ISREG(attr.st_mode) and attr.st_size == size
                and PREP["digest"](path) == digest, f"Installed file missing or changed: {name}")
        progress(i)


def verify(archive, digest, install=None, installed=None):
    require(not (install and installed), "Choose install or verification")
    require(HEX.fullmatch(digest), "Supply the trusted SHA-256 of this package")
    with archive.open("rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == digest, "Archive checksum mismatch")
        stream.seek(0)
        with ZipFile(stream) as z:
            folder, records = checked_files(z)
            if installed:
                verify_installation(installed, records)
                print("Verified installed files", folder, len(records), flush=True)
                return folder
            if install:
                output = any_local_dir(install)
                destination = output / folder
                require(not os.path.lexists(destination), "Choose a different parent. Existing install preserved.")
                require(shutil.disk_usage(output).free > sum(row[0]+4096 for row in records.values()),
                        "Not enough disk space to install")
            with tempfile.TemporaryDirectory(dir=output, prefix=".install-") if install else nullcontext() as work:
                if install:
                    staging = Path(work)/folder
                    staging.mkdir()
                    for sub in EMPTY:
                        (staging / sub).mkdir()
                for i, (name, (_, expected)) in enumerate(records.items(), 1):
                    data = z.read(name)
                    require(sha(data) == expected, f"Damaged file: {name}")
                    if install:
                        target = staging / name
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with target.open("xb") as f:
                            f.write(data)
                    progress(i)
                if install:
                    (staging / MANIFEST).write_bytes(z.read(MANIFEST))
                    staging.rename(destination)
            print("Installed" if install else "Verified", folder, len(records), "files", flush=True)
            return destination if install else folder


def main():
    require(sys.platform == "win32" and sys.implementation.name == "cpython"
            and sys.version_info[:2] == (3, 12) and sys.maxsize > 2**32, "Requires Windows x64 CPython 3.12")
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    command = actions.add_parser("build")
    command.add_argument("--ref", default="HEAD")
    command.add_argument("--out", type=Path, required=True)
    for action in ("verify", "install"):
        command = actions.add_parser(action)
        command.add_argument("archive", type=Path)
        command.add_argument("--sha256", required=True)
        if action == "install":
            command.add_argument("--into", type=Path, required=True)
        else:
            command.add_argument("--installed", type=Path, help="Compare shipped files with an installed directory")
    args = parser.parse_args()
    if args.action == "build":
        build(args.ref, args.out)
    else:
        verify(args.archive, args.sha256.lower(), getattr(args, "into", None), getattr(args, "installed", None))


if __name__ == "__main__":
    try:
        main()
    except (BadZipFile, ValueError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit("Portable: " + str(exc))
