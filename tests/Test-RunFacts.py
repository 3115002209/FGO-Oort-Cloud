"""Synthetic Oort event streams only. No client or device required."""
import contextlib
import io
import json
from pathlib import Path
import runpy
import tempfile
import unittest


cli = runpy.run_path(str(Path(__file__).resolve().parents[1] / "tools/RunFacts.py"))


def recording(*events):
    return dict(format="witchalice.recording", version=1, timeline=list(events), about="private")


def run(n):
    return dict(kind="event", event="run", runs=n)


support = dict(kind="event", event="support", level=104, np=3, skills=[8, 7, 10],
               refreshes=0, name="private", userId=999999)
bond = dict(kind="event", event="bond", next=[345, None, 12345, 900, 1],
            levels=[dict(level=8, name="private"), None, dict(level=0), dict(level=12), dict(level=7)])


class RunFacts(unittest.TestCase):
    def rows(self, *events):
        return list(cli["facts"](recording(*events)))

    def test_cli_outputs_only_whitelisted_facts_and_does_not_write(self):
        data = recording(support, dict(support, kind="tap", level=20), bond, run(7),
                         run(7), run(9), support, bond)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp).resolve() / "recording.json"
            raw = json.dumps(data).encode("utf-8-sig")
            path.write_bytes(raw)
            output = io.StringIO()
            with contextlib.redirect_stdout(output):
                cli["main"]([str(path)])
            self.assertEqual(path.read_bytes(), raw)
            self.assertEqual(list(path.parent.iterdir()), [path])
        self.assertEqual([json.loads(line) for line in output.getvalue().splitlines()], [
            dict(runs=7, level=104, np=3, skills=[8, 7, 10], refreshes=0,
                 bondLevels=[8, None, 0, 12, 7], bondNext=[345, None, 12345, 900, 1]),
            dict(runs=9, level=None, np=None, skills=[None]*3, refreshes=None,
                 bondLevels=[None]*5, bondNext=[None]*5)])

    def test_conflicts_do_not_recover_on_a_third_observation(self):
        other = dict(support, np=1, skills=[8, 6, 10])
        changed = dict(bond, next=[345, 1, 12345, 0, 1])
        row, = self.rows(support, other, support, bond, changed, bond, run(1))
        self.assertIsNone(row["np"])
        self.assertEqual(row["skills"], [8, None, 10])
        self.assertEqual(row["bondNext"], [345, None, 12345, None, 1])

    def test_attempt_and_completion_boundaries(self):
        first, second, third = self.rows(bond, support, run(1), support, run(1), run(2),
                                         support, run(True), bond, run(3))
        self.assertEqual(first["level"], 104)
        self.assertEqual(first["bondLevels"], [None]*5)
        self.assertIsNone(second["level"])
        self.assertIsNone(third["level"])
        self.assertEqual(third["bondNext"], bond["next"])

    def test_bad_values_and_trimmed_arrays_are_not_reinterpreted(self):
        row, = self.rows(dict(support, level=True, np="5", skills=[1, 2], refreshes=-1),
                         dict(bond, levels=[{}, "9", dict(level=False), dict(level=16), []], next=[123]),
                         run(1))
        self.assertEqual(row, dict(runs=1, level=None, np=None, skills=[None]*3, refreshes=None,
                                   bondLevels=[None]*5, bondNext=[None]*5))

    def test_vectors_require_contiguous_settlements_and_drop_old_selections(self):
        def screen(key):
            return dict(kind='event', event='screen', id=key)
        cards = dict(kind='event', event='battle', screen='battle.cards', turn=1, wave=[1, 1])
        extra = dict(bond, levels=[None, dict(level=3), None, None, None],
                     next=[None, 567, None, None, None])
        rows = list(cli['facts'](recording(
            support, screen('support.list'), dict(support, level=92), screen('party'),
            cards, screen('results'), bond, screen('drops'), extra, run(1),
            support, run(2), cards, screen('drops'), run(4),
            dict(cards, turn=3), screen('drops'), run(5),
            dict(cards, wave=[1, 2]), screen('results'), run(6), run(6), support
        ), vector=True))
        self.assertEqual(rows, [
            [1, 1, 92, 3, 8, 7, 10, 0, 8, 3, 0, 12, 7, 345, 567, 12345, 900, 1],
            [5, 2] + [None]*16, [6] + [None]*17])

    def test_format_and_path_are_required(self):
        for bad in ([], {}, dict(format="other"), dict(version=True), dict(version=2), dict(timeline={})):
            with self.assertRaises(ValueError):
                list(cli["facts"](dict(recording(), **bad) if bad else bad))
        for path in ("recording.json", str(Path.cwd() / "other.json")):
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                cli["main"]([path])


if __name__ == "__main__":
    unittest.main()
