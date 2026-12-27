"""One explicit list read, scroll or verified list update per UI request.

No background loop, party selection, account export or saved game images. The
worker serializes one step against battle and route requests. Continuation is
bound to the exact worker, app account, tab and the last visible card strip.
"""
from dataclasses import dataclass
from functools import lru_cache
import json
from pathlib import Path
import secrets
import threading
import time

import cv2 as cv
import numpy as np
from witchalice import pictures
from witchalice.flows import support, scroll, quest
from witchalice.waiting import Clock, Cancel
from witchalice_app.server import ApiError

from Campaign.priority import matches
from Campaign import coverage, list_edge, mumu_scroll
from care.integration import _catalog

# Compact threshold fingerprint of the Chinese "列表更新" heading. Never
# confirm a generic yes/no dialog or a different screen.
_TITLE = np.unpackbits(np.frombuffer(bytes.fromhex(
    "0000000000000000193e7ccc13087c102b0854fc3b1854540b3a3054112630740110080000000000"
), np.uint8))


def _vector(image):
    # Compare the middle of the portrait, away from stars and level badges.
    small = cv.resize(image[18:94, 12:197], (16, 8), interpolation=cv.INTER_AREA)
    v = small.astype(np.float32).reshape(-1)
    v -= v.mean()
    return v / max(float(np.linalg.norm(v)), 1.)


@lru_cache(maxsize=4)
def _faces(root, tab):
    from witchalice.vision.readers import Readers
    spec = Readers.load("CH").spec["support"]
    base = root / "assets/atlas/support/CN/faces"
    names, vectors = [], []
    canonical = {int(sid): label for label, (sid, _) in _catalog(root).items()}
    for sid, name, cls, _ in json.loads((base.parent / "servants.json").read_text("utf-8-sig")):
        if tab not in {"all", "mix"} and support.class_tab(cls) != tab:
            continue
        for path in (base / str(sid)).glob("*.webp"):
            image = pictures.read(str(path), "unchanged")
            if image is not None:
                vectors.append(_vector(support.from_atlas(image, "face", spec)))
                names.append(canonical.get(int(sid), name))
    return names, np.asarray(vectors)


def _identify(frame, y, root, tab):
    # A best-effort label for a human only. No selection depends on the label.
    try:
        names, bank = _faces(root, tab)
        if names:
            scores = np.einsum("ij,j->i", bank, _vector(frame[y+25:y+135, 85:295]))
            index = int(scores.argmax())
            best = names[index]
            if scores[index] >= .82 and all(names[i] == best for i in np.flatnonzero(scores > scores[index]-.055)):
                return best
    except (OSError, ValueError, KeyError, TypeError, cv.error):
        pass
    return ""


def _strip(frame):
    # Exclude all player text. This temporary, low-resolution representation
    # only verifies continuity between two steps, never a servant's identity.
    return cv.resize(frame[288:1020, 90:555], (50, 80), interpolation=cv.INTER_AREA)


@dataclass
class Cursor:
    key: str
    expires: float
    account: str
    tab: str
    steps: int
    strip: np.ndarray
    repeated: bool
    seen: tuple
    refreshes: int = 0
    next_update: float = 0
    update: bool = False


def _result(state, steps=0):
    return dict(state=state, steps=steps, matches=[], cursor=None, refreshes=0)


def _heading(frame):
    if frame.shape[:2] != (1080, 1920):
        return False
    gray = cv.cvtColor(frame[163:235,836:1084], cv.COLOR_BGR2GRAY)
    bits = cv.resize(np.uint8(gray>170), (32,10), interpolation=cv.INTER_AREA)
    return np.count_nonzero(bits.reshape(-1) != _TITLE) <= 18


def _update(device, resources, tab, ready):
    layout, classifier, readers = resources
    present = classifier.templates.present
    if not ready():
        return "changed", None
    device.tap(1392, 192)
    until = time.monotonic()+2.5
    while time.monotonic() < until and ready():
        time.sleep(.16)
        image = device.screenshot()
        if present(image,"dialog.mark"):
            if (present(image,"dialog.close") or not present(image,"support.title")
                    or support.selected_tab(image, layout) != tab):
                return "changed", None
            if _heading(image) and ready():
                device.tap(1240, 839)
                break
    else:
        return "uncertain", None
    until = time.monotonic()+6
    while time.monotonic() < until and ready():
        time.sleep(.25)
        image = device.screenshot()
        if _tab(image, layout, classifier, readers.spec["support"]) == tab:
            time.sleep(.20)
            image = device.screenshot()
            if ready() and _tab(image, layout, classifier, readers.spec["support"]) == tab:
                return "ok", image
    return "uncertain", None


def _tab(frame, layout, classifier, spec):
    if (not classifier.shows(frame, "support.list")
            or not support.rows(frame, classifier.templates, spec)
            or support.list_display(frame, classifier.templates, spec) != "skills"):
        return None
    return support.selected_tab(frame, layout)


def _positions(frame, classifier, spec):
    """Keep both complete and clipped anchors. The latter guard the footer."""
    anchors = tuple(sorted(set(int(y) for y in support.rows(frame, classifier.templates, spec))))
    bands = (spec["face"], spec["levelBand"], spec["grandLabelBox"], spec["npBand"], *spec["skillBoxes"])
    start = quest.SUPPORT_LIST[1] - min(b[1] for b in bands)
    stop = min(frame.shape[0], quest.SUPPORT_LIST[3]) - max(b[3] for b in bands)
    return anchors, tuple(y for y in anchors if start <= y <= stop)


def _long_shift(before, after, thumb, mark):
    """A minimum-height thumb no longer gives a unique pixels/row ratio.

    Look for a unique, textured overlap in the portrait/CE column only.
    Search past the safe step so an overshoot or another identical portrait
    cannot masquerade as a smaller movement. Never use this to infer an end.
    """
    if not thumb or not mark or max(thumb[1]-thumb[0], mark[1]-mark[0]) >= 104:
        return None
    if sum(mark) - sum(thumb) <= 4:
        return None
    strip = before[280:1040, 86:537]
    needle = after[286:446, 86:537]
    if np.std(needle) < 24:
        return None
    scores = cv.matchTemplate(strip, needle, cv.TM_CCOEFF_NORMED).ravel()
    index = int(scores.argmax())
    shift = index - 6
    if not 8 < shift <= coverage.MAX_STEP or scores[index] < .90:
        return None
    scores[index-7:index+8] = -1
    if scores.max() > .82:
        return None
    rest = before[446+shift:556+shift, 86:537]
    if np.std(rest) < 24 or cv.matchTemplate(rest, after[446:556, 86:537], cv.TM_CCOEFF_NORMED)[0,0] < .86:
        return None
    return shift


def _step(worker, frame, resources, account, key, ready, root):
    if not ready():
        return _result("busy")
    layout, classifier, readers = resources
    spec = readers.spec["support"]
    tab = _tab(frame, layout, classifier, spec)
    if not tab:
        return _result("screen")
    steps, end, repeated = 0, False, False
    overlap = ()
    refreshes, next_update = 0, 0.
    if key:
        last = getattr(worker, "_era_find120", None)
        if (last is None or last.key != key or last.expires < time.monotonic()
                or last.account != account or last.tab != tab
                or cv.absdiff(_strip(frame), last.strip).mean() > 9):
            return _result("changed")
        worker._era_find120 = None
        steps = last.steps
        refreshes, next_update = last.refreshes, last.next_update
        device = worker.device
        clock, cancel = Clock(), Cancel()
        # A fresh classification is required before each gesture.
        if not ready() or classifier.classify(frame)[0] != "support.list" or not ready():
            return _result("changed", last.steps)
        if last.update:
            remaining = next_update - time.monotonic()
            if remaining > 0:
                last.key = secrets.token_hex(12)
                worker._era_find120 = last
                return dict(state="cooldown",steps=steps,refreshes=refreshes,
                            waitMs=int(remaining*1000)+100,cursor=last.key,matches=[])
            state, frame = _update(device, resources, tab, ready)
            if state != "ok":
                return _result(state, steps)
            refreshes += 1
            next_update = time.monotonic() + quest.REFRESH_WAIT + .5
        else:
            steps += 1
    if key and not last.update:
        raw = mumu_scroll.driver(device)
        if raw is not None and not last.repeated:
            # A fixed 420-pixel drag may lose the next row under the header.
            # Compute the safe step from every legible row, not just NP5 hits.
            _, positions = _positions(frame, classifier, spec)
            mumu_scroll.drag(device, raw, coverage.forward_limit(positions), cancel)
        else:
            device.swipe((960, 980), (960, 710), .55)
        t0 = clock.now()
        new = scroll.settled(device, quest.SUPPORT_LIST, clock, cancel, poll=.10, most=1.5)
        if not ready() or _tab(new, layout, classifier, spec) != tab:
            return _result("changed", steps)
        if clock.now() - t0 >= 1.5:
            return _result("uncertain", steps)
        scroller = scroll.Scroller(device, clock, cancel, None, quest.SUPPORT_LIST, 380, 480, (90, 278))
        distance = scroller.shift(frame, new)
        if distance is None and raw is not None and not last.repeated:
            distance = _distance(frame, new, positions, _positions(new, classifier, spec)[1],
                                 list_edge._thumb(frame), list_edge._thumb(new))
        elif distance is None:
            distance = list_edge.displacement(frame, new)
        if distance is None or distance < -7 or distance > 500:
            return _result("uncertain", steps)
        repeated = abs(distance) < 8
        end = last.repeated and repeated
        # Only suppress the same row in the measured overlap. Two different
        # friends with the same portrait must both be eligible.
        overlap = tuple(y-distance for y in last.seen)
        frame = new
    if not ready():
        return _result("busy", steps)
    found = matches(frame, classifier.templates, spec, support.support_pictures(readers))
    seen = tuple(r["y"] for r in found)
    found = [r for r in found if not any(abs(r["y"]-y) <= 16 for y in overlap)]
    for row in found:
        row["name"] = _identify(frame, row["y"], root, tab)
    if not ready():
        return _result("changed", steps)
    result = _result("found" if found else "more", steps)
    result["refreshes"] = refreshes
    result["matches"] = found
    result["cursor"] = secrets.token_hex(12)
    worker._era_find120 = Cursor(result["cursor"], time.monotonic()+60, account, tab, steps,
                                 _strip(frame), repeated, seen, refreshes, next_update, end)
    return result


def find120(app, args, root):
    if (not isinstance(args, dict) or set(args) not in ({"id"}, {"id", "cursor"})
            or not isinstance(args.get("id"), str) or not args["id"]
            or ("cursor" in args and (not isinstance(args["cursor"], str) or len(args["cursor"]) != 24))):
        raise ApiError(400, "error.api.args")
    ident = args["id"]
    info = app._known(ident)
    if info.get("status") != "connected":
        return _result("busy")
    account = app.accounts.active_id
    if not account or ((app.accounts.get(account) or {}).get("server") or "CH") != "CH":
        return _result("server")
    worker = app._worker(ident)
    device = worker.device

    def ready():
        live = app.store.device(ident) or {}
        return (device is not None and worker.device is device and app.workers.get(ident) is worker
                and live.get("status") == "connected" and app.accounts.active_id == account
                and not getattr(worker, "_preparing", False)
                and worker._task is None and worker._watched is None and worker._route is None
                and (live.get("task") or {}).get("status") not in ("preparing", "running", "stopping"))

    if not ready():
        return _result("busy")
    resources = app._resources_for("CH")
    issued = time.monotonic()
    def read(frame):
        if time.monotonic() - issued > 3:
            return _result("busy")
        return _step(worker, frame, resources, account, args.get("cursor"), ready, Path(root))
    return app.look(ident, read, keep=True)


# A separate, one-frame reader. Never creates, advances, or consumes a
# find120 cursor. Only retain labels from the bundled atlas between requests.
_page_lock = threading.Lock()
_page_pending = set()
_SINGLE = frozenset(("saber", "archer", "lancer", "rider", "caster", "assassin", "berserker"))


@lru_cache(maxsize=2)
def _classes(root):
    path = root / "assets/atlas/support/CN/servants.json"
    names = {int(sid): label for label, (sid, _) in _catalog(root).items()}
    out = {}
    for sid, name, cls, _ in json.loads(path.read_text("utf-8-sig")):
        label = names.get(int(sid), name)
        out.setdefault(label, set()).add(cls)
    return {name: next(iter(values)) for name, values in out.items() if len(values) == 1}


def _page_result(state, rows=None):
    return {"state": state, "rows": rows or []}


def _visible_row(frame, y, spec, pictures, tab, classes, root):
    top, bottom = quest.SUPPORT_LIST[1], min(frame.shape[0], quest.SUPPORT_LIST[3])
    # Isolate just the combat readouts before sharpening small digits.
    # Keep the owner's name, comment, and friend status out of the OCR crops.
    offset = 40
    strip = np.zeros((320, 1500, 3), dtype=np.uint8)
    def visible(box):
        return y + box[1] >= top and y + box[3] <= bottom
    for box in (spec["levelBand"], spec["npBand"], spec["labelBox"], *spec["skillBoxes"]):
        left, a, right, b = box
        if visible(box):
            # Small padding for the interpolation kernel, clipped to the list.
            left, right = left - 3, right + 3
            a, b = max(a-3, top-y), min(b+3, bottom-y)
            strip[offset+a:offset+b, left:right] = frame[y+a:y+b, left:right]
    point = (spec["tap"][0], offset + spec["tap"][1])
    first = support.row_levels(strip, spec, point, pictures)
    second = {}
    if first.get("level") is None or first.get("np") is None or None in (first.get("skills") or []):
        sharp = cv.addWeighted(strip, 1.65, cv.GaussianBlur(strip, (5, 5), 1.7), -.65, 0)
        second = support.row_levels(sharp, spec, point, pictures)

    def number(key, limit, box, index=None):
        if not visible(box):
            return None
        for reading in (first, second):
            value = reading.get(key)
            if index is not None:
                value = value[index] if isinstance(value, (list, tuple)) and index < len(value) else None
            if value is not None:
                return int(value) if type(value) is not bool and isinstance(value, (int, np.integer)) and 1 <= value <= limit else None
        return None

    name = _identify(frame, y, root, tab) if visible(spec["face"]) else ""
    cls = classes.get(name) or (tab if tab in _SINGLE else None)
    grand = (bool(support.is_grand(frame, spec, y, pictures["grandLabel"]))
             if visible(spec["grandLabelBox"]) else None)
    return dict(name=name, cls=cls, level=number("level", 120, spec["levelBand"]),
                np=number("np", 5, spec["npBand"]), grand=grand,
                skills=[number("skills", 10, box, k) for k, box in enumerate(spec["skillBoxes"])],
                partial=not all(visible(box) for box in (
                    spec["face"], spec["levelBand"], spec["grandLabelBox"], spec["npBand"], *spec["skillBoxes"])))


def _page_tab(frame, resources):
    layout, classifier, readers = resources
    if (frame is None or frame.shape[:2] != (1080, 1920) or
            classifier.classify(frame)[0] != "support.list" or
            classifier.templates.present(frame, "dialog.mark")):
        return None
    return _tab(frame, layout, classifier, readers.spec["support"])


@lru_cache(maxsize=2)
def _owners(root):
    return {name:int(sid) for name,(sid,_) in _catalog(root).items()}


def _read_rows(frame, resources, root, ready, tab, positions, *, equipment=False, scores=False):
    readers = resources[2]
    spec = readers.spec["support"]
    pictures = support.support_pictures(readers)
    try:
        classes = _classes(root)
    except (OSError, ValueError, KeyError, TypeError):
        # A missing face catalogue must not hide visible levels and skills.
        classes = {}
    rows = []
    for y in positions:
        if not ready():
            return []
        row = _visible_row(frame, int(y), spec, pictures, tab, classes, root)
        # Keep the compact legacy API unchanged. A detailed page, continuous
        # scan and its drift check all read the same score badge.
        if (equipment or scores) and "star" in pictures:
            from . import support_boards
            if row["partial"]:
                row.update(classScore=None, grandScore=None)
            else:
                row.update(support_boards.inspect(frame, int(y), spec, root))
        if equipment and not row["partial"] and "star" in pictures:
            from . import support_equipment
            try:
                sid = _owners(root).get(row["name"]) if row["name"] else None
            except (OSError, ValueError, TypeError, KeyError):
                sid = None
            row.update(support_equipment.inspect(frame, int(y), row, spec, pictures, root, sid))
        rows.append(row)
    return rows


def _visible_page(frame, resources, root, ready, *, equipment=False):
    if not ready():
        return _page_result("changed")
    tab = _page_tab(frame, resources)
    if not tab:
        return _page_result("screen")
    spec = resources[2].spec["support"]
    positions = sorted(set(support.rows(frame, resources[1].templates, spec)))
    positions = [y for y in positions if quest.SUPPORT_LIST[1] <= y
                 and y + spec["levelBand"][3] <= frame.shape[0]]
    rows = _read_rows(frame, resources, root, ready, tab, positions, equipment=equipment)
    if not ready():
        return _page_result("changed")
    return _page_result("ok" if rows else "uncertain", rows)


def page(app, args, root):
    """Read exactly one current support screen on the connected idle worker."""
    if (not isinstance(args, dict) or set(args) not in ({"id"},{"id","equipment"}) or
            ("equipment" in args and args["equipment"] is not True) or
            not isinstance(args["id"], str) or not args["id"].strip()):
        raise ApiError(400, "error.api.args")
    return _idle_read(app, args, root, scan=False)


def scan_page(app, args, root):
    """Read one page, or consume a bound cursor for one measured MuMu drag."""
    if (not isinstance(args, dict) or set(args) not in ({"id"}, {"id", "cursor"})
            or not isinstance(args["id"], str) or not args["id"].strip()
            or ("cursor" in args and (not isinstance(args["cursor"], str)
                or len(args["cursor"]) != 24 or any(c not in "0123456789abcdef" for c in args["cursor"])))):
        raise ApiError(400, "error.api.args")
    return _idle_read(app, args, root, scan=True)


def raid_map(app, args, root):
    if (not isinstance(args, dict) or set(args) != {"id"} or
            not isinstance(args["id"], str) or not args["id"].strip()):
        raise ApiError(400, "error.api.args")
    return _idle_read(app, args, root, scan=False, raid=True)


def _idle_read(app, args, root, *, scan, raid=False):
    result = (lambda state: {"state": state}) if raid else (_scan_result if scan else _page_result)
    ident = args["id"]
    account = app.accounts.active_id
    def same_account():
        current = app.accounts.get(account) if account and app.accounts.active_id == account else None
        return current is not None and (current.get("server") or "CH") == "CH"
    if not same_account():
        return result("server")
    if app._known(ident).get("status") != "connected":
        return result("busy")
    worker = app._worker(ident)
    device = worker.device

    def ready():
        live = app.store.device(ident) or {}
        return (device is not None and worker.device is device and app.workers.get(ident) is worker
                and same_account() and live.get("status") == "connected"
                and not live.get("route") and not live.get("busy") and not getattr(worker, "_preparing", False)
                and worker._task is None and worker._watched is None and worker._route is None
                and (live.get("task") or {}).get("status") not in ("preparing", "running", "stopping"))

    key = id(worker)
    with _page_lock:
        if key in _page_pending or not ready():
            return result("busy")
        _page_pending.add(key)
    try:
        resources = app._resources_for("CH")
        if not ready():
            return result("busy")
        issued = time.monotonic()
        def read(frame):
            if time.monotonic()-issued > 3:
                return result("busy")
            try:
                if raid:
                    from .raid_map import read as read_map
                    return read_map(worker, frame, resources, ready)
                if scan:
                    return _scan_step(worker, ident, account, args.get("cursor"), frame,
                                      resources, Path(root), ready)
                return _visible_page(frame, resources, Path(root), ready, equipment=args.get("equipment") is True)
            except (OSError, ValueError, KeyError, TypeError, IndexError, cv.error):
                return result("uncertain")
        got = app.look(ident, read, keep=True)
        return got if ready() else result("changed")
    finally:
        with _page_lock:
            _page_pending.discard(key)


@dataclass
class _ScanCursor:
    key: str
    expires: float
    account: str
    ident: str
    device: object
    tab: str
    steps: int
    strip: np.ndarray
    thumb: tuple | None
    anchors: tuple
    positions: tuple
    readouts: tuple
    top: bool
    still: bool


def _scan_result(state, steps=0, *, rows=None, top=False, bottom=False, tab=None, cursor=None, reason=None):
    coverage_state = {"more": "checking", "done": "continuous"}.get(state, "uncertain")
    result = dict(state=state, steps=steps, rows=rows or [], cursor=cursor, coverage=coverage_state,
                  top=top, bottom=bottom, tab=tab)
    if reason or state == "changed":
        result["reason"] = reason or "ownership"
    return result


def _scan_strip(frame, positions, spec):
    # Compare each card separately in row-local coordinates. The broad strip
    # used by find120 also contains animated craft essences and badges, and
    # cannot distinguish late loading from actual movement. No player text.
    # The left edge of npBand overlaps the animated extra CE slots of a
    # Grand support. Keep only the actual NP area in the comparison.
    l,t,r,b = spec["npBand"]
    boxes = (spec["face"], spec["levelBand"], (max(580,l),t,r,b), *spec["skillBoxes"],
             (1518,197,1614,231))
    return np.asarray([cv.resize(frame[y+t:y+b, l:r], (24, 10), interpolation=cv.INTER_AREA)
                       for y in positions for l,t,r,b in boxes])


def _change(last, anchors, positions, thumb, strip):
    if len(last.positions) != len(positions) or not positions:
        return "rows"
    if any(abs(x-y) > 4 for x,y in zip(last.positions, positions)):
        return "motion"
    if last.thumb != thumb and (not last.thumb or not thumb or
                                any(abs(x-y) > 2 for x,y in zip(last.thumb, thumb))):
        return "rail"
    errors = np.abs(strip.astype(np.int16)-last.strip).mean(axis=(1,2,3))
    if errors.max() > 9:
        return "cards"
    if last.anchors != anchors or last.thumb != thumb or errors.max() > 4:
        return "recheck"
    return None


def _settle_again(device, resources, ready, tab, clock, cancel):
    """One independent, guarded re-read. Never drag to repair a discrepancy."""
    if not ready():
        return None
    clock.sleep(.12, cancel)
    if not ready():
        return None
    image = device.screenshot()
    return image if ready() and _page_tab(image, resources) == tab else None


def _readout(row):
    return (row["name"], row["level"], row["np"], *row["skills"],
            (row.get("classScore"), row.get("grandScore")), row["grand"])


def _compare_readouts(last, strip, rows):
    """High contrast changes need matching OCR, not a relaxed image gate."""
    changed = np.abs(strip.astype(np.int16)-last.strip).mean(axis=(1,2,3)) > 9
    if len(rows) != len(last.readouts):
        return "rows"
    fields = ("portrait", "level", "np", "skills", "skills", "skills", "scores", "grand")
    crops = len(fields) - 1
    for i,(expected, row) in enumerate(zip(last.readouts, rows)):
        for j,(a,b) in enumerate(zip(expected, _readout(row))):
            if a != b or (j < crops and changed[crops*i+j] and (not a or a == (None,None))):
                return fields[j]
        if changed[crops*i]:
            # A glow can change absolute brightness. Even when the atlas
            # guesses the same name, require the actual facial structure.
            old, new = last.strip[crops*i], strip[crops*i]
            if (min(old.std(), new.std()) < 3 or
                    cv.matchTemplate(old, new, cv.TM_CCOEFF_NORMED)[0,0] < .96):
                return "portrait"
    return None


def _verify_drift(device, resources, root, ready, last, frame, positions, thumb, reason, clock, cancel):
    # For a simple 1-4 pixel drift a single stable repeat is sufficient.
    # A discrepant combat crop requires two subsequent independent reads.
    repeats = 2 if reason == "cards" else 1
    result = None
    for _ in range(repeats):
        confirm = _settle_again(device, resources, ready, last.tab, clock, cancel)
        if confirm is None or _loading(confirm, resources[1]) or np.shares_memory(frame, confirm):
            return None, "unstable"
        spec = resources[2].spec["support"]
        checked, complete = _positions(confirm, resources[1], spec)
        mark = list_edge._thumb(confirm)
        if complete != positions or mark != thumb:
            return None, "unstable"
        again = _scan_strip(confirm, complete, spec)
        error = _change(last, checked, complete, mark, again)
        if error == "cards" and repeats == 2:
            rows = _read_rows(confirm, resources, root, ready, last.tab, complete, scores=True)
            error = _compare_readouts(last, again, rows)
        if error not in (None, "recheck"):
            result = error
        frame = confirm
    return (None, result) if result else (frame, None)


def _loading(frame, classifier):
    return (frame is not None and frame.shape[:2] == (1080, 1920)
            and not classifier.templates.present(frame, "dialog.mark")
            and classifier.templates.present(frame, "connecting"))


def _distance(before, after, old, new, thumb, mark):
    """Check both row continuity and rail travel, including repeated portraits."""
    if before is not None and np.shares_memory(before, after):
        return None
    shift = coverage.offset(before, after)
    if shift is None:
        shift = _long_shift(before, after, thumb, mark)
    if not coverage.adjacent(old, new, shift):
        return None
    if thumb and mark:
        height = thumb[1] - thumb[0] + 1
        if abs(mark[1] - mark[0] + 1 - height) > 8:
            return None
        travel = (sum(mark) - sum(thumb)) / 2
        if travel < -2 or (abs(shift) <= 8 and abs(travel) > 2):
            return None
        # The CH thumb stops shrinking on long lists. For those, its
        # physical size only proves a lower bound on content displacement.
        expected = travel * 810 / height
        if shift < expected - 46 or (height >= 105 and shift > expected + 46):
            return None
        if shift > 60 and travel <= 2:
            return None
    return shift


def _scan_step(worker, ident, account, key, frame, resources, root, ready):
    # A valid token is single-use even on a failed move. A new scan also
    # invalidates any pending move on this worker. Never reuse find120 tokens.
    last = getattr(worker, "_era_scan", None)
    if key and (not last or last.key != key):
        return _scan_result("changed", reason="cursor")
    worker._era_scan = None
    device = worker.device
    if not ready():
        return _scan_result("busy")
    classifier, spec = resources[1], resources[2].spec["support"]
    if key:
        if last.expires < time.monotonic():
            return _scan_result("changed", last.steps, reason="expired")
        if last.ident != ident or last.device is not device or last.account != account:
            return _scan_result("changed", last.steps)
        clock, cancel = Clock(), Cancel()
        if _loading(frame, classifier):
            frame = _settle_again(device, resources, ready, last.tab, clock, cancel)
            if frame is None or _loading(frame, classifier):
                return _scan_result("changed", last.steps, reason="loading")
    tab = _page_tab(frame, resources)
    if not tab:
        return _scan_result("changed" if key else "screen", reason="screen")
    anchors, positions = _positions(frame, classifier, spec)
    thumb = list_edge._thumb(frame)
    edge = list_edge.edge(frame)
    top, steps, still = edge == "top", 0, False
    unread = positions
    if key:
        steps, top = last.steps, last.top
        if last.tab != tab:
            return _scan_result("changed", steps, reason="tab")
        strip = _scan_strip(frame, positions, spec)
        reason = _change(last, anchors, positions, thumb, strip)
        if reason in ("recheck", "cards"):
            frame, reason = _verify_drift(device, resources, root, ready, last, frame, positions, thumb,
                                          reason, clock, cancel)
            if reason:
                return _scan_result("changed", steps, reason=reason)
            edge = list_edge.edge(frame)
        elif reason:
            return _scan_result("changed", steps, reason=reason)
        raw = mumu_scroll.driver(device)
        if raw is None:
            return _scan_result("uncertain", steps, top=top, tab=tab, reason="driver")
        # app.look captured the same position as the previous settled read.
        # No retry, reverse swipe, refresh, tap, or uncalibrated fallback.
        distance = coverage.forward_limit(positions)
        if not ready() or mumu_scroll.driver(device) is not raw or last.expires < time.monotonic():
            return _scan_result("changed", steps)
        mumu_scroll.drag(device, raw, distance, cancel)
        steps += 1
        if not ready():
            return _scan_result("changed", steps)
        start = clock.now()
        reached = scroll.settled(device, quest.SUPPORT_LIST, clock, cancel, poll=.10, most=1.5)
        if clock.now() - start >= 1.5:
            return _scan_result("uncertain", steps, top=top, tab=tab, reason="timeout")
        if _loading(reached, classifier):
            reached = _settle_again(device, resources, ready, tab, clock, cancel)
            if reached is None or _loading(reached, classifier):
                return _scan_result("changed", steps, reason="loading")
        if not ready() or _page_tab(reached, resources) != tab:
            return _scan_result("changed", steps, reason="after")
        old, before_edge = positions, edge
        anchors, positions = _positions(reached, classifier, spec)
        mark = list_edge._thumb(reached)
        shift = _distance(frame, reached, old, positions, thumb, mark)
        if shift is None:
            return _scan_result("uncertain", steps, top=top, tab=tab, reason="gap")
        # A repeated servant on another player's row is a distinct slot.
        # Suppress only anchors already seen at this measured translation.
        unread = tuple(y for y in positions if round((y + shift - old[-1])/300) > 0)
        frame, thumb, edge = reached, mark, list_edge.edge(reached)
        still = abs(shift) <= 8
        if still and edge == "bottom" and before_edge == edge:
            reason = _change(last, anchors, positions, thumb, _scan_strip(frame, positions, spec))
            if reason in ("recheck", "cards"):
                frame, reason = _verify_drift(device, resources, root, ready, last, frame, positions,
                                              thumb, reason, clock, cancel)
            if reason:
                return _scan_result("changed", steps, reason=reason)
            edge = list_edge.edge(frame)
        elif still:
            edge = None
    if not ready():
        return _scan_result("changed", steps)
    rows = _read_rows(frame, resources, root, ready, tab, unread, equipment=True) if unread else []
    if not ready():
        return _scan_result("changed", steps)
    # An edge hint alone does not prove the bottom: require a stopped drag,
    # confirmed on both sides, and no clipped trailing row.
    bottom = still and edge == "bottom" and positions and anchors[-1] == positions[-1]
    args = dict(rows=rows, top=top, bottom=bool(bottom), tab=tab)
    if (not positions or any(abs(b-a-300) > 3 for a,b in zip(anchors, anchors[1:]))
            or any(row["partial"] for row in rows)):
        return _scan_result("uncertain", steps, reason="rows", **args)
    if bottom:
        return _scan_result("done" if top else "uncertain", steps, reason=None if top else "top", **args)
    if steps >= coverage.MAX_PAGES or (still and last.still):
        return _scan_result("uncertain", steps, reason="limit" if steps>=coverage.MAX_PAGES else "bottom", **args)
    # Carry evidence by measured position, including the overlap that was
    # suppressed from this reply. A reused portrait is not a row identifier.
    evidence = {y:_readout(row) for y,row in zip(unread, rows)}
    if key:
        for y in positions:
            if y not in evidence:
                index = min(range(len(old)), key=lambda i: abs(old[i]-y-shift))
                if abs(old[index]-y-shift) > 8:
                    return _scan_result("uncertain", steps, reason="gap", **args)
                evidence[y] = last.readouts[index]
    token = secrets.token_hex(12)
    worker._era_scan = _ScanCursor(token, time.monotonic()+60, account, ident, device, tab, steps,
                                   _scan_strip(frame, positions, spec), thumb, anchors, positions,
                                   tuple(evidence[y] for y in positions), top, still)
    return _scan_result("more", steps, cursor=token, **args)
