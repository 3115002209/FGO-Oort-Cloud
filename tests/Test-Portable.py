"""Offline portable release tests. No device or installed application is touched."""
from __future__ import annotations

import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
from unittest import TestCase, main
from unittest.mock import patch
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("portable", ROOT / "tools/Portable.py")
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)

COMMIT = "a"*40
VERSION = "1.0.0"
ASSET = "assets/atlas/userdata/CN/servants.json"
TABLE = b"[]"
DEFINITION = (ROOT / "Campaign/枪柱α-剑美杜莎-双斯卡蒂.json").read_bytes()
PIN = p.sha(f"{ASSET}\0{len(TABLE)}\0{p.sha(TABLE)}\n".encode())
MODULES = {
    "Campaign/grand_gear.py", "Campaign/sortie.py", "Care/care/lanterns.py",
    "_internal/ui/core/smart/grand-gear.js", "_internal/ui/core/battle-advice.js",
    "_internal/ui/components/care-bonds.js",
    "Campaign/repeat.py", "Campaign/reserves.py", "Campaign/substitution.py",
    "Campaign/rotation.py", "Campaign/safety.py", "Campaign/party_gear.py", "Campaign/battle_form.py",
    "Launcher/privacy.py", "Launcher/auto_return.py", "Launcher/mcp_integration.py",
    "Care/care/bondprogress.py", "Care/care/bondbanner.py", "Care/care/max_face.py",
    "Care/care/grail_vision.py", "Care/care/palingenesis.py", "Care/care/flow.py",
    "_internal/ui/core/smart/relay.js", "_internal/ui/core/smart/kits.js",
    "_internal/ui/core/smart/bond-gear.js", "_internal/ui/core/smart/support-trial.js",
    "_internal/ui/pages/smart.js", "_internal/ui/core/inventory-report.js", p.CAMPAIGN_TEAM,
}


class SourceTests(TestCase):
    def test_source_allowlist_excludes_private_and_test_files(self):
        for name in ("Start.py", "engine.py", "Campaign/safety.py", "Care/care/settings.py",
                     "tools/RunFacts.py", "Campaign/run_facts.py",
                     "Campaign/枪柱α-剑美杜莎-双斯卡蒂.json",
                     "_internal/ui/pages/run.js", "_internal/ui/i18n/zh-Hans.json",
                     "_internal/ui/img/oort.png", "_internal/ui/img/astra.png", "_internal/ui/styles/oort.css"):
            self.assertTrue(p.application(name), name)
        for name in ("config/accounts/a/token", "captures/a.png", "runs/history.json", "teams/team.json",
                     "tools/other.py", "tools/recording.json",
                     "Campaign/medusa.npz", "Campaign/test_campaign.py", "Care/care-settings.json",
                     "Campaign/team.json", "Campaign/枪柱α-剑美杜莎-双斯卡蒂-副本.json",
                     "teams/枪柱α-剑美杜莎-双斯卡蒂.json",
                     "_internal/ui/img/screenshot.png", "_internal/ui/userdata.json",
                     "Launcher/Verify.py", "Launcher/test_mcp_integration.py", "tools/Portable.py",
                     "docs/shop.png", ".env", "Brand/avatar.png", p.EXE, p.LEGACY_EXE, p.LEGACY_BG):
            self.assertFalse(p.application(name), name)

    def test_version_follows_committed_source_and_rejects_launcher_drift(self):
        files = {
            "Start.py": b"VERSION='1.2.3'\n",
            "Launcher/Program.cs": b'AssemblyInformationalVersion("1.2.3")',
            "Launcher/mcp_integration.py": b'APP_VERSION = "1.2.3"',
            p.CAMPAIGN_TEAM: DEFINITION,
            "Campaign/private.json": b"private",
            "Campaign/medusa.npz": b"private",
            "teams/hidden.json": b"private",
        }
        def git(cmd, *args):
            if cmd == "rev-parse":
                return COMMIT.encode()
            if cmd == "ls-tree":
                return b"".join(("100644 blob abc\t"+name+"\0").encode() for name in files)
            self.assertEqual(cmd, "archive")
            self.assertNotIn("teams/hidden.json", args)
            self.assertNotIn("Campaign/private.json", args)
            self.assertNotIn("Campaign/medusa.npz", args)
            data = io.BytesIO()
            with ZipFile(data, "w") as z:
                for name in args[args.index("--")+1:]:
                    z.writestr(name, files[name])
            return data.getvalue()
        with patch.object(p, "git", git), patch.object(p, "REQUIRED", {"Start.py", "Launcher/Program.cs", p.CAMPAIGN_TEAM}):
            version, commit, payload = p.source("HEAD")
            self.assertEqual((version, commit), ("1.2.3", COMMIT))
            self.assertNotIn("teams/hidden.json", payload)
            self.assertEqual(payload[p.CAMPAIGN_TEAM], DEFINITION)
            with patch.dict(files, {p.CAMPAIGN_TEAM: b'{"owner":"private"}'}), \
                    self.assertRaisesRegex(ValueError, "Unreviewed campaign"):
                p.source("HEAD")
            with patch.dict(files, {"Launcher/mcp_integration.py": b'APP_VERSION = "1.2.4"'}), \
                    self.assertRaisesRegex(ValueError, "versions"):
                p.source("HEAD")
            files["Start.py"] = b"VERSION='1.2.4'\n"
            with self.assertRaisesRegex(ValueError, "versions"):
                p.source("HEAD")
            files["Start.py"] = b"VERSION='1.2.3'\n" + b"sk-" + b"a"*32
            with self.assertRaisesRegex(ValueError, "sensitive"):
                p.source("HEAD")

    def test_local_dependencies_ignore_settings_and_account_data(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            allowed = {ASSET, "_internal/engine.pyz", "runtime/python.exe"}
            denied = {"assets/atlas/userdata/CN/export.json", "runtime/Lib/site-packages/private.py",
                      "_internal/ui/private.js", "assets/account.png", "Campaign/medusa.npz", p.CARE,
                      "config/secrets", "teams/overrides.json"}
            for name in allowed | denied:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"demo")
            self.assertEqual({name for name, _, _ in p.dependencies(root)}, allowed)

    def test_cache_is_not_a_static_game_table(self):
        for server in ("CN", "JP", "TW"):
            self.assertFalse(p.PREP["asset_file"](f"data/bond_growth_{server}.json"))
            self.assertTrue(p.PREP["asset_file"](f"data/bond_{server}.json"))
            with self.assertRaisesRegex(ValueError, "bond cache"):
                p.validate_trees({f"assets/data/bond_growth_{server}.json": (2, p.sha(b"{}"))})

    def test_dependency_snapshots_are_bound_to_the_release(self):
        def fixture(value):
            rows = {group + "/entry": (1, p.sha(value)) for group in ("assets", "runtime", "_internal")}
            pins = {name.split("/")[0]: p.sha(f"{name}\0{size}\0{digest}\n".encode())
                    for name, (size, digest) in rows.items()}
            return rows, pins
        approved, pins = fixture(b"a")
        other, _ = fixture(b"b")
        with patch.object(p, "TREES", pins):
            p.validate_trees(approved)
            for rows in (other, {**approved, "runtime/entry": other["runtime/entry"]},
                         {k: v for k,v in approved.items() if not k.startswith("_internal/")}):
                with self.assertRaisesRegex(ValueError, "snapshot"):
                    p.validate_trees(rows)

    def test_windows_paths_and_release_identity(self):
        self.assertEqual(p.release(VERSION, COMMIT), "FGO-Oort-Cloud-1.0.0-aaaaaaaaaaaa-win-x64")
        self.assertEqual(p.EXE, "FGO Oort Cloud.exe")
        for name in ("../a", "/a", "directory//a", "a\\b", "a:b", "A./a", "a/..", "x\0.png",
                     "nul.py", "lpt1.png", "x /a", "a/*", "A:%2"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                p.safe_name(name)
        for version, commit in (("1.0/..", COMMIT), ("1", COMMIT), (VERSION, COMMIT+"/"), (None, COMMIT),
                                ("1.0", COMMIT), ("1.0.00", COMMIT), ("１.０.０", COMMIT),
                                ("1.0.0-preview", COMMIT), ("1.0.0", "z"*40)):
            with self.assertRaises(ValueError):
                p.release(version, commit)

    def test_checkout_requires_current_modules(self):
        self.assertTrue(MODULES <= p.REQUIRED and MODULES <= set(p.PREP["SOURCE_FILES"]))
        self.assertTrue(p.OORT_UI <= p.REQUIRED)
        self.assertTrue(all(p.application(name) for name in p.REQUIRED))
        self.assertEqual(set(p.TREES), {"runtime", "assets", "_internal"})
        self.assertTrue(all(p.HEX.fullmatch(digest) for digest in p.TREES.values()))

    def test_first_release_uses_only_one_snapshot_and_all_current_modules(self):
        # No parent, tag lookup, remote, compiler or installed dependency tree.
        files = {name: b"stub" for name in p.REQUIRED}
        files.update({"Start.py": f"VERSION='{VERSION}'\n".encode(),
                      "Launcher/Program.cs": f'AssemblyInformationalVersion("{VERSION}")'.encode(),
                      "Launcher/mcp_integration.py": f'APP_VERSION = "{VERSION}"'.encode(),
                      p.CAMPAIGN_TEAM: DEFINITION})
        def git(cmd, *args):
            if cmd == "rev-parse":
                self.assertEqual(args, ("--verify", "--end-of-options", "HEAD^{commit}"))
                return COMMIT.encode()
            if cmd == "ls-tree":
                self.assertEqual(args, ("-rz", COMMIT))
                return b"".join(("100644 blob abc\t"+name+"\0").encode() for name in files)
            self.assertEqual((cmd,*args[:3]), ("archive","--format=zip",COMMIT,"--"))
            data = io.BytesIO()
            with ZipFile(data, "w") as z:
                for name in args[3:]:
                    z.writestr(name, files[name])
            return data.getvalue()
        with patch.object(p, "git", git):
            self.assertEqual(p.source("HEAD"), (VERSION, COMMIT, files))
            for name in ("Campaign/party_gear.py", "Launcher/auto_return.py", p.CAMPAIGN_TEAM, *p.OORT_UI):
                with self.subTest(name=name), patch.dict(files), self.assertRaisesRegex(ValueError, "required"):
                    del files[name]
                    p.source("HEAD")

    def test_incomplete_checkout_fails_before_dependency_access(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            plan = p.PREP["plan"]
            with patch.dict(plan.__globals__, ROOT=root):
                for name in p.PREP["SOURCE_FILES"]:
                    path = root/name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b"source")
                for name in MODULES:
                    path = root/name
                    path.unlink()
                    for missing in (True, False):
                        if not missing:
                            path.write_bytes(b"")
                        with self.subTest(path=name, missing=missing), self.assertRaisesRegex(ValueError, name):
                            plan(None, None, None)
                    path.write_bytes(b"source")


class ArchiveTests(TestCase):
    def setUp(self):
        self.out = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(p, "TREES", {"assets": PIN}))
        self.enterContext(patch.object(p, "REQUIRED", {"Start.py", "Launcher/Program.cs"}))
        self.archive = self.out/"offline.zip"
        self.folder = self.out/p.release(VERSION, COMMIT)
        self.files = {"Start.py": f"VERSION='{VERSION}'\n".encode(), p.EXE: b"stub", ASSET: TABLE, p.CARE: p.DEFAULTS}

    def pack(self, *, omit=None, extra=None, bad_hash=False, version=VERSION, commit=COMMIT):
        records = {key: [len(v), p.sha(v)] for key, v in self.files.items()}
        if bad_hash:
            records["Start.py"][1] = "0"*64
        with ZipFile(self.archive, "w") as z:
            for name, data in self.files.items():
                if name != omit:
                    z.writestr(name, data)
            if extra:
                z.writestr(extra, b"extra")
            z.writestr(p.MANIFEST, json.dumps(dict(format=1, version=version, commit=commit, files=records)))
        return hashlib.sha256(self.archive.read_bytes()).hexdigest()

    def test_verify_is_read_only_install_is_fresh_and_rollback_preserves_both(self):
        digest = self.pack()
        self.assertEqual(p.verify(self.archive, digest), self.folder.name)
        self.assertFalse(self.folder.exists())
        target = p.verify(self.archive, digest, self.out)
        self.assertEqual(target, self.folder)
        for name in p.EMPTY:
            self.assertEqual(list((target/name).iterdir()), [])
        self.assertEqual(json.loads((target/p.CARE).read_bytes()),
                         {"lanterns": False, "grails": False, "embers": False})
        previous = target/"config"/"local.json"
        previous.write_bytes(b"kept")
        with self.assertRaisesRegex(ValueError, "outside"):
            p.verify(self.archive, digest, target / "config")
        with self.assertRaisesRegex(ValueError, "preserved"):
            p.verify(self.archive, digest, self.out)
        newer = p.verify(self.archive, self.pack(commit="b"*40), self.out)
        self.assertNotEqual(target, newer)
        self.assertEqual(previous.read_bytes(), b"kept")
        self.assertEqual(list((newer/"config").iterdir()), [])

    def test_legacy_archive_retains_its_name_only_with_reviewed_original_art(self):
        self.enterContext(patch.object(p, "REQUIRED", p.REQUIRED | p.OORT_UI))
        self.enterContext(patch.object(p, "LEGACY_BG_SHA", p.sha(b"reviewed")))
        self.files[p.LEGACY_EXE] = self.files.pop(p.EXE)
        self.files[p.LEGACY_BG] = b"reviewed"
        self.files["Start.py"] = b"VERSION='1.0.0'\n"
        original = "FGO-New-Era-1.0.0-aaaaaaaaaaaa-win-x64"
        digest = self.pack(version="1.0.0")
        self.assertEqual(p.verify(self.archive, digest), original)
        installed = p.verify(self.archive, digest, self.out)
        self.assertEqual(installed, self.out/original)
        self.assertTrue((installed/p.LEGACY_EXE).is_file())
        with self.assertRaisesRegex(ValueError, "outside"):
            p.any_local_dir(installed/"config")
        with self.assertRaisesRegex(ValueError, "Mixed release"):
            p.verify(self.archive, self.pack(version="1.0.1"))
        for name in (p.EXE, p.LEGACY_BG, *p.OORT_UI):
            with self.subTest(name=name), patch.dict(self.files, {name:b"foreign"}), self.assertRaises(ValueError):
                p.verify(self.archive, self.pack(version="1.0.0"))
        del self.files[p.LEGACY_BG]
        with self.assertRaisesRegex(ValueError, "required"):
            p.verify(self.archive, self.pack(version="1.0.0"))

    def test_new_package_rejects_legacy_banner_and_multiple_launchers(self):
        self.enterContext(patch.object(p, "REQUIRED", p.REQUIRED | p.OORT_UI))
        self.files.update({name: b"stub" for name in p.OORT_UI})
        self.assertEqual(p.verify(self.archive, self.pack()), self.folder.name)
        for name in (p.LEGACY_EXE, p.LEGACY_BG):
            with self.subTest(name=name), patch.dict(self.files, {name:b"extra"}), self.assertRaises(ValueError):
                p.verify(self.archive, self.pack())
        for name in p.OORT_UI:
            with self.subTest(name=name), patch.dict(self.files), self.assertRaisesRegex(ValueError, "required"):
                del self.files[name]
                p.verify(self.archive, self.pack())
        with patch.dict(self.files, {p.EXE:b""}), self.assertRaisesRegex(ValueError, "required"):
            p.verify(self.archive, self.pack())

    def test_wrong_checksum_and_bad_manifest_leave_no_partial_folder(self):
        self.pack()
        with self.assertRaisesRegex(ValueError, "checksum"):
            p.verify(self.archive, "0"*64, self.out)
        for args in (dict(omit="Start.py"), dict(extra="teams/local.json"), dict(bad_hash=True),
                     dict(version="../1.0"), dict(extra="../over"), dict(extra="start.py")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                p.verify(self.archive, self.pack(**args), self.out)
            self.assertEqual(list(self.out.iterdir()), [self.archive])

    def test_current_release_requires_all_modules_and_consistent_identity(self):
        self.enterContext(patch.object(p, "REQUIRED", p.REQUIRED | MODULES))
        self.files.update({path: b"module" for path in MODULES})
        self.files[p.CAMPAIGN_TEAM] = DEFINITION
        self.assertEqual(p.verify(self.archive, self.pack()), p.release(VERSION, COMMIT))
        for name in MODULES:
            # Remove both the file and its otherwise valid manifest entry.
            with self.subTest(path=name), patch.dict(self.files):
                del self.files[name]
                with self.assertRaisesRegex(ValueError, "required"):
                    p.verify(self.archive, self.pack())
                self.files[name] = b""
                with self.assertRaisesRegex(ValueError, "required"):
                    p.verify(self.archive, self.pack())
        with self.assertRaisesRegex(ValueError, "metadata"):
            p.verify(self.archive, self.pack(version="1.2.3"))
        for name in ("Launcher/Privacy.py","Care/care/BondBanner.py","config/agent.json"):
            with patch.dict(self.files, {name:b"mixed"}), self.assertRaises(ValueError):
                p.verify(self.archive, self.pack())

    def test_campaign_definition_ships_without_local_team_or_fingerprint(self):
        self.enterContext(patch.object(p, "REQUIRED", p.REQUIRED | {p.CAMPAIGN_TEAM}))
        self.files[p.CAMPAIGN_TEAM] = b'{"owner":"edited"}'
        with self.assertRaisesRegex(ValueError, "Unreviewed campaign"):
            p.verify(self.archive, self.pack(), self.out)
        self.files[p.CAMPAIGN_TEAM] = DEFINITION
        target = p.verify(self.archive, self.pack(), self.out)
        self.assertEqual((target/p.CAMPAIGN_TEAM).read_bytes(), DEFINITION)
        self.assertEqual(list((target/"teams").iterdir()), [])
        self.assertFalse((target/"Campaign/medusa.npz").exists())

    def test_installed_check_uses_trusted_metadata_and_ignores_local_data(self):
        digest = self.pack()
        target = p.verify(self.archive, digest, self.out)
        (target / p.MANIFEST).write_bytes(b"{}")
        (target / "config" / "prefs.json").write_bytes(b"private")
        self.assertEqual(p.verify(self.archive, digest, installed=target), target.name)
        (target / "Start.py").write_bytes(b"wrong")
        with self.assertRaisesRegex(ValueError, "missing or changed"):
            p.verify(self.archive, digest, installed=target)
        self.assertEqual((target / "config" / "prefs.json").read_bytes(), b"private")

    def test_link_entries_unsafe_defaults_and_unapproved_data_are_rejected(self):
        link = ZipInfo("file.py")
        link.external_attr = 0o120777 << 16
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            p.verify(self.archive, self.pack(extra=link), self.out)
        for name, data, message in ((p.CARE, b'{"grails":true}', "settings"), (ASSET, b"[1]", "snapshot"),
                                    ("assets/atlas/99.png", b"unknown", "snapshot"),
                                    ("captures/private.png", b"private", "path")):
            with self.subTest(name=name), patch.dict(self.files, {name: data}):
                with self.assertRaisesRegex(ValueError, message):
                    p.verify(self.archive, self.pack(), self.out)
            self.assertFalse(self.folder.exists())

    def test_build_refuses_dependency_change_between_preflight_and_write(self):
        stub = self.out/"fixture"
        stub.write_bytes(TABLE)
        def compile_launcher(folder, files):
            stub.write_bytes(b"{}")
            return b"stub"
        with patch.object(p, "dependencies", lambda _: [(ASSET, stub, len(TABLE))]), \
             patch.object(p, "source", lambda _: (VERSION, COMMIT, {"Start.py": b"stub"})), \
             patch.object(p, "launcher", compile_launcher):
            with self.assertRaisesRegex(ValueError, "changed"):
                p.build("HEAD", self.out)
        self.assertEqual(list(self.out.iterdir()), [stub])


if __name__ == "__main__":
    main()
