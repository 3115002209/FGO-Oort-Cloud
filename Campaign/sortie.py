"""One explicit advisory acknowledgement for one desktop single-team request.

The ordinary task API, queue and rotation never set this context. No extra
permissions are written to disk or supplied to the game worker.
"""
from __future__ import annotations

from contextvars import ContextVar
from dataclasses import dataclass, field
from hashlib import sha256
import json
from pathlib import Path
from threading import Lock

from witchalice_app.api_error import ApiError
from . import safety


_LOCK = Lock()
_CURRENT = ContextVar("oort_sortie_confirmation", default=None)
_FLAGS = {"here", "teapot", "stormpod", "leftoverAp", "shutdown", "again", "queued"}
_FIELDS = {"id", "team", "data", "times", "support", "apples", *_FLAGS}


def _changed():
    raise ApiError(409, "error.task.team", "账号、队伍、出击设置或警告已变化，请重新核对后确认。")


def _request(args):
    if not isinstance(args, dict):
        raise ApiError(400, "error.api.args")
    safety.check_payload(args)
    file, device = args.get("team"), args.get("id")
    times, apples = args.get("times"), args.get("apples")
    if (args.keys() - _FIELDS or not isinstance(file, str) or not file or Path(file).name != file
            or not isinstance(device, str) or not device
            or (args.get("data") is not None and not isinstance(args["data"], dict))
            or (times is not None and (type(times) is not int or not 0 <= times <= 999))
            or (apples is not None and not isinstance(apples, list))
            or (args.get("support") is not None and not isinstance(args["support"], str))
            or any(type(args.get(k, False)) is not bool for k in _FLAGS)
            or args.get("queued") or args.get("again")):
        raise ApiError(400, "error.api.args")
    return args


def _binding(app, request):
    """Bind even inline drafts to this import, device, request and saved file."""
    from .rotation import context
    from .recovery import _scope, _team_version
    try:
        file = request["team"]
        account = app.accounts.active_id
        owner = context(app, request["id"])
        version = _team_version(app, _scope(app), file)
        if app.teams.get(file) and version is None:
            _changed()
        payload = json.dumps(request, sort_keys=True, ensure_ascii=False, allow_nan=False).encode()
        if account != app.accounts.active_id:
            _changed()
        return account, owner, version, sha256(payload).digest()
    except (AttributeError, KeyError, TypeError, ValueError, OSError):
        _changed()


def _parse(app, file, data):
    # Keep every native format, dedicated party and trial-only guard. Collect
    # the pillar advice separately so that it can be shown with the other notes.
    token = safety._PURPOSE.set("inspect")
    try:
        return app._asked_team(file, data)
    finally:
        safety._PURPOSE.reset(token)


def plan(app, data):
    warnings = []
    safety.check_review(data, warnings)
    team = _parse(app, "preview.json", data)
    safety.check_pillar_group((team,), app=app, warnings=warnings)
    return dict(valid=True, server=team.server, warnings=list(dict.fromkeys(warnings)))


@dataclass
class _Attempt:
    app: object
    request: dict
    binding: tuple
    expected: tuple
    warnings: list = field(default_factory=list)
    used: bool = False

    def verify(self, app, file, team):
        # This runs after native task.start parses the actual team and before
        # it acquires resources, creates any task state or starts a worker.
        if app is not self.app or file != self.request["team"] or team.server != self.binding[1][1]:
            _changed()
        safety.check_pillar_group((team,), app=app, warnings=self.warnings)
        if tuple(dict.fromkeys(self.warnings)) != self.expected or _binding(app, self.request) != self.binding:
            _changed()


def claim(app, request):
    attempt = _CURRENT.get()
    if attempt is not None:
        if attempt.used or attempt.app is not app or _binding(app, request) != attempt.binding:
            _changed()
        attempt.used = True
    return attempt


def dispatch(app, name, args, native_call):
    if name == "era.sortie.check":
        request = _request(args)
        binding = _binding(app, request)
        file, data = request["team"], request.get("data")
        warnings = []
        safety.reviewed(app, file, data, warnings=warnings)
        team = _parse(app, file, data)
        safety.check_pillar_group((team,), app=app, warnings=warnings)
        if team.server != binding[1][1] or binding != _binding(app, request):
            _changed()
        reasons = tuple(dict.fromkeys(warnings))
        with _LOCK:
            book = app.__dict__.setdefault("_era_sorties", {})
            if reasons:
                book[request["id"]] = binding, reasons
            else:
                book.pop(request["id"], None)
        return dict(warnings=list(reasons))

    if (name != "era.sortie.try" or not isinstance(args, dict)
            or args.keys() != {"request", "warnings", "expectedAccount"}
            or not isinstance(args["warnings"], list) or not args["warnings"]
            or not all(isinstance(v, str) and v.strip() for v in args["warnings"])):
        raise ApiError(400, "error.api.args")
    request = _request(args["request"])
    with _LOCK:
        old = getattr(app, "_era_sorties", {}).pop(request["id"], None)
    binding = _binding(app, request)
    reasons = tuple(args["warnings"])
    if args["expectedAccount"] != binding[0] or old != (binding, reasons):
        _changed()
    token = _CURRENT.set(_Attempt(app, request, binding, reasons))
    try:
        return native_call(app, "task.start", request)
    finally:
        _CURRENT.reset(token)
