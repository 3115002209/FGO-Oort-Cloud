"""Offline shop tests. Run runtime/python.exe -I -S -B -X utf8 tests/Test-Shop.py
with optional --fixtures DIR for CN screen recordings. All gestures go to a fake.
"""
from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path
import secrets
import sys
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start
entry = Start.prepare()
from Launcher import shop
from witchalice.device import to_design
from witchalice.layout import Layout
from witchalice.screens.classify import Classifier
from witchalice.vision.readers import Readers
import cv2 as cv
import numpy as np

parser = argparse.ArgumentParser(add_help=False)
parser.add_argument("--fixtures", type=Path)
options, args = parser.parse_known_args()
ID = "offline:shop"
CLOSE = ("tap", 56, 61)
REVIEW = ("tap", 1733, 1009)


def mask(value, h, w):
    return np.unpackbits(np.frombuffer(value.to_bytes(h*w//8, "big"), np.uint8)).reshape(h, w)*255


def board(*selected, start=216, count=7, first=250):
    """CN seven-column layout. No saved account data."""
    a = np.zeros((900, 1600, 3), np.uint8)
    a[143, 43, 2] = a[301, 9, 2] = a[463, 11, 0] = 255
    level = mask(shop._LEVEL, 12, 48)
    a[145:180, 1335:1486] = cv.resize(level, (151, 35), interpolation=cv.INTER_LINEAR)[:, :, None]
    for i, n in enumerate([*map(int, str(len(selected))), 10, 9, 9, 9]):
        x = 1010 + i*18
        a[145:177, x:x+12] = np.repeat(mask(shop._GLYPHS[n], 16, 12), 2, axis=0)[:, :, None]
    if start is not None:
        a[start:start+93, 1270:1284] = 255
    for i, (x, y) in enumerate(shop.centers([first, first+178, first+355])):
        if i >= count:
            break
        a[y-67:y-51, x-18:x+8] = shop.v.REFS["level"]
        a[y-41:y+41, x-40:x+40] = np.arange(80, dtype=np.uint8)[None, :, None]+i*8
        if i in selected:
            for k in (x-72, x+72):
                a[y-51:y+40, k-4:k+4] = (235, 230, 0)
    return a


def open_icon(a):
    a[184:247, 4:74] = (225, 70, 0)
    p = a[189:229, 22:52]
    p[:4, 8:23] = p[1:23, 19:25] = 255
    p[17:36, 1:29] = 255
    p[22:34, 12:18] = 0
    return a


def details(opened):
    a = np.zeros((900, 1600, 3), np.uint8)
    for key in ("copyDetails", "copyClose"):
        x, y, r, b = shop.v.COORDS[key]
        a[y:b, x:r] = shop.v.REFS[key]
    return open_icon(a) if opened else a


class Offline(unittest.TestCase):
    def setUp(self):
        self.clock = SimpleNamespace(monotonic=lambda: self.now, sleep=lambda _: None)
        self.now = 100.
        self.enterContext(patch.object(shop, "time", self.clock))
        self.inputs = []
        self.frames = deque()
        self.info = dict(status="connected", task=dict(started=3))
        self.snapshot = {}
        self.device = SimpleNamespace(screenshot=self.frames.popleft,
                                      tap=lambda *p: self.inputs.append(("tap", *p)),
                                      swipe=lambda *p: self.inputs.append(("swipe", *p)))
        self.worker = SimpleNamespace(device=self.device, _watched=None, _task=None, _route=None)
        self.app = SimpleNamespace(
            workers={ID: self.worker},
            _worker=lambda ident: self.app.workers[ident],
            accounts=SimpleNamespace(active_id="local", get=lambda name: {"server": "CH"}),
            store=SimpleNamespace(device=lambda ident: self.info if ident == ID else None,
                                  snapshot=lambda: self.snapshot),
            _resources_for=lambda server: self.resources,
            look=Mock(side_effect=self.look))

    def look(self, ident, action, *, keep):
        self.assertEqual((ident, keep), (ID, True))
        return action(self.device.screenshot())

    def call(self, method, **kwargs):
        kwargs.setdefault("requestId", secrets.token_hex(16))
        return entry.App.call(self.app, "era.shop."+method, dict(id=ID, **kwargs))

    def scan(self, frame, stars=(1, 2, 3)):
        self.frames.extend([frame, frame])
        result = self.call("scan", stars=list(stars))
        self.assertEqual(result["state"], "ready", result)
        self.assertFalse(self.frames)
        return result

    def select(self, page, *frames, keys=None, **kwargs):
        self.frames.extend(frames)
        return self.call("select", token=page["token"],
                         keys=[item["key"] for item in page["items"]] if keys is None else keys,
                         **kwargs)

    def rejected(self, response):
        self.assertEqual(response["state"], "error", response)
        self.assertTrue(response["detail"])


class Protocol(Offline):
    @classmethod
    def setUpClass(cls):
        cls.spec = Readers.load("CH").spec

    def setUp(self):
        super().setUp()
        self.initial, self.one, self.two = board(), board(0), board(0, 1)
        self.open, self.shut = details(True), details(False)
        self.confirm = object()
        self.stars = [1, 2, None]
        classifier = SimpleNamespace(templates=SimpleNamespace(
            present=lambda frame, key: key in ("box.sell.title", "box.sell.confirm") if frame is self.confirm
            else key in ("box.sell.title", "box.sell.list", "box.grid7")))
        readers = SimpleNamespace(box_confirm_stars=lambda frame, n: (self.stars+[None]*n)[:n],
                                  spec=self.spec, _near=lambda *args: .1)
        self.resources = Layout.load("CH"), classifier, readers

        def recognize(root, readers, frame, a, x, y, stars):
            if x in (170, 337):
                rank = 1 if x == 170 else 2
                if rank in stars:
                    return shop.Card(x, y, 100+rank, "Unit "+str(rank), "caster", rank, 10)
        self.enterContext(patch.object(shop, "candidate", side_effect=recognize))
        self.portrait = self.enterContext(patch.object(shop, "match_portrait", return_value=True))
        self.first = (self.initial, self.open, self.open, self.initial, self.one)
        self.second = (self.one, self.open, self.open, self.one, self.two)

    def test_batch_stops_at_review_and_cannot_replay(self):
        page = self.scan(self.initial)
        self.assertEqual([i["stars"] for i in page["items"]], [1, 2])
        for item in page["items"]:
            self.assertEqual(set(item), {"key", "name", "cls", "stars", "level", "locked"})
            self.assertIs(item["locked"], False)
        result = self.select(page, *self.first, *self.second, self.two, self.confirm, self.confirm)
        self.assertEqual(result, dict(state="review", count=2))
        self.assertFalse(self.frames)
        self.assertEqual(self.inputs, [
            ("swipe", (204, 371), (204, 371), 1.45), CLOSE, ("tap", 204, 371),
            ("swipe", (404, 371), (404, 371), 1.45), CLOSE, ("tap", 404, 371), REVIEW])
        self.rejected(self.select(page))
        self.rejected(shop.dispatch(self.app, "era.shop.confirm", {"id": ID}, ROOT))
        self.assertEqual(len(self.inputs), 7)

    def test_old_submission_does_not_destroy_new_preview_or_repeat_review(self):
        old = self.scan(self.initial)
        for _ in range(2):
            self.inputs.clear()
            current = self.scan(self.initial)
            self.rejected(self.select(old))
            self.rejected(self.call("next", token=old["token"]))
            rid = secrets.token_hex(16)
            result = self.select(current,*self.first,*self.second,self.two,self.confirm,self.confirm,requestId=rid)
            self.assertEqual(result,dict(state="review",count=2))
            self.assertEqual(self.select(current,requestId=rid),dict(state="cancelled"))
            self.rejected(self.select(current))
            self.assertEqual(self.inputs.count(REVIEW),1)
            self.assertEqual(len(self.inputs),7)
            self.assertEqual(self.inputs[-1],REVIEW)
            old = current

    def test_replayed_worker_callback_cannot_tap_review_twice(self):
        page = self.scan(self.initial)
        duplicates = []
        def replay(ident, action, *, keep):
            f = self.device.screenshot()
            result = action(f)
            if f is self.two:
                duplicates.append(action(f))
            return result
        with patch.object(self.app, "look", side_effect=replay):
            result = self.select(page,*self.first,*self.second,self.two,self.confirm,self.confirm)
        self.assertEqual(result,dict(state="review",count=2))
        self.assertEqual(len(duplicates),1)
        self.assertIsInstance(duplicates[0],shop.Stop)
        self.assertEqual(self.inputs.count(REVIEW),1)
        self.assertEqual(len(self.inputs),7)

    def test_dialog_and_loading_overlays_forbid_selection_and_review(self):
        templates = self.resources[1].templates
        normal = templates.present
        for blocker in ("dialog.mark", "connecting", "box.sell.done"):
            for frame, gestures in ((self.initial,0),(self.two,6),(self.confirm,7)):
                with self.subTest(blocker=blocker, gestures=gestures):
                    self.inputs.clear()
                    self.frames.clear()
                    page = self.scan(self.initial)
                    def has(screen, name):
                        return screen is frame and name == blocker or normal(screen, name)
                    with patch.object(templates,"present",side_effect=has):
                        result = self.select(page,*self.first,*self.second,self.two,self.confirm,self.confirm)
                    self.rejected(result)
                    self.assertEqual(len(self.inputs),gestures)
                    self.assertEqual(self.inputs.count(REVIEW),int(gestures==7))

    def test_preview_expires_in_queue_and_during_long_press(self):
        for method in ("next","select","before_close"):
            with self.subTest(method=method):
                self.inputs.clear()
                self.frames.clear()
                page = self.scan(self.initial)
                self.now += 179
                def delayed(ident, action, *, keep):
                    if method != "before_close":
                        self.now += 1
                    return self.look(ident,action,keep=keep)
                def advance(seconds):
                    self.now += 2
                with patch.object(self.app,"look",side_effect=delayed), patch.object(self.clock,"sleep",advance):
                    if method == "next":
                        self.frames.append(self.initial)
                        result = self.call("next", token=page["token"])
                    else:
                        result = self.select(page,*self.first)
                self.rejected(result)
                self.assertIn("超时",result["detail"])
                self.assertEqual([g[0] for g in self.inputs],["swipe"] if method=="before_close" else [])
                self.rejected(self.select(page))

    def test_account_store_disagreement_or_roster_revision_invalidates_page(self):
        for change in ("activeId","importedAt","revision"):
            with self.subTest(change=change):
                self.snapshot.update(accounts={"activeId":"local"},
                                     roster={"meta":{"importedAt":"earlier","revision":"v1"}})
                page = self.scan(self.initial)
                target = self.snapshot["accounts"] if change=="activeId" else self.snapshot["roster"]["meta"]
                target[change] = "different-private-value"
                self.app.look.reset_mock()
                result = self.select(page)
                self.rejected(result)
                self.assertNotIn(target[change],str(result))
                self.app.look.assert_not_called()
        self.assertFalse(self.inputs)

    def test_bad_arguments_or_claimed_coordinates(self):
        for stars in (None, [], [True], [0], [6], ["1"], [1, 1], [2.0], {}):
            with self.subTest(stars=stars):
                self.rejected(self.call("scan", stars=stars))
        for payload in (None, {}, {"id": "", "stars": [1]}, {"id": ID, "stars": [1], "tap": [1, 2]}):
            self.rejected(shop.dispatch(self.app, "era.shop.scan", payload, ROOT))
        for request_id in ("", None, 42, "not-a-request", "e"*31, "G"*32, "a"*33):
            self.rejected(self.call("cancel", requestId=request_id))
            self.rejected(self.call("scan", stars=[1], requestId=request_id))
        self.assertFalse(self.inputs)

    def test_full_three_rows_recheck_every_selection_including_two_digits(self):
        def unlocked(root, readers, frame, a, x, y, stars):
            return shop.Card(x, y, 101, "Unit", "caster", 1, 10)
        self.stars = [1] * 21 + [None]
        with patch.object(shop, "candidate", side_effect=unlocked):
            prior = board(count=21, start=None)
            page = self.scan(prior)
            self.assertEqual(len(page["items"]), 21)
            batch = []
            for n in range(1, 22):
                after = board(*range(n), count=21, start=None)
                batch.extend((prior, self.open, self.open, prior, after))
                prior = after
            result = self.select(page, *batch, prior, self.confirm, self.confirm)
        self.assertEqual(result, dict(state="review", count=21))
        self.assertFalse(self.frames)
        self.assertEqual(len(self.inputs), 21*3 + 1)
        self.assertEqual(self.inputs[-1], REVIEW)

    def test_elapsed_budget_stops_during_long_press(self):
        page = self.scan(self.initial)
        def expire(*points):
            self.inputs.append(("swipe", *points))
            self.now += 113
        self.device.swipe = expire
        result = self.select(page, *self.first)
        self.rejected(result)
        self.assertIn("超时", result["detail"])
        self.assertIn(shop._MANUAL, result["detail"])
        self.assertEqual([p[0] for p in self.inputs], ["swipe"])

    def test_sparse_bottom_and_empty_list(self):
        for count in range(22):
            with self.subTest(count=count):
                frame = board(start=None, count=count)
                page = self.scan(frame)
                self.assertEqual(len(page["items"])+page["skipped"], count)
                self.assertEqual(len(page["items"]), 2*(count//7)+min(2, count%7))
                self.assertEqual(len(shop.rows(frame)), (count+6)//7)
                self.assertTrue(page["bottom"])
        self.assertFalse(self.inputs)

    def test_sparse_scrolled_last_row_and_gap(self):
        for count in (15, 16, 20):
            with self.subTest(count=count):
                frame = board(start=747, count=count, first=384)
                page = self.scan(frame)
                self.assertEqual(len(page["items"])+page["skipped"], count)
                self.assertEqual(shop.rows(frame), [384, 562, 739])
                self.assertTrue(page["bottom"])
        frame = board(start=None, count=9)
        frame[405:510, 80:250] = 0
        self.frames.append(frame)
        self.rejected(self.call("scan", stars=[1]))
        self.assertFalse(self.inputs)

    def test_new_card_in_blank_slot_invalidates_preview(self):
        page = self.scan(board(count=8))
        self.rejected(self.select(page, board(count=9)))
        self.assertFalse(self.inputs)

    def test_cancel_before_dispatch_and_late_stop_cannot_cancel_new_batch(self):
        page = self.scan(self.initial)
        key = secrets.token_hex(16)
        stopped = dict(state="cancelled")
        self.assertEqual(self.call("cancel", requestId=key), stopped)
        self.assertEqual(self.select(page, requestId=key), stopped)
        self.assertFalse(self.inputs)
        # A stop from the previous request can arrive while an unrelated
        # request is running. The single-use request IDs are independent.
        self.clock.sleep = lambda _: self.call("cancel", requestId=key)
        result = self.select(page, *self.first, *self.second, self.two, self.confirm, self.confirm)
        self.assertEqual(result, dict(state="review", count=2))
        self.assertEqual(self.inputs[-1], REVIEW)

    def test_cancel_at_every_gesture_boundary(self):
        for limit in range(7):
            with self.subTest(after=limit):
                self.inputs.clear()
                self.frames.clear()
                page = self.scan(self.initial)
                rid = secrets.token_hex(16)
                def guarded(frame):
                    if len(self.inputs) == limit:
                        self.call("cancel", requestId=rid)
                    return frame
                with patch.object(self.device, "screenshot", side_effect=lambda: guarded(self.frames.popleft())):
                    result = self.select(page, *self.first, *self.second, self.two, self.confirm,
                                         requestId=rid)
                self.assertEqual(result, dict(state="cancelled"))
                self.assertEqual(len(self.inputs), limit)
                self.assertNotIn(REVIEW, self.inputs)

    def test_cancel_during_worker_wait_from_another_thread(self):
        page = self.scan(self.initial)
        request_id = secrets.token_hex(16)
        asleep, resume = threading.Event(), threading.Event()
        def wait(_):
            asleep.set()
            resume.wait(timeout=3)
        self.clock.sleep = wait
        result = []
        job = threading.Thread(target=lambda: result.append(
            self.select(page, *self.first, *self.second, self.two, self.confirm, requestId=request_id)))
        job.start()
        try:
            self.assertTrue(asleep.wait(timeout=3))
            self.assertEqual(self.call("cancel", requestId=request_id), dict(state="cancelled"))
        finally:
            resume.set()
            job.join(timeout=3)
        self.assertFalse(job.is_alive())
        self.assertEqual(result, [dict(state="cancelled")])
        self.assertEqual([p[0] for p in self.inputs], ["swipe"])

    def test_stop_waits_for_inflight_gesture_and_forbids_next_touch(self):
        page = self.scan(self.initial)
        started, release = threading.Event(), threading.Event()
        request_id = secrets.token_hex(16)
        result, stopped = [], []
        def pressed(*points):
            self.inputs.append(("swipe", *points))
            started.set()
            release.wait(timeout=4)
        self.device.swipe = pressed
        job = threading.Thread(target=lambda: result.append(
            self.select(page, *self.first, *self.second, self.two, self.confirm, requestId=request_id)))
        cancel = threading.Thread(target=lambda: stopped.append(self.call("cancel", requestId=request_id)))
        job.start()
        try:
            self.assertTrue(started.wait(timeout=3))
            active = shop._ACTIVE
            cancel.start()
            self.assertTrue(active.stop.wait(timeout=2))
            self.assertEqual(stopped, [])
            self.rejected(self.call("scan", stars=[2]))
        finally:
            release.set()
            job.join(timeout=3)
            if cancel.ident is not None:
                cancel.join(timeout=3)
        self.assertEqual(stopped, [dict(state="cancelled")])
        self.assertEqual(result, stopped)
        self.assertEqual([p[0] for p in self.inputs], ["swipe"])

    def test_task_started_before_pick_or_review(self):
        for frame_number in (4, 11):
            with self.subTest(frame=frame_number):
                self.inputs.clear()
                self.frames.clear()
                self.worker._task = None
                page = self.scan(self.initial)
                remaining = frame_number
                def screenshot():
                    nonlocal remaining
                    remaining -= 1
                    if not remaining:
                        self.worker._task = object()
                    return self.frames.popleft()
                with patch.object(self.device, "screenshot", side_effect=screenshot):
                    result = self.select(page, *self.first, *self.second, self.two, self.confirm)
                self.rejected(result)
                self.assertEqual(len(self.inputs), 2 if frame_number == 4 else 6)
                self.assertNotIn(REVIEW, self.inputs)

    def test_cancel_page_turn_before_swipe_and_reject_late_callback(self):
        page = self.scan(self.initial)
        rid = secrets.token_hex(16)
        callbacks = []
        def delayed(ident, action, *, keep):
            callbacks.append(action)
            self.call("cancel", requestId=rid)
            raise TimeoutError()
        with patch.object(self.app, "look", side_effect=delayed):
            result = self.call("next", token=page["token"], requestId=rid)
            self.assertEqual(result, dict(state="cancelled"))
        self.scan(self.initial)
        self.assertIsInstance(callbacks[0](self.initial), shop.Stop)
        self.assertFalse(self.inputs)

    def test_invalid_keys_are_rejected_before_first_gesture(self):
        for bad in ([], ["foreign"], [1], "text", [None], ["key", "key"], ["key", "bad"]):
            page = self.scan(self.initial)
            key = page["items"][0]["key"]
            keys = [key if k == "key" else k for k in bad] if isinstance(bad, list) else bad
            self.app.look.reset_mock()
            self.rejected(self.select(page, keys=keys))
            self.rejected(self.select(page))
            self.app.look.assert_not_called()
        self.assertFalse(self.inputs)

    def test_expired_wrong_account_device_task_or_superseded_token(self):
        for reason in ("expired", "account", "device", "task", "new scan"):
            with self.subTest(reason=reason):
                page = self.scan(self.initial)
                if reason == "expired":
                    self.now += 181
                elif reason == "account":
                    self.app.accounts.active_id += "b"
                elif reason == "device":
                    self.worker.device = SimpleNamespace(**vars(self.device))
                elif reason == "task":
                    self.info["task"]["started"] += 1
                else:
                    self.scan(self.initial)
                self.app.look.reset_mock()
                self.rejected(self.select(page))
                self.app.look.assert_not_called()
        self.assertFalse(self.inputs)

    def test_device_or_queue_not_idle(self):
        for changes in (dict(status="lost"), dict(busy=True), dict(queue=["work"]), dict(route=True),
                        dict(entering=dict(status="running")), dict(task=dict(ended="rotation.next")),
                        *(dict(task=dict(status=s)) for s in ("preparing", "running", "stopping"))):
            with patch.dict(self.info, changes), patch.object(self.app, "look") as look:
                self.rejected(self.call("scan", stars=[1]))
                look.assert_not_called()
        self.snapshot["acquisition"] = dict(status="running")
        self.rejected(self.call("scan", stars=[1]))
        self.assertFalse(self.inputs)

    def test_preparing_and_rotation_transitions_invalidate_preview(self):
        for holder, attr, value in ((self.app, "_queues", {ID: []}),
                                    (self.app, "_preparing", {ID}),
                                    (self.worker, "_era_rotation", object())):
            with self.subTest(status=attr):
                page = self.scan(self.initial)
                self.app.look.reset_mock()
                with patch.object(holder, attr, value, create=True):
                    self.rejected(self.select(page))
                self.rejected(self.select(page))
                self.app.look.assert_not_called()
        self.assertFalse(self.inputs)

    def test_same_account_slot_and_changed_import_forbid_selection(self):
        for changes in (dict(userId="player-two"), dict(updatedAt="later"),
                        dict(lastImport={"at": "later"}), dict(id="other"),
                        dict(server=None), dict(server="JP")):
            with self.subTest(changes=changes):
                meta = {"server": "CH", "userId": "player-one", "lastImport": {"at": "early"}}
                self.app.accounts.get = lambda _: meta
                page = self.scan(self.initial)
                self.assertNotIn("player-one", str(page))
                meta.update(changes)
                self.app.look.reset_mock()
                response = self.select(page)
                self.rejected(response)
                self.assertNotIn("player-one", str(response))
                self.app.look.assert_not_called()
        for missing in (None, {}, {"id": "local"}):
            self.app.accounts.get = lambda _: missing
            self.rejected(self.call("scan", stars=[1, 2, 3]))
        self.assertFalse(self.inputs)

    def test_mid_detail_account_switch_stops_without_touching_new_screen(self):
        meta = {"server": "CH", "userId": "old"}
        self.app.accounts.get = lambda _: meta
        page = self.scan(self.initial)
        self.clock.sleep = lambda _: meta.update(userId="new")
        self.rejected(self.select(page, *self.first))
        self.assertEqual([p[0] for p in self.inputs], ["swipe"])

    def test_wrong_star_or_coordinate_is_not_a_candidate(self):
        for bad in (shop.Card(170, 309, 101, "Unit", "caster", True, 10),
                    shop.Card(170, 309, 101, "Unit", "caster", 4, 10),
                    shop.Card(337, 309, 101, "Unit", "caster", 1, 10)):
            with patch.object(shop, "candidate", return_value=bad):
                self.frames.extend((self.initial, self.initial))
                self.rejected(self.call("scan", stars=[1, 2, 3]))
                self.assertFalse(self.frames)
        self.assertFalse(self.inputs)

    def test_device_switched_during_detail(self):
        page = self.scan(self.initial)
        def change_device(seconds):
            self.worker.device = None
        self.clock.sleep = change_device
        self.rejected(self.select(page, *self.first))
        self.assertEqual([p[0] for p in self.inputs], ["swipe"])

    def test_expired_worker_callback(self):
        page = self.scan(self.initial)
        def delayed(ident, action, *, keep):
            self.now += 13
            return action(self.initial)
        with patch.object(self.app, "look", side_effect=delayed):
            result = self.select(page)
            self.rejected(result)
            self.assertIn("超时", result["detail"])
        self.assertFalse(self.inputs)

    def test_dispatch_is_not_reentrant_and_releases_lock(self):
        nested = []
        def recurse(*args, **kwargs):
            nested.append(self.call("scan", stars=[2]))
            return self.look(*args, **kwargs)
        with patch.object(self.app, "look", side_effect=recurse):
            self.scan(self.initial)
        self.assertEqual(nested, [dict(state="error", detail=shop._BUSY)])
        with patch.object(self.app, "look", side_effect=OSError("private detail")):
            r = self.call("scan", stars=[2])
            self.rejected(r)
            self.assertNotIn("private", r["detail"])
        self.scan(self.initial)
        self.assertFalse(self.inputs)

    def test_closed_or_changed_lock_and_wrong_portrait_stop_before_pick(self):
        changed = self.open.copy()
        changed[150:680, 133:535] = 240
        for first, second, matches in ((self.shut, self.shut, True), (self.open, self.shut, True),
                                       (self.shut, self.open, True), (self.open, self.open, False),
                                       (self.open, changed, True)):
            self.inputs.clear()
            self.portrait.return_value = matches
            page = self.scan(self.initial)
            self.rejected(self.select(page, self.initial, first, second))
            self.assertEqual([p for p in self.inputs if p[0] == "tap"], [CLOSE])
            self.rejected(self.select(page))

    def test_both_open_details_must_identify_the_same_servant(self):
        page = self.scan(self.initial)
        self.portrait.side_effect = (True, False)
        self.rejected(self.select(page, self.initial, self.open, self.open))
        self.assertEqual(self.portrait.call_count, 2)
        self.assertEqual([p for p in self.inputs if p[0] == "tap"], [CLOSE])

    def test_unexpected_selection_count_position_or_changed_card(self):
        for wrong in (self.initial, board(1), self.two):
            self.inputs.clear()
            page = self.scan(self.initial)
            self.rejected(self.select(page, *self.first[:-1], wrong))
            self.assertNotIn(REVIEW, self.inputs)
            self.assertEqual(len(self.inputs), 3)
        replaced = self.initial.copy()
        replaced[264:350, 132:206] = 245
        for wrong in (self.one, board(start=271), replaced):
            self.inputs.clear()
            page = self.scan(self.initial)
            self.rejected(self.select(page, wrong))
            self.assertFalse(self.inputs)

    def test_lock_mode_and_wrong_sort_are_not_selection_screens(self):
        for area in ((143, 43), (301, 9), (463, 11), np.s_[145:180, 1335:1486]):
            wrong = self.initial.copy()
            wrong[area] = 0
            self.frames.append(wrong)
            result = self.call("scan", stars=[1])
            self.rejected(result)
            self.assertIn("选择对象", result["detail"])
        self.assertFalse(self.inputs)

    def test_selected_portrait_changed_before_review(self):
        page = self.scan(self.initial)
        changed = self.two.copy()
        changed[268:350, 130:210] = 255-changed[268:350, 130:210]
        self.rejected(self.select(page, *self.first, *self.second, changed))
        self.assertNotIn(REVIEW, self.inputs)

    def test_wrong_game_review_never_taps_yes_or_retries(self):
        for ranks in ([1, None, None], [2, 1, None], [1, 2, 3], [True, 2, None], [1, 2.0, None],
                      [1, 2]+[None]*24+[5]):
            self.inputs.clear()
            self.stars = ranks
            page = self.scan(self.initial)
            result = self.select(page, *self.first, *self.second, self.two, self.confirm)
            self.rejected(result)
            self.assertIn(shop._MANUAL, result["detail"])
            self.assertEqual(self.inputs[-1], REVIEW)
            self.assertEqual(len(self.inputs), 7)
            self.rejected(self.select(page))
            self.assertEqual(len(self.inputs), 7)

    def test_same_rank_ember_or_unreadable_tail_blocks_manual_review_success(self):
        for index,score in ((0,.91),(1,float("nan")),(26,.52)):
            with self.subTest(index=index,score=score):
                self.inputs.clear()
                self.frames.clear()
                page = self.scan(self.initial)
                scores = [.1]*27
                scores[index] = score
                self.resources[2]._near = Mock(side_effect=scores)
                result = self.select(page,*self.first,*self.second,self.two,self.confirm)
                self.rejected(result)
                self.assertIn(shop._MANUAL,result["detail"])
                self.assertEqual(self.inputs[-1],REVIEW)
                self.assertEqual(len(self.inputs),7)

    def test_final_confirmation_is_stable_twice_or_manual_review_only(self):
        for changed in ([1, 4, None], [1, 2, 1], [1, 2.0, None], [2, 1, None]):
            self.inputs.clear()
            page = self.scan(self.initial)
            read = Mock(side_effect=([1, 2]+[None]*25, changed+[None]*24))
            self.resources[2].box_confirm_stars = read
            response = self.select(page, *self.first, *self.second, self.two, self.confirm, self.confirm)
            self.rejected(response)
            self.assertEqual(read.call_count, 2)
            self.assertIn(shop._MANUAL, response["detail"])
            self.assertEqual(self.inputs[-1], REVIEW)
            self.assertEqual(len(self.inputs), 7)
            self.assertFalse(self.frames)


@unittest.skipUnless(options.fixtures, "Supply --fixtures DIR for local CH recordings")
class Recorded(Offline):
    @classmethod
    def setUpClass(cls):
        cls.resources = Layout.load("CH"), Classifier.load("CH"), Readers.load("CH")

    def raw(self, name):
        path = options.fixtures / (name + ".png")
        return cv.imdecode(np.fromfile(path, np.uint8), cv.IMREAD_COLOR)

    def frame(self, name):
        return to_design(self.raw(name))

    def test_locked_cards_paging_and_bottom(self):
        page = self.scan(self.frame("sell_new"), range(1, 6))
        self.assertFalse(page["items"])
        self.assertFalse(page["bottom"])
        self.assertEqual(page["skipped"], 21)
        last = self.frame("sell_new")
        for name, count in (("sell_swipe", 21), ("sell_end", 20)):
            current = self.frame(name)
            self.frames.extend([last, current, current])
            page = self.call("next", token=page["token"])
            self.assertEqual(page["state"], "ready", page)
            self.assertEqual(page["items"], [])
            self.assertEqual(page["skipped"], count)
            a = shop.v.normal(current)
            self.assertEqual(sum(shop.padlock(a, x, y) for x, y in shop.centers(shop.rows(a))), count)
            last = current
        self.assertTrue(page["bottom"])
        self.frames.append(last)
        self.rejected(self.call("next", token=page["token"]))
        self.assertEqual(self.inputs, [("swipe", (1400, 931), (1400, 470), .84)]*2)

    def test_sparse_tail_ignores_real_empty_slots(self):
        sparse = self.raw("back_import1")
        card = self.raw("enhance1")[314:474, 410:573]
        self.assertEqual(self.scan(to_design(sparse))["skipped"], 17)
        for count in (1, 2, 8, 9, 15, 16):
            with self.subTest(count=count):
                a = sparse.copy()
                for i, (x, y) in enumerate(shop.centers([250, 428, 605])):
                    if i == count-1:
                        # Move the composite 4-star sample to the final slot.
                        a[y-76:y+84, x-87:x+76] = card
                        a[y-29:y+11, x-87:x-57] = 0
                        tail = x, y
                    if i >= count:
                        a[y-82:y+85, x-89:x+76] = sparse[582:749, 1081:1246]
                page = self.scan(to_design(a))
                self.assertEqual(page["skipped"], count)
                self.assertFalse(page["items"])
                page = self.scan(to_design(a), [4])
                self.assertEqual(page["skipped"], count-1)
                self.assertEqual([item["stars"] for item in page["items"]], [4])
                match = self.worker._era_shop.cards[page["items"][0]["key"]]
                self.assertEqual((match.x, match.y), tail)
        self.assertFalse(self.inputs)

    def test_no_scroll_progress_or_unexpected_screen(self):
        first = self.frame("sell_new")
        page = self.scan(first)
        self.frames.extend([first, first])
        self.rejected(self.call("next", token=page["token"]))
        self.assertFalse(shop.is_open_lock(shop.v.normal(self.frame("sell_long"))))
        for name in ("filter_start", "sell_long", "exp_check", "exp1"):
            self.frames.append(self.frame(name))
            self.rejected(self.call("scan", stars=[1, 2, 3]))
            self.assertFalse(self.frames)
        self.assertEqual(len(self.inputs), 1)

    def test_embers_are_never_servants_and_counter_matches_every_border(self):
        self.assertFalse(self.scan(self.frame("exp0"), range(1, 6))["items"])
        _, classifier, readers = self.resources
        # Only position and counter checks use these stand-ins. They never
        # enter the page's set of eligible servants or a selection request.
        page = self.worker._era_shop
        slots = [SimpleNamespace(x=x, y=y) for x, y in page.prints]
        for count in range(11):
            a = page.check(self.frame("exp"+str(count)), classifier, slots[:count])
            locations = shop.centers(shop.rows(a))
            self.assertEqual([i for i, xy in enumerate(locations) if shop.marked(a, *xy)],
                             list(range(count)))
        review = self.frame("exp_check")
        self.assertTrue(classifier.templates.present(review, "box.sell.confirm"))
        self.assertEqual(readers.box_confirm_stars(review, 11), [5]*10+[None])
        self.assertFalse(self.inputs)

    def test_composite_servant_to_game_review(self):
        # Compose only in memory. No recorded servant was unlocked or sold.
        # Insert one visible 4-star enhancement card in the second shop row.
        src, dest = self.raw("enhance1"), self.raw("sell_new")
        x, y = 503, 487
        dest[y-76:y+84, x-87:x+76] = src[314:474, x-93:x+70]
        dest[y-29:y+11, x-87:x-57] = 0
        before = to_design(dest.copy())
        self.assertEqual(self.scan(before)["items"], [])
        page = self.scan(before, [4])
        self.assertEqual([i["stars"] for i in page["items"]], [4])
        detail = to_design(open_icon(self.raw("detail1")))
        dest[139:183, 1000:1140] = self.raw("exp1")[139:183, 1000:1140]
        for k in (x-72, x+72):
            dest[y-51:y+40, k-4:k+4] = (235, 230, 0)
        marked = to_design(dest)
        review = self.frame("exp_check")
        review[224:260, 303:350] = 0  # leave four stars in the first slot
        review[224:260, 460:575] = 0  # no stars in the next slot
        # The old check saw [4, None] and reported success even with the
        # remaining eight visible embers. Reproduce that mismatch first.
        self.assertEqual(self.resources[2].box_confirm_stars(review,2),[4,None])
        result = self.select(page, before, detail, detail, before, marked, marked, review)
        self.rejected(result)
        self.assertIn("星级或数量",result["detail"])
        self.assertEqual(self.inputs[-1],REVIEW)
        self.inputs.clear()
        # Replace the other nine occupied slots with the recorded empty row.
        review[210:286,440:1640] = review[534:610,440:1640]
        review[372:448,290:436] = review[534:610,290:436]
        self.assertEqual(self.resources[2].box_confirm_stars(review,27),[4]+[None]*26)
        page = self.scan(before, [4])
        result = self.select(page, before, detail, detail, before, marked, marked, review)
        self.rejected(result)
        self.assertIn("种火",result["detail"])
        self.assertEqual(self.inputs[-1],REVIEW)
        self.inputs.clear()
        # Use the real servant badge scaled to the small confirmation slot.
        review[261:273,336:357] = cv.resize(before[662:679,586:622],(21,12),interpolation=cv.INTER_AREA)
        page = self.scan(before, [4])
        result = self.select(page, before, detail, detail, before, marked, marked, review, review)
        self.assertEqual(result, dict(state="review", count=1))
        self.assertEqual(self.inputs, [("swipe", (604, 584), (604, 584), 1.45), CLOSE,
                                      ("tap", 604, 584), REVIEW])
        self.assertFalse(self.frames)


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0], *args])
