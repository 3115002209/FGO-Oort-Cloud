"""Offline window wiring. Never open a real program, device or game."""
import sys
from pathlib import Path
from types import SimpleNamespace as NS
from unittest import TestCase, main
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from Launcher import raid_window as notice


class MainWindow(TestCase):
    def setUp(self):
        self.enterContext(patch.object(notice, "_main", None))
        self.enterContext(patch.object(notice, "_pending", False))
        self.bridge = NS(_background=Mock())
        self.view = Mock()
        self.worker = NS()

    def test_one_shot_is_not_history(self):
        self.assertEqual(notice.consume(), {"pending": False})
        notice.arm_startup()
        self.assertEqual(notice.consume(), {"pending": True})
        self.assertEqual(notice.consume(), {"pending": False})

    def test_background_and_minimized_routes(self):
        notice._restore(self.bridge, self.view)
        self.bridge._background.back.assert_called_once_with()
        self.view.show.assert_not_called()
        self.bridge._background.back.side_effect = RuntimeError()
        notice._restore(self.bridge, self.view)
        self.view.show.assert_called_once_with()
        self.view.restore.assert_called_once_with()
        self.view.show.side_effect = RuntimeError()
        notice._restore(NS(), self.view)

    def test_multiple_updates_open_main_only_once_per_run(self):
        event = dict(status="failed", ended="quest.closed")
        with patch.object(notice.threading, "Thread") as start:
            notice.notify(self.worker, event)
            start.assert_not_called()
            notice.bind(self.bridge, self.view)
            for state in ({}, dict(event, status="running"), dict(status="failed", ended="support.gone"),
                          dict(status="done", ended="rotation.next"),
                          dict(status="failed", error={"detail": "quest.closed"})):
                notice.notify(self.worker, state)
            start.assert_not_called()
            notice.notify(self.worker, event)
            notice.notify(self.worker, dict(status="failed", error={"key": "task.error.quest.closed"}))
            start.assert_called_once()
            start.return_value.start.assert_called_once_with()
            self.assertIs(start.call_args.kwargs["target"], notice._restore)
            self.assertEqual(start.call_args.kwargs["args"], (self.bridge, self.view))
            self.worker._era_raid_notified = False
            notice.notify(self.worker, dict(status="stopped", error={"code":"quest.closed"}))
            self.assertEqual(start.call_count, 2)

    def test_frontend_can_only_consume_a_notice(self):
        import Start
        entry = Start.prepare()
        notice.arm_startup()
        from witchalice_app.server import ApiError
        with self.assertRaises(ApiError):
            entry.App.call(NS(), "era.raid.closed", {"open": True})
        self.assertEqual(entry.App.call(NS(), "era.raid.closed", {}), {"pending": True})
        self.assertEqual(entry.App.call(NS(), "era.raid.closed", {}), {"pending": False})


if __name__ == "__main__":
    main()
