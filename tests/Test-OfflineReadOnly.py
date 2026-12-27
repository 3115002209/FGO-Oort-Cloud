"""Exercise native team maintenance on throwaway profiles only."""
from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def isolated(event, args):
    if event in {"socket.connect", "socket.bind", "subprocess.Popen", "os.system", "os.startfile"}:
        raise AssertionError("external access")
    if event in {"open","os.listdir","os.scandir"} and isinstance(args[0], str):
        path = Path(args[0]).absolute()
        if any(path.is_relative_to(ROOT / name) for name in ("config", "teams", "runs", "captures")):
            raise AssertionError("tests require isolated data")


sys.addaudithook(isolated)
import Start

entry = Start.prepare()
from Campaign import campaign, rotation
from witchalice_app.api_error import ApiError
from witchalice_app.teams import OLD_EXAMPLE, file_for


class OfflineTeamTests(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.folder = self.base / "teams"
        self.files = ["Fixture A.json", "Fixture B.json"]

    def app(self, **options):
        app = Start.offline(entry, self.base, **options)
        self.addCleanup(app.close)
        self.assertFalse(app.store.snapshot()["devices"])
        return app

    def lines(self):
        return {p.name:(p.read_bytes(),p.stat().st_mtime_ns,p.stat().st_ino)
                for p in self.folder.iterdir() if p.is_file()}

    def settled(self):
        self.folder.mkdir()
        data = json.loads((campaign.BASE / campaign.TEAM_FILE).read_bytes())
        self.assertEqual(data["servants"][4], "徐福")
        data["sim"] = {"known":[None]*4 + [{"name":"徐福","bondLevel":8}]}
        for file in self.files:
            data["name"] = Path(file).stem
            (self.folder/file).write_text(json.dumps(data), encoding="utf8")
        source = self.app(read_only=False)
        device = "offline:watch"
        source.workers[device] = object()
        self.addCleanup(source.workers.clear)
        entries = [dict(team=file, times=5, here=True, apples=["gold"]) for file in self.files]
        active = rotation.Rotation(source, device, entries, False)
        active.authorize(dict(expectedAccount=source.accounts.active_id, allowEdit=True,
                              expectedScope=rotation.context(source,device)[2],
                              expectedStamps={file:source.teams.stamp(file) for file in self.files}))
        team = active.candidate.team
        # This is the actual engine's settlement writer. It advances the owned
        # fifth card in roster.json while the authorized team still stores 8.
        levels = [None]*3 + [dict(level=9, cap=10, max=0, fill=0), None]
        self.assertTrue(source.roster.note("bond", {"levels":levels, "next":[]}, team))
        active.check_files()
        return source, active

    def test_offline_inspection_during_rotation_cannot_change_authorized_files(self):
        source, active = self.settled()
        before = self.lines()
        for options in ({}, {"read_only":True}):
            other = self.app(**options)
            self.assertEqual(other.accounts.active_id, source.accounts.active_id)
            self.assertEqual(other.call("era.status", {})["version"], Start.VERSION)
            for file in self.files:
                saved = other.teams.read(file)
                self.assertEqual(saved["sim"]["known"][4]["bondLevel"], 8)
                row, = other.known_bond(other.teams.get(file))
                self.assertEqual((row["name"],row["place"],row["level"],row["from"]), ("徐福",5,9,"results"))
            self.assertEqual(self.lines(), before)
            active.check_files()

        # An explicit edit is still a real conflict. No stamp is reconciled.
        changed = deepcopy(source.teams.read(self.files[0]))
        changed["run"]["times"] = 37
        other.teams.save(self.files[0], changed, replace=True)
        with self.assertRaises(ApiError):
            active.check_files()

    def test_native_constructor_reproduces_original_stamp_conflict(self):
        _, active = self.settled()
        before = self.lines()
        self.app()
        normal = self.app(read_only=False)
        self.assertIs(type(normal), entry.App)
        self.assertNotEqual(before, self.lines())
        for file in self.files:
            expected = json.loads(before[file][0])
            expected["sim"]["known"][4]["bondLevel"] = 9
            self.assertEqual(normal.teams.read(file), expected)
        with self.assertRaises(ApiError):
            active.check_files()

    def test_offline_initialization_neither_renames_nor_upgrades_a_team(self):
        self.folder.mkdir()
        data = json.loads((campaign.BASE / campaign.TEAM_FILE).read_bytes())
        data["name"] = "Display name"
        (self.folder/"legacy.json").write_text(json.dumps(data), encoding="utf8")
        (self.folder/file_for(OLD_EXAMPLE["name"])).write_text(json.dumps(OLD_EXAMPLE), encoding="utf8")
        before = self.lines()
        app = self.app()
        self.assertEqual(len(app.store.snapshot()["teams"]), 2)
        self.assertEqual(self.lines(), before)

    def test_no_default_team_or_downgrade_by_false_like_option(self):
        for value in (None, 0, "false"):
            with self.assertRaises(TypeError):
                self.app(read_only=value)
        self.assertFalse(self.folder.exists())
        app = self.app()
        self.assertEqual(app.store.snapshot()["teams"], [])
        self.assertFalse(self.folder.exists())


if __name__ == "__main__":
    unittest.main()
