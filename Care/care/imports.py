"""Account-local selection of an imported gameplay snapshot.

Use the timestamp encoded by the importer, never the backup/restore mtime.
The native login file itself is never opened here.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from functools import lru_cache
import hashlib
from pathlib import Path
import re

STAMP = re.compile(r"toplogin-(\d{8}-\d{6})(?:-(\d+))?\.parsed\.json")
RAW = re.compile(r"toplogin-(\d{8}-\d{6})(?:-(\d+))?\.txt")
CLOCK_SKEW = timedelta(minutes=5)
STALE_HOURS = 24


@lru_cache(maxsize=256)
def stamp(name):
    match = STAMP.fullmatch(name) or RAW.fullmatch(name)
    if not match:
        raise ValueError("不是有效的导入批次")
    try:
        return datetime.strptime(match[1], "%Y%m%d-%H%M%S"), int(match[2] or 0)
    except ValueError:
        raise ValueError("导入时间无效，请重新获取用户数据") from None


def latest_parsed(folder: Path) -> Path | None:
    """Newest complete file pair or parsed-only batch in one account folder.

    A newer login still being imported (or a failed import) must never cause
    an older list to authorize enhancement. Only names are needed to check it.
    """
    directory = Path(folder).absolute() / "sniffs"
    if directory.resolve() != directory:
        raise ValueError("导入目录重定向，无法确认当前账号")
    if not directory.is_dir():
        return None
    parsed = raw = None
    for path in directory.iterdir():
        if STAMP.fullmatch(path.name):
            if parsed is None or stamp(path.name) > stamp(parsed.name):
                parsed = path
            elif stamp(path.name) == stamp(parsed.name):
                raise ValueError("导入批次编号冲突，请重新获取用户数据")
        elif RAW.fullmatch(path.name):
            if raw is None or stamp(path.name) > stamp(raw.name):
                raw = path
    if parsed is None:
        return None
    if parsed.is_symlink() or not parsed.is_file():
        raise ValueError("从者快照不是普通文件")
    if raw and stamp(raw.name) > stamp(parsed.name):
        return None
    return parsed


def signature(path):
    meta = path.stat()
    return path, meta.st_mtime_ns, meta.st_size, meta.st_ino


def revision(source):
    """Opaque local version, independent of the path, player, file ID and contents."""
    path, modified, size, _ = source
    when, suffix = stamp(path.name)
    data = f"{when.isoformat()}|{suffix}|{modified}|{size}".encode("ascii")
    return hashlib.sha256(data).hexdigest()[:24]


def batch(folder):
    path = latest_parsed(folder)
    if not path:
        raise FileNotFoundError("当前账号尚无已完成的导入")
    if stamp(path.name)[0] > datetime.now() + CLOCK_SKEW:
        raise ValueError("导入时间在未来，需检查系统时钟或重新导入")
    return signature(path)


def same_server(data, region):
    """Reject a snapshot explicitly marked for a different game server."""
    aliases = {"CN": "CH", "NA": "EN", "CNTW": "TW"}
    expected = aliases.get(region, region)
    for row in (data, data.get("summary"), data.get("account")):
        if not isinstance(row, dict):
            continue
        for key in ("region", "server"):
            actual = row.get(key)
            if actual not in (None, "") and (not isinstance(actual, str) or aliases.get(actual, actual) != expected):
                return False
    return True


@lru_cache(maxsize=8)
def _ready(root, source):
    # Cache the boolean only. Do not retain a roster, player ID or login data.
    from .planner import load_local
    roster = load_local(root, roster_path=source[0])
    return roster.roster_complete and any(not s.storage for s in roster.servants)


def snapshot_status(history):
    result = dict(ready=False, reason="missing", at=None, ageHours=None)
    if history is None:
        return result
    try:
        history.check()
        path = latest_parsed(history.folder)
        if not path:
            return result
        when = stamp(path.name)[0]
        age = datetime.now()-when
        result.update(at=when.isoformat(), ageHours=max(0, int(age.total_seconds()//3600)))
        if age < -CLOCK_SKEW:
            result["reason"] = "future"
        elif result["ageHours"] >= STALE_HOURS:
            # An age warning is informational. Live eligibility requires a
            # verified roster and a fresh in-game check at the actual spend.
            result["reason"] = "stale"
        else:
            source = signature(path)
            ready = _ready(history.folder.parents[2], source)
            if source != batch(history.folder):
                result["reason"] = "changed"
            else:
                result.update(ready=ready, reason="ok" if ready else "incomplete",
                              revision=revision(source))
        history.check()
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        result.update(ready=False, reason="incomplete")
    return result
