"""Strictly synthetic offline upgrade tests. Does not inspect installed accounts or processes."""
from __future__ import annotations

import contextlib
import argparse
import ctypes
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from unittest import TestCase, main
from unittest.mock import patch
import uuid
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("migration", ROOT / "tools/Migrate.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
p = m.portable
ASSET = "assets/atlas/userdata/CN/servants.json"
PIN = p.sha(f"{ASSET}\0{2}\0{p.sha(b'[]')}\n".encode())
SECRET = "synthetic-leak-canary"
AT = "2025-06-03T11:11:11"
STAMP = "toplogin-20250603-111111"
SNAP = STAMP + ".parsed.json"
TEAM = "合成测试.json"
COMMIT = "e"*40
VERSION = "1.0.0"
FULL_PACKAGE = None


def put(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(m.encode(obj))


def read(path):
    return json.loads(path.read_bytes())


def files(folder):
    return {p.relative_to(folder): p.read_bytes() for p in folder.rglob("*") if p.is_file()}


class Migration(TestCase):
    def setUp(self):
        self.temp = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.source, self.out = self.temp/"旧版", self.temp/"并排"
        self.out.mkdir()
        self.target = self.out/p.release(VERSION, COMMIT)
        self.archive = self.temp/"offline.zip"
        self.index = self.source/"config/accounts.json"
        self.a = self.source/"config/accounts/alpha"
        self.b = self.source/"config/accounts/beta"
        self.b.mkdir(parents=True)
        self.pol = self.a/"care-policy-CH.json"
        self.spent = self.a/"care-spend-CH.json"
        self.snap = self.a/"sniffs"/SNAP
        self.team = self.source/"teams"/TEAM
        full = FULL_PACKAGE if self._testMethodName=="test_native_engine_accepts_synthetic_migrated_datasets" else None
        if not full:
            self.enterContext(patch.object(p, "TREES", {"assets": PIN}))
            self.enterContext(patch.object(p, "REQUIRED", {"Start.py", "Launcher/Program.cs"}))
        self.enterContext(patch.object(m, "GUI", "Local\\SyntheticMigration."+uuid.uuid4().hex))
        self.images = self.enterContext(patch.object(m, "_proc_images", return_value=[]))
        if full:
            self.archive, self.digest=full
            folder,records=m.package(self.archive,self.digest)
            self.assertGreater(len(records),100000)
            self.target=self.out/folder
        else:
            self.digest = self.pack()
        (self.source/p.EXE).write_bytes(b"stub")
        (self.source/"Start.py").write_bytes(b"raise SystemExit('never execute the old app')")
        account = dict(id="alpha", name="合成甲", server="CH", userId="123", userName="测试",
                       createdAt=AT, updatedAt=AT, lastImport={"file": SECRET}, token=SECRET)
        put(self.index, dict(format="witchalice.accounts", version=1, activeId="alpha",
                             accounts=[account, dict(account, id="beta", userId="456", name="合成乙")]))
        put(self.pol, dict(version=1, owner="alpha", switches=dict.fromkeys(m.KINDS, True),
                            limits=dict(embers=400, grails=4, lanterns=1),
                            post=dict(box="feed", cap="lantern", nine="suggest", at15="pause")))
        events = [dict(id=str(i)*32, kind="embers", state=state, count=2, at=AT)
                  for i, state in enumerate(("reserved", "submitted", "uncertain"))]
        put(self.spent, dict(version=1, owner="alpha", events=events,
                             days={AT[:10]: dict(embers=100, grails=0, lanterns=0)}))
        put(self.b/self.pol.name, dict(read(self.pol), owner="beta", limits=dict.fromkeys(m.KINDS, 0)))
        put(self.a/"care-bond15-CH.json", dict(version=1, server="CH", ids=[100100]))
        put(self.a/"roster.json", dict(format="witchalice.roster", version=1, master={}, meta={"secret": SECRET},
                                        servants={"CH": {"测试兵": dict(bondLevel=15, bondCap=15, bondFrom="results",
                                                                       bondAt=AT, bondDoubt=[14, 15])}}))
        put(self.snap, dict(account=dict(userId="123", server="CH", friendCode=SECRET),
                            summary=dict(servants=1, craftEssences=1, collection=1, salvaged=False, userId="123"),
                            servants=[dict(kind="servant", id=1, svtId=100100, storage=False, lv=90, np=2,
                                           skills=[1, 3, 5], status=0, limitCount=4, isLock=True, private=SECRET)],
                            craft_essences=[dict(kind="ce", id=2, svtId=9400001, storage=True, lv=20, limitCount=4)],
                            collection=[dict(svtId=100100, friendshipRank=14)], gacha=SECRET))
        put(self.team, dict(format="witchalice.team", version=1, name="测试兵", server="CH", eraReviewRequired=True,
                            support=dict(pick="first"), plan={"waves": []}, editParty=True, memo=SECRET,
                            run=dict(times=0, apples=["quartz", "gold"], lanterns=[6]*6, stop=dict(bondMax=False),
                                     revive=True, commandSeal=True, swapOn=True, teapot=True)))
        for file in ("config/agent.json", "config/devices.json", "Care/care-settings.json", "runs/private.json",
                     "config/history.json", "captures/me.png", "teams/support.png", "config/settings.json",
                     "config/accounts/alpha/sniffs/" + STAMP + ".txt", "config/accounts/alpha/sniffs/" + STAMP + ".meta.json",
                     "config/accounts/alpha/sniffs/toplogin-20250503-111111.parsed.json",
                     "config/accounts/alpha/recovery-private.json", "config/accounts/alpha/old.log"):
            put(self.source/file, {"private": SECRET})

    def pack(self, extra=None):
        content = {ASSET: b"[]", "Start.py": f"VERSION='{VERSION}'".encode(), p.EXE: b"stub", p.CARE: p.DEFAULTS}
        if extra:
            content[extra] = b"malicious"
        with ZipFile(self.archive, "w") as z:
            for name, data in content.items():
                z.writestr(name, data)
            z.writestr(p.MANIFEST, m.encode(dict(format=1, version=VERSION, commit=COMMIT,
                           files={k: [len(v), p.sha(v)] for k, v in content.items()})))
        return p.sha(self.archive.read_bytes())

    def run_tool(self, code=None, **updates):
        args = dict(source=self.source, archive=self.archive, digest=self.digest, into=self.out, apply=code)
        with contextlib.redirect_stdout(io.StringIO()):
            return m.migrate(**(args | updates))

    def blocked(self, code=None, **updates):
        with self.assertRaises((OSError, ValueError, KeyError)):
            self.run_tool(code, **updates)
        self.assertEqual(list(self.out.iterdir()), [])

    def test_preview_and_commit_preserve_owners_ledgers_and_legacy_files(self):
        before = files(self.source)
        counts, code = self.run_tool()
        self.assertEqual(counts, dict(accounts=2, snapshots=1, policies=2, ledgers=1, teams=1))
        self.assertEqual(list(self.out.iterdir()), [])
        self.assertEqual(self.run_tool(code), (counts, code))
        self.assertEqual(files(self.source), before)
        self.assertEqual(list(self.out.iterdir()), [self.target])
        out = self.target/"config/accounts"
        self.assertEqual(read(out/"alpha"/self.spent.name), read(self.spent))
        self.assertEqual(read(out/"beta"/self.pol.name)["limits"], dict.fromkeys(m.KINDS, 0))
        saved = read(out/"alpha"/self.pol.name)
        self.assertEqual(saved["limits"], read(self.pol)["limits"])
        self.assertEqual(saved["switches"], dict.fromkeys(m.KINDS, False))
        self.assertEqual(saved["post"], dict(box="pause", cap="pause", nine="suggest", at15="pause"))
        self.assertEqual(read(out/"alpha/sniffs"/SNAP)["craft_essences"][0]["storage"], True)
        self.assertEqual(read(out/"alpha/care-bond15-CH.json")["ids"], [100100])
        self.assertEqual(read(self.target/"config/accounts.json")["activeId"], "alpha")
        self.assertEqual(read(self.target/p.CARE), dict.fromkeys(m.KINDS, False))
        self.assertNotIn(SECRET.encode(), b"".join(files(self.target).values()))
        team = read(self.target/"teams"/TEAM)
        self.assertTrue(team["eraReviewRequired"])
        self.assertFalse(team["editParty"])
        self.assertEqual(team["run"], dict(times=1, apples=[], stop=dict(bondMax=True), lanterns=[0]*6,
                                          teapot=False, stormpod=False, swapAuto=False, swapOn=False, leftoverAp=False))
        self.assertEqual(m.collect(self.target)[0], counts)  # another upgrade remains possible

    def test_old_brand_can_migrate_to_new_launcher_without_copying_executables(self):
        (self.source/p.EXE).rename(self.source/p.LEGACY_EXE)
        before = files(self.source)
        counts, code = self.run_tool()
        self.assertEqual(self.run_tool(code), (counts, code))
        self.assertEqual(files(self.source), before)
        self.assertTrue((self.target/p.EXE).is_file())
        self.assertFalse((self.target/p.LEGACY_EXE).exists())
        self.assertEqual(m.collect(self.target)[0], counts)

    def test_missing_or_ambiguous_launcher_rejected(self):
        (self.source/p.LEGACY_EXE).write_bytes(b"stub")
        self.blocked()
        (self.source/p.EXE).unlink()
        (self.source/p.LEGACY_EXE).unlink()
        self.blocked()

    def test_replacement_rules_survive_without_transferring_launch_consent(self):
        policy = read(self.pol)
        policy["post"].update(nine="replace", at15="allow")
        policy["bondRulesV2"] = True
        put(self.pol, policy)
        local = self.a/"era-replace-nine.json"
        put(local, {"nine":"replace","quest":123,"teams":["a.json","b.json"]})
        before = files(self.source)
        self.run_tool(self.run_tool()[1])
        out = self.target/"config/accounts/alpha"
        self.assertEqual(files(self.source), before)
        self.assertEqual(read(out/self.pol.name)["post"]["nine"], "replace")
        self.assertEqual(read(out/self.pol.name)["post"]["at15"], "allow")
        self.assertTrue(read(out/self.pol.name)["bondRulesV2"])
        self.assertFalse((out/local.name).exists())

    def test_native_engine_accepts_synthetic_migrated_datasets(self):
        sys.path[:0] = [str(ROOT), str(ROOT/"Care")]
        import engine
        engine.prepare()
        from care import settings
        from witchalice_app.accounts import AccountManager
        from witchalice_app import sniff_login
        from witchalice.files.team import parse
        data = {"cache": {"replaced": {"userGame": [dict(userId="123", server="CH")],
                "userSvt": [dict(id=1, svtId=100100, lv=90, limitCount=4, treasureDeviceLv1=1),
                            dict(id=2, svtId=9400001, lv=1, limitCount=0)]}}}
        put(self.snap, sniff_login.parse_data(data, use_atlas=False))
        old=files(self.source)
        self.run_tool(self.run_tool()[1])
        self.assertEqual(files(self.source),old)
        self.assertFalse(any(SECRET.encode() in raw for name in ('config','teams') for raw in files(self.target/name).values()))
        accounts = AccountManager(str(self.target/"config"))
        self.assertEqual(accounts.active_id, "alpha")
        h = settings.History.bind(self.target, accounts, "alpha", "CH")
        self.assertEqual(settings._ledger(h)[1], read(self.spent))
        self.assertFalse(any(settings.switches(h).values()))
        self.assertEqual(h.known({}), {100100})
        team = parse(read(self.target/"teams"/TEAM))
        self.assertEqual((team.times, team.apples, team.bond_stop), (1, (), True))

    def test_running_gui_mcp_and_late_restart_blocked(self):
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.CreateMutexW.restype = ctypes.c_void_p
        handle = k.CreateMutexW(None, False, m.GUI)
        self.assertTrue(handle)
        try:
            self.blocked()
        finally:
            k.CloseHandle(ctypes.c_void_p(handle))
        for exe in (self.source/"runtime/python.exe", self.source/"runtime/pythonw.exe",
                    self.temp/p.EXE, self.temp/p.LEGACY_EXE):
            self.images.return_value = [exe]
            self.blocked()
        self.images.return_value = []
        code = self.run_tool()[1]
        self.images.side_effect = [[], [], [], [], [self.source/"runtime/pythonw.exe"]]
        self.blocked(code)

    def test_path_traversal_unc_ads_names_and_overlap(self):
        for bad in ("../oops", "../x", "a/b", r"a\b", "CON", "name:stream", "", "NUL", "a "):
            data = read(self.index)
            data["accounts"][0]["id"] = bad
            put(self.index, data)
            self.blocked()
        for path in (self.source/"config"/"..", self.source/"config", self.source, "relative",
                     r"\\localhost\share", r"\\?\C:\device", str(self.temp)+":stream"):
            with self.subTest(path=path):
                with self.assertRaises(ValueError):
                    m.local(path) if path not in (self.source/"config", self.source) else self.run_tool(into=path)

    def test_linked_files_and_redirected_directories_are_rejected(self):
        outside = self.temp/"outside"
        outside.mkdir()
        original = self.snap.read_bytes()
        self.snap.rename(outside/SNAP)
        os.link(outside/SNAP, self.snap)
        self.blocked()
        self.snap.unlink()
        self.snap.parent.rename(self.a/"kept-original-sniffs")
        # A synthetic directory junction works even without symlink privileges.
        subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                        "$ErrorActionPreference='Stop'; New-Item -ItemType Junction -Path $env:LINK -Target $env:ORIGIN | Out-Null"],
                       check=True, env=dict(os.environ, LINK=str(self.snap.parent), ORIGIN=str(outside)))
        self.blocked()
        self.assertEqual((outside/SNAP).read_bytes(), original)

    def test_changed_receipt_source_location_and_archive(self):
        code = self.run_tool()[1]
        self.blocked("0"*64)
        self.blocked(code, digest="0"*64)
        put(self.spent, dict(read(self.spent), days={AT[:10]: dict(embers=102, grails=0, lanterns=0)}))
        self.blocked(code)
        other = self.temp/"alternative"
        other.mkdir()
        self.blocked(self.run_tool()[1], into=other)
        self.assertEqual(list(other.iterdir()), [])
        for extra in ("../escape", "config/agent.json", "teams/extra.json", "START.PY"):
            self.blocked(digest=self.pack(extra))
        self.assertFalse((self.temp/"escape").exists())

    def test_latest_import_suffix_not_mtime_and_same_batch_ambiguity(self):
        newer = self.snap.with_name(STAMP+"-10.parsed.json")
        put(newer, read(self.snap))
        put(self.snap.with_name(STAMP+"-9.parsed.json"), dict(wrong=True))
        os.utime(newer, (1, 1))
        _, result, _ = m.collect(self.source)
        self.assertIn(newer.relative_to(self.source).as_posix(), result)
        self.assertNotIn(self.snap.relative_to(self.source).as_posix(), result)
        put(self.snap.with_name(STAMP+"-010.parsed.json"), read(self.snap))
        self.blocked()

    def test_protection_fields_are_never_lost_or_authorized(self):
        data = read(self.snap)
        data["servants"][0].update(status=6, canEnhance=False, canGrail=False)
        put(self.snap, data)
        _, result, _ = m.collect(self.source)
        card = json.loads(result[self.snap.relative_to(self.source).as_posix()])["servants"][0]
        self.assertEqual((card["status"], card["canEnhance"], card["canGrail"]), (6, False, False))
        data = read(self.team)
        del data["eraReviewRequired"]
        data["plan"] = dict(waves=[dict(turns=[{"do": [{"spell": "heal"}]}])])
        self.assertTrue(m.team(data)["eraReviewRequired"])
        for field in (dict(spell="revive"), dict(command_seal=True), dict(apples=["quartz"]),
                      dict(mcp_token=SECRET), dict(apiKey=SECRET), {"__proto__": {}}):
            with self.assertRaises(m.Rejected):
                m.team(dict(data, sim=field))

    def test_wrong_account_server_partial_import_and_duplicate_ids(self):
        for path, changes in ((self.index, dict(activeId="unknown")),
                              (self.index, {"accounts": [read(self.index)["accounts"][0]]*2}),
                              (self.pol, dict(owner="beta")), (self.spent, dict(owner="beta")),
                              (self.snap, dict(account=dict(server="JP", userId="123"))),
                              (self.snap, dict(account=dict(server="CH", userId="456"))),
                              (self.snap, dict(complete=False)), (self.snap, dict(collection=[])),
                              (self.snap, dict(summary=dict(read(self.snap)["summary"], salvaged=True)))):
            original = read(path)
            put(path, original | changes)
            self.blocked()
            put(path, original)
        put(self.snap.with_name("toplogin-20250603-111112.txt"), {"new": True})
        self.blocked()

    def test_malformed_budget_ledger_and_team_rejected(self):
        logs = read(self.spent)["events"]
        for path, changes in ((self.pol, dict(limits=dict.fromkeys(m.KINDS, True))),
                              (self.pol, dict(limits=dict.fromkeys(m.KINDS, 100000))),
                              (self.spent, dict(events=logs+logs)), (self.spent, dict(days={})),
                              (self.spent, dict(events=[dict(logs[0], count=-2)])),
                              (self.spent, dict(days={AT[:10]: dict(embers=5, grails=2, lanterns=4)})),
                              (self.team, dict(quest=dict(route="../external"))),
                              (self.team, dict(support=dict(ce=r"C:\outside"))),
                              (self.team, dict(sim=dict(accessToken=SECRET)))):
            original = read(path)
            put(path, original | changes)
            self.blocked()
            put(path, original)
        self.spent.write_bytes(b'{"version":1,"version":1}')
        self.blocked()

    def test_target_race_and_existing_destination_never_overwritten(self):
        code = self.run_tool()[1]
        original = m.verify_stage
        def race(*args):
            original(*args)
            self.target.mkdir()
            (self.target/"kept").write_bytes(b"immutable")
        with patch.object(m, "verify_stage", side_effect=race), self.assertRaises(m.Rejected):
            self.run_tool(code)
        with self.assertRaises(m.Rejected):
            self.run_tool(code)
        self.assertEqual(files(self.target), {Path("kept"): b"immutable"})
        self.assertEqual(list(self.out.iterdir()), [self.target])

    def test_staging_tampering_and_disk_failure_roll_back(self):
        code = self.run_tool()[1]
        before = files(self.source)
        original = m.write
        for what in ("extra", "output", "static", "disk", "interrupt"):
            def broken(stage, output):
                original(stage, output)
                if what == "interrupt":
                    raise KeyboardInterrupt
                if what == "disk":
                    raise OSError("simulated")
                path = {"extra": "config/agent.json", "output": "config/accounts.json", "static": "Start.py"}[what]
                (stage/path).write_bytes(b"modified")
            with self.subTest(what=what), patch.object(m, "write", side_effect=broken):
                with self.assertRaises((ValueError, OSError, KeyboardInterrupt)):
                    self.run_tool(code)
                self.assertEqual(list(self.out.iterdir()), [])
                self.assertEqual(files(self.source), before)

    def test_source_changed_before_publish_and_redacted_error(self):
        code = self.run_tool()[1]
        original = m.write
        def change(stage, output):
            original(stage, output)
            put(self.pol, dict(read(self.pol), limits=dict.fromkeys(m.KINDS, 0)))
        with patch.object(m, "write", side_effect=change):
            self.blocked(code)
        self.assertEqual(read(self.pol)["limits"]["embers"], 0)
        args = ["test", "--source", str(self.source), "--archive", str(self.archive),
                "--sha256", self.digest, "--into", str(self.out)]
        with patch.object(sys, "argv", args), patch.object(m, "collect", side_effect=ValueError(SECRET)):
            with self.assertRaises(SystemExit) as exc:
                m.main()
            self.assertNotIn(SECRET, str(exc.exception))


if __name__ == "__main__":
    parser=argparse.ArgumentParser(add_help=False)
    parser.add_argument('--full-package',type=Path)
    parser.add_argument('--sha256')
    options,argv=parser.parse_known_args()
    if options.full_package or options.sha256:
        if not (options.full_package and options.sha256):
            parser.error('--full-package and --sha256 are both required')
        FULL_PACKAGE=(options.full_package.absolute(),options.sha256)
    main(verbosity=2,argv=[sys.argv[0],*argv])
