"""Offline status tests with synthetic files. Does not launch the app or any device."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import Start
from Launcher.privacy import owner
from care import integration, settings
from care.bond15 import History


class Status(unittest.TestCase):
    def setUp(self):
        temp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(temp).resolve()
        self.cfg = self.root / "config"
        self.folder = self.cfg / "accounts" / "one"
        self.ledger = self.folder / "care-bond15-CH.json"
        self.snapshot = self.folder / "sniffs" / "toplogin-20250101-000000.parsed.json"
        self.roster = self.folder / "roster.json"
        self.log = self.root / "runs" / "2025-01-02.json"
        self.legacy = self.cfg / "history.json"
        self.server = "CH"
        self.accounts = SimpleNamespace(active_id="one", account_dir=lambda key: self.cfg / "accounts" / key,
                                        get=lambda key: {"server": self.server})
        self.app = SimpleNamespace(data_dir=str(self.cfg), accounts=self.accounts)
        self.enterContext(patch.object(Start, "ROOT", self.root))
        self.enterContext(patch.object(Start, "_bond_cache", (None, ())))
        self.enterContext(patch.object(settings, "SETTINGS", self.root / "switches.json"))
        self.enterContext(patch.object(settings, "_last", {"phase":"idle", "message":"", "at":""}))
        self.enterContext(patch.object(integration, "_catalog", return_value={
            "甲":("101", 5), "乙":("102", 5), "丙":("103", 4)}))
        self.addCleanup(Start._history_rows.cache_clear)
        self.save(self.ledger, {"version":1, "server":"CH", "ids":[101]})
        self.save(self.roster, {"servants":{"CH":{}}})
        self.save(self.snapshot, {"servants":[{"svtId":102}],
                                  "collection":[{"svtId":102, "friendshipRank":14}]})
        self.save(self.log, {"tasks":[{"team":"recent", "started":"2025-01-02", "apples":{"gold":1},
                                      "bond":{"乙":{"level":15, "max":True, "cap":15}}}]})
        self.save(self.legacy, [{"team":"legacy", "started":"2025-01-01", "runs":1}])
        self.reads = Counter()
        read = Path.read_text

        def counted(path, *args, **kwargs):
            self.reads[path] += 1
            return read(path, *args, **kwargs)

        self.enterContext(patch.object(Path, "read_text", new=counted))

    def save(self, path, value, *, attributed=True):
        if path in (self.legacy,self.log) and attributed:
            for row in (value['tasks'] if isinstance(value,dict) else value):
                row.setdefault("eraOwner",owner(self.app))
        path.parent.mkdir(parents=True, exist_ok=True)
        before = path.stat().st_mtime_ns if path.exists() else 0
        path.write_text(json.dumps(value), encoding="utf-8")
        if before:
            # Even a same-size rewrite on a coarse local test filesystem.
            os.utime(path, ns=(before+2_000_000_000,)*2)

    def read(self):
        return Start.era_status(self.app)

    def test_only_inventory_pause_code_reaches_history(self):
        self.save(self.log, {"tasks":[
            dict(team="pause",status="failed",ended="box.paused",error={"detail":"private"},started="2025-01-03"),
            dict(team="budget",status="failed",ended="box.budget",started="2025-01-06"),
            dict(team="wrong",status="failed",ended="private-error",started="2025-01-04"),
            dict(team="done",status="done",ended="box.paused",started="2025-01-05")]})
        rows={row["team"]:row for row in self.read()["log"]}
        self.assertEqual(rows["pause"]["ended"],"box.paused")
        self.assertEqual(rows["budget"]["ended"],"box.budget")
        self.assertNotIn("ended",rows["wrong"])
        self.assertNotIn("ended",rows["done"])
        self.assertNotIn("private",json.dumps(rows))

    def test_poll_does_not_reparse_or_retain_mutable_responses(self):
        first = self.read()
        self.assertEqual(first["bond15"], {"accountId":"one", "server":"CH", "names":["甲"]})
        first["bond15"]["names"].append("乙")
        first["log"][0]["apples"]["gold"] = 9
        first["log"][0]["bond"]["乙"]["level"] = 0
        for _ in range(10):
            current = self.read()
            self.assertEqual(current["bond15"]["names"], ["甲"])
            self.assertEqual(current["log"][0]["apples"]["gold"], 1)
            self.assertEqual(current["log"][0]["bond"]["乙"]["level"], 15)
        for file in (self.ledger, self.roster, self.snapshot, self.log, self.legacy):
            self.assertEqual(self.reads[file], 1, file.name)

    def test_log_only_reloads_changed_source_and_preserves_attributed_rows(self):
        self.read()
        self.save(self.log, {"tasks":[{"team":"other", "started":"2025-01-03", "runs":4}]})
        current = self.read()
        self.assertEqual([r["team"] for r in current["log"]], ["other", "legacy"])
        self.assertTrue(all("accountId" not in row for row in current["log"]))
        self.assertEqual([self.reads[p] for p in (self.log, self.legacy, self.snapshot)], [2, 1, 1])
        self.log.unlink()
        self.assertEqual([r["team"] for r in self.read()["log"]], ["legacy"])

    def test_isolate_owner_and_separate_unassigned_legacy_rows(self):
        self.save(self.legacy,[dict(team='archive',runs=100),dict(team='unconfirmed',eraOwner=None),
                               dict(accountId='raw',team='private')],attributed=False)
        self.assertEqual([r['team'] for r in self.read()['log']],['recent'])
        self.assertEqual([r['team'] for r in Start.history(self.app,legacy=True)],['archive'])
        self.accounts.active_id='two'
        self.save(self.folder.parent/'two'/self.ledger.name,dict(version=1,server='CH',ids=[]))
        self.assertEqual(self.read()['log'],[])
        self.save(self.log,dict(tasks=[dict(team='own',runs=1,apples={'gold':1,'secret':'private'})]+[
            dict(team='other',eraOwner='wrong',started='2026-10-01') for _ in range(89)]))
        rows=self.read()['log']
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]['apples'],{'gold':1})
        self.assertNotIn('eraOwner',rows[0])
        self.accounts.get=lambda key:dict(server='CH',userId='1001')
        self.assertEqual(self.read()['log'],[])

    def test_changed_owner_during_read_cannot_publish_or_cache_other_rows(self):
        original=Start._history_rows
        def changed(*args):
            rows=original(*args)
            self.accounts.active_id='two'
            return rows
        with patch.object(Start,'_history_rows',changed):
            self.assertEqual(Start.history(self.app),[])

    def test_snapshot_roster_ledger_and_settings_invalidate(self):
        self.read()
        self.save(self.snapshot, {"servants":[{"svtId":102}],
                                  "collection":[{"svtId":102, "friendshipRank":15}]})
        self.assertEqual(set(self.read()["bond15"]["names"]), {"甲","乙"})
        self.save(self.roster, {"servants":{"CH":{"丙":{"bondLevel":15,"bondCap":15}}}})
        self.assertEqual(set(self.read()["bond15"]["names"]), {"甲","乙","丙"})
        self.save(self.ledger, {"version":1, "server":"CH", "ids":[]})
        self.assertEqual(set(self.read()["bond15"]["names"]), {"乙","丙"})
        self.save(self.snapshot.with_name("toplogin-20250102-000000.parsed.json"), {"servants":[]})
        self.assertEqual(self.read()["bond15"]["names"], ["丙"])
        self.save(settings.SETTINGS, {"lanterns": True})
        settings.report("watching", "就绪")
        current = self.read()
        self.assertTrue(current["switches"]["lanterns"])
        self.assertEqual(current["message"], "就绪")
        self.assertEqual(self.reads[self.log], 1)

    def test_account_and_server_switch_and_invalid_files(self):
        self.read()
        self.accounts.active_id = "two"
        self.save(self.folder.parent / "two" / self.ledger.name, {"version":1,"server":"CH","ids":[103]})
        self.assertEqual(self.read()["bond15"], {"accountId":"two", "server":"CH", "names":["丙"]})
        self.server = "JP"
        self.assertIsNone(self.read()["bond15"])
        self.server = "CH"
        self.accounts.active_id = "one"
        self.assertEqual(self.read()["bond15"]["names"], ["甲"])
        self.save(self.ledger, {"version":1, "server":"CH", "ids":[True]})
        self.assertIsNone(self.read()["bond15"])
        self.app.data_dir = str(self.root)
        with patch.object(History, "bind", side_effect=AssertionError("unexpected account access")) as bind:
            self.assertIsNone(self.read()["bond15"])
            bind.assert_not_called()

    def test_account_switch_during_read_never_publishes_previous_names(self):
        def switched(*args):
            self.accounts.active_id = "two"
            return {101}
        with patch.object(History, "known", side_effect=switched):
            self.assertIsNone(self.read()["bond15"])
        self.accounts.active_id = "one"
        self.assertEqual(self.read()["bond15"]["names"], ["甲"])

    def test_parallel_readers_share_projection(self):
        with ThreadPoolExecutor(max_workers=5) as workers:
            replies = list(workers.map(lambda _: Start.bond15(self.app), range(8)))
        self.assertEqual(self.reads[self.snapshot], 1)
        self.assertTrue(all(row["names"] == ["甲"] for row in replies))

    def test_history_bound_matches_global_newest_sixty(self):
        self.save(self.legacy, [{"started":f"{i:04d}", "runs":i} for i in range(180)])
        self.save(self.log, {"tasks":[{"started":"0300", "runs":300}]})
        self.assertEqual([row["runs"] for row in self.read()["log"]], [300,*range(179,120,-1)])
        self.log.write_text("{", encoding="utf-8")
        self.assertEqual(self.read()["log"][0]["runs"], 179)


if __name__ == "__main__":
    unittest.main(verbosity=2)
