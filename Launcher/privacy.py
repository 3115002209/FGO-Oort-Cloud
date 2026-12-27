"""Keep account history scoped and diagnostic files independent of personal data."""
from __future__ import annotations

from functools import wraps
import json
from pathlib import Path
import re
import sys
import threading
from uuid import uuid4
from zipfile import ZipFile, ZIP_DEFLATED

_OWNER = "eraOwner"
_STATES = frozenset(("running", "preparing", "stopping", "stopped", "done", "failed"))
_FRUIT = ("gold", "silver", "blue", "copper")
_SCREENS = frozenset(("home", "support.list", "support.loading", "loading", "party",
    "party.edit", "quest.list", "quest.map", "battle.command", "battle.cards", "results",
    "run.again", "bond", "drops", "apple.list", "apple.confirm", "ap.short", "unknown",
    "box.full", "battle.lost", "defeat", "continue.confirm", "battle.revive"))
_ENDS = frozenset(("rotation.next", "bond.care", "done", "stopped", "prepare", "internal",
    "support.none", "party.stuck", "apple.none", "wait.timeout", "battle.timeout",
    "read.timeout", "device.lost", "lantern.none", "box.stuck", "box.enhanceTimeout",
    "start.outside", "start.unknown", "bond.full", "stormpod.skip", "start.stuck"))
_EVENTS = frozenset(("support", "support.ok", "support.class", "support.refresh",
    "rotation.continue", "rotation.bondNine", "rotation.changeParty", "battle", "battle.opening",
    "apple", "apple.unasked", "apple.out", "bond", "screen", "party", "party.saved",
    "party.same", "party.retry", "skill.time", "quest.last", "lantern.careStop", "run",
    "finished", "task", "cards", "interruption", "entry.retry", "nav.retry", "box.care"))
_TIME = re.compile(r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[,.]\d{3}\s+")
_KIND = re.compile(r"\b(?:witchalice\.worker|witchalice\.task|witchalice\.quest):\s+(.*)")
_COUNT = re.compile(r"\b(runs|of|used|turn|np|level|pages|place|refreshes|attempt|skill|servant)=(\d{1,4})(?=[,\s]|$)")
_SAFE = re.compile(r"\b(id|apple|ended|button|screen|status)=([\w.]+)(?=[,\s]|$)")
_VALUES = {"id":_SCREENS, "screen":_SCREENS, "ended":_ENDS, "apple":_FRUIT,
           "button":("run.again.yes", "run.again.no"), "status":_STATES}


def owner(app):
    """An opaque account key shared with the recovery ledger, never a login ID."""
    from Campaign.recovery import _scope
    try:
        return _scope(app)[1]
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError):
        return None


def bound_record(app, record):
    """Never attribute an old worker to the newly selected account."""
    from Campaign.recovery import _tag
    try:
        worker = app.workers.get(record["device"])
        bound = worker._era_record
        scope = bound.scope
        if (bound.worker is worker and bound.app is app and scope[1] == owner(app)
                and worker.device_id == record["device"]
                and bound.row["team"] == _tag(scope, "team", record["team"])
                and worker._task_state.get("started") == record["started"]):
            return scope[1]
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


def belongs(row, token, legacy=False):
    if not isinstance(row, dict):
        return False
    if legacy:
        # Unattributed old rows require a separate, explicit local request.
        return _OWNER not in row and not any(k in row for k in ("accountId","account","userId"))
    return bool(token and row.get(_OWNER) == token)


def _count(n):
    return n if type(n) is int and 0 <= n <= 9999 else 0


def _choice(value, allowed):
    return value if isinstance(value, str) and value in allowed else "unknown"


def diagnostic(task, version):
    """Construct a new document. No raw log, names, paths, settings or frames."""
    apples = task.get("apples")
    if not isinstance(apples, dict):
        apples = {}
    events = task.get("log")
    timeline = []
    if isinstance(events, list):
        for row in events[-100:]:
            if not isinstance(row, dict):
                continue
            event = _choice(row.get("event", row.get("kind")), _EVENTS)
            if event != "unknown":
                timeline.append(event)
    return dict(format=1, version=version, python=list(sys.version_info[:3]),
                status=_choice(task.get("status"), _STATES),
                ended=_choice(task.get("ended"), _ENDS),
                screen=_choice(task.get("screen"), _SCREENS),
                runs=_count(task.get("runs")), times=_count(task.get("times")),
                apples={k:_count(apples.get(k)) for k in _FRUIT}, events=timeline)


def export(folder, task, version):
    base = Path(folder).absolute()
    target = base / "diagnostics"
    if base.resolve() != base or target.resolve() != target or target.is_symlink():
        raise OSError("Invalid diagnostics directory")
    target.mkdir(parents=True, exist_ok=True)
    if target.resolve(strict=True) != target:
        raise OSError("Invalid diagnostics directory")
    data = json.dumps(diagnostic(task, version), indent=2)
    path = target / ("FGO-report-" + uuid4().hex + ".zip")
    with path.open("xb") as stream, ZipFile(stream, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("summary.json", data)
    return str(path)


def log_line(line):
    """Retain a known event and typed fields, never an arbitrary exception."""
    stamp = _TIME.match(line)
    if not stamp:
        return ""
    prefix = stamp.group(0)
    match = _KIND.search(line)
    if not match:
        return ""
    details = match[1].rsplit(": ", 1)[-1]
    # Device names may themselves contain colons. Look only for known events.
    event = details.split(" ", 1)[0].rstrip(":")
    if event not in _EVENTS:
        if "task failed" in match[1]:
            event = "task.failed"
        elif "task started" in match[1]:
            event = "task.started"
        else:
            return ""
    values = [k+"="+v for k,v in _COUNT.findall(details)]
    values.extend(k+"="+v for k,v in _SAFE.findall(details) if v in _VALUES[k])
    if event == "task.failed":
        values.extend(code for code in sorted(_ENDS) if code in match[1] and "." in code)
    return prefix + "FGO " + " ".join([event,*values]) + "\n"


class SafeLog:
    """Only the GUI's redirected stream. The MCP stdio transport is untouched."""
    encoding = "utf-8"
    errors = "replace"

    def __init__(self, dest):
        self.dest = dest
        self.current = threading.local()

    def write(self, value):
        if not isinstance(value, str):
            raise TypeError("expected text")
        lines = (getattr(self.current, "pending", "") + value).split("\n")
        self.current.pending = lines.pop()[:4096]
        for line in lines:
            projected = log_line(line[:4096])
            if projected:
                self.dest.write(projected)
        return len(value)

    def flush(self):
        self.dest.flush()

    def isatty(self):
        return False


def startup_error(exc):
    # No traceback, arbitrary exception string or local environment.
    kind = type(exc).__name__
    return _choice(kind, ("OSError","FileNotFoundError","PermissionError","ModuleNotFoundError",
        "ImportError","KeyError","ValueError","RuntimeError","TypeError","JSONDecodeError",
        "AttributeError","AssertionError","TimeoutError","UnicodeDecodeError","MemoryError"))


def install(entry, version):
    from witchalice_app.runs import Runs
    from witchalice_app.tasks_api import TasksApi
    if getattr(TasksApi, "_era_private_history", False):
        return
    finished, recent = TasksApi._finished, TasksApi.recent_runs
    redirect = entry.log_to_file

    @wraps(redirect)
    def private_log(folder):
        redirect(folder)
        sys.stderr = sys.stdout = SafeLog(sys.stdout)

    @wraps(finished)
    def tagged(app, record, recorder):
        # Use a copy so task state and responses never inherit an owner field.
        return finished(app, dict(record, eraOwner=bound_record(app,record)), recorder)

    @wraps(recent)
    def scoped(app, id, since):
        token = owner(app)
        if not token:
            return {"tasks":[]}
        rows = recent(app,id,since)["tasks"]
        tasks = [{k:v for k,v in row.items() if k!=_OWNER}
                 for row in rows if belongs(row,token)]
        return {"tasks":tasks if token == owner(app) else []}

    def package(runs, task):
        return export(runs.folder, task, version)

    entry.log_to_file = private_log
    TasksApi._finished = tagged
    TasksApi.recent_runs = scoped
    Runs.diagnostics = package
    TasksApi._era_private_history = True
