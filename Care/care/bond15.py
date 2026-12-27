"""Local, account-scoped record of owned servants confirmed at bond 15.

An imported snapshot may be older than a settled battle. The short list of
confirmed IDs can only grow automatically. It never overrides the game export.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import json
import os
from pathlib import Path
import re
import tempfile
import threading

from .imports import STAMP as _STAMP, latest_parsed, same_server
from .planner import inactive

_LOCK = threading.RLock()


def confirmed(level, cap):
    # A cap of 15 alone also occurs at 14/15. Some results omit the cap.
    return type(level) is int and level == 15 and (cap is None or type(cap) is int and cap == 15)


def _read(path):
    if path.is_symlink() or path.resolve() != path:
        raise ValueError("羁绊记录路径异常")
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return {}


def _parsed(folder, server, thresholds=None):
    """Only a complete, locally parsed export, intersected with owned copies."""
    path = latest_parsed(folder)
    if not path:
        return set()
    try:
        data = _read(path)
        summary = data.get("summary", {})
        cards = data["servants"]
        if (summary.get("salvaged") or data.get("complete") is False or not isinstance(cards, list)
                or summary.get("servants", len(cards)) != len(cards)
                or not same_server(data, server)):
            return set()
        owned = {c["svtId"] for c in cards if type(c.get("svtId")) is int
                 and c["svtId"] > 0 and not inactive(c)}
        top, readings = set(), {}
        for card in cards + data.get("collection", []):
            sid = card.get("svtId")
            if type(sid) is not int or sid not in owned or inactive(card):
                continue
            level = card.get("friendshipRank", card.get("bondLevel"))
            cap = card.get("bondCap")
            extra = card.get("friendshipExceedCount")
            if cap is None and type(extra) is int and extra in range(6):
                cap = 10 + extra
            if confirmed(level, cap):
                top.add(sid)
            # A parsed-only installation has no native login profile. It can
            # still supply a stop threshold, never a standalone spend approval.
            if (type(level) is int and 9 <= level < 15
                    and (cap is None or type(cap) is int and max(10, level) <= cap <= 15)):
                reading = {"level": level, "cap": cap, "max": level == cap}
                if sid not in readings or level > readings[sid]["level"] or (
                        level == readings[sid]["level"] and cap is not None):
                    readings[sid] = reading
        if thresholds is not None:
            thresholds.update(readings)
        return top
    except (OSError, ValueError, KeyError, AttributeError, TypeError):
        # The optional parsed export can be unavailable during an import.
        return set()


@dataclass(frozen=True)
class History:
    folder: Path
    server: str
    manager: object
    _stamp: tuple = field(init=False, repr=False)

    def __post_init__(self):
        object.__setattr__(self, "_stamp", self._identity())

    def _identity(self):
        # A new import can replace the player without changing the local
        # account key. Keep this comparison in memory only.
        key = self.folder.name
        meta = self.manager.get(key)
        if (not isinstance(meta, dict) or meta.get("server") != self.server
                or meta.get("id", key) != key):
            raise ValueError("任务账号或区服已变化")
        return (meta.get("createdAt"), meta.get("userId"), (meta.get("lastImport") or {}).get("at"))

    @classmethod
    def bind(cls, root, manager, active, server):
        if manager is None:  # Standalone replays have no account or persistent state.
            return None
        if (not isinstance(active, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", active)
                or server != "CH"):
            raise ValueError("无法确认国服账号")
        result = cls(root / "config/accounts" / active, server, manager)
        result.check()
        return result

    def check(self):
        key = self.folder.name
        if (self.manager.active_id != key or self.folder.resolve(strict=True) != self.folder
                or Path(self.manager.account_dir(key)).resolve(strict=True) != self.folder
                or self._identity() != self._stamp):
            raise ValueError("任务账号或区服已变化")

    @property
    def path(self):
        return self.folder / f"care-bond15-{self.server}.json"

    def _stored(self):
        data = _read(self.path)
        if data == {} and not self.path.exists():
            return set()
        if (not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1
                or data.get("server") != self.server or not isinstance(data.get("ids"), list)
                or any(type(i) is not int or i <= 0 for i in data["ids"])):
            raise ValueError("已满 15 绊记录格式异常")
        return set(data["ids"])

    def known(self, catalog, *, thresholds=None):
        self.check()
        ids = self._stored()
        roster = _read(self.folder / "roster.json").get("servants", {}).get(self.server, {})
        for name, row in roster.items():
            if (name in catalog and row.get("bondFrom", "results") in ("results", "lantern", "login")
                    and confirmed(row.get("bondLevel"), row.get("bondCap"))):
                ids.add(int(catalog[name][0]))
        ids.update(_parsed(self.folder, self.server, thresholds))
        return ids

    def remember(self, ids):
        """Merge only validated IDs and never truncate the previous file in place."""
        if not ids:
            return
        if any(type(i) is not int or i <= 0 for i in ids):
            raise ValueError("从者图鉴编号无效")
        with _LOCK:
            self.check()
            if ids <= self._stored():
                return
            lock = self.path.with_suffix(".lock")
            if lock.is_symlink() or lock.resolve() != lock:
                raise ValueError("羁绊记录锁路径异常")
            # Separate desktop and command-line workers may finish simultaneously.
            with lock.open("a+b") as file:
                if os.name == "nt":
                    import msvcrt
                    file.seek(0)
                    msvcrt.locking(file.fileno(), msvcrt.LK_LOCK, 1)
                else:
                    import fcntl
                    fcntl.flock(file.fileno(), fcntl.LOCK_EX)
                current = self._stored()
                if ids <= current:
                    return
                data = {"version": 1, "server": self.server, "ids": sorted(current | ids)}
                temp = None
                try:
                    with tempfile.NamedTemporaryFile(mode="w", dir=self.folder, encoding="utf-8",
                                                     delete=False, prefix="bond15-", suffix=".tmp") as f:
                        temp = Path(f.name)
                        json.dump(data, f, ensure_ascii=False)
                        f.write("\n")
                        f.flush()
                        os.fsync(f.fileno())
                    self.check()
                    os.replace(temp, self.path)
                finally:
                    if temp is not None:
                        temp.unlink(missing_ok=True)
