"""Use a temporary directory only. Never change the real desktop settings."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from care import settings


class Settings(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "care-settings.json"
        for p in (patch.object(settings, "SETTINGS", self.path),
                  patch.object(settings, "_last", {"phase":"idle","message":"","at":""})):
            p.start()
            self.addCleanup(p.stop)

    def test_partial_atomic_changes(self):
        self.assertFalse(any(settings.switches().values()))
        settings.update_settings({"lanterns":True,"grails":True})
        result = settings.update_settings(embers=True, grails=False)
        self.assertEqual(result,dict(lanterns=True,embers=True,grails=False))
        self.assertEqual(result,json.loads(self.path.read_text("utf-8")))
        self.assertEqual([self.path],list(self.path.parent.iterdir()))
        with patch.object(settings.os,"replace",side_effect=OSError):
            with self.assertRaises(OSError):
                settings.update_settings(lanterns=False)
        self.assertEqual(result,settings.switches())
        self.assertEqual([self.path],list(self.path.parent.iterdir()))

    def test_invalid_values_cannot_enable_anything(self):
        for bad in ({"lanterns":1},{"grails":"true"},{"other":False},[True]):
            with self.assertRaises(ValueError):
                settings.update_settings(bad)
        self.assertFalse(self.path.exists())
        for raw in ('{"grails":1,"embers":"false"}', 'null', '{'):
            self.path.write_text(raw,encoding="utf-8")
            self.assertFalse(any(settings.switches().values()))

    def test_status_is_a_snapshot(self):
        settings.report("stopped","5 号位已到 9 绊")
        state=settings.status()
        self.assertEqual(state["phase"],"stopped")
        self.assertTrue(state["at"])
        state["message"]="x"
        state["switches"]["grails"]=True
        self.assertEqual(settings.status()["message"],"5 号位已到 9 绊")
        self.assertFalse(settings.status()["switches"]["grails"])
