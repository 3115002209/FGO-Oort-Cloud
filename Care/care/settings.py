"""Per-account CH care policy and crash-safe local daily resource budgets.

No player name, game credentials, screenshots or player copy IDs are stored.
A failed/ambiguous submission retains its reservation to avoid double spending.
"""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import tempfile
import threading
import uuid

from .bond15 import History
from . import grail, lanterns
from .imports import latest_parsed, snapshot_status

SETTINGS = Path(__file__).resolve().parents[1] / "care-settings.json"
_KEYS = ("lanterns", "embers", "grails")
_LABEL = dict(lanterns="梦火", embers="种火", grails="圣杯")
_LOCK = threading.RLock()
_LEGACY = object()
_last = {"phase": "idle", "message": "等待国服任务", "at": ""}
_scoped = {}
_INVALID = (OSError, ValueError, KeyError, AttributeError, TypeError)
_ROUTES = {"box": ("native", "pause", "feed"), "cap": ("pause", "suggest", "lantern"),
           "at15": ("allow", "pause", "suggest", "replace"), "nine": ("pause", "suggest", "replace")}
_MAPPING = {"lanterns": ("cap", "lantern"), "embers": ("box", "feed")}


class DailyLimitReached(RuntimeError):
    """No room for the proposed batch. Not an account or ledger failure."""


class PolicyConflict(ValueError):
    """The draft no longer matches the account's saved policy."""


def _revision(data):
    # Include effective settings as well as the write ID. Older clients may
    # change a switch without updating that ID. A read never creates a file.
    raw = json.dumps(data, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def post_defaults(switches: dict) -> dict:
    """Default decisions for old clients that send only boolean switches."""
    return dict(box="feed" if switches.get("embers") is True else "native",
                cap="lantern" if switches.get("lanterns") is True else "pause",
                nine="replace", at15="allow")


def _validate_post(values):
    if (not isinstance(values, dict) or not values
            or any(k not in _ROUTES or v not in _ROUTES[k] for k, v in values.items())):
        raise ValueError("战后处理选项无效")


def dry_run(post: dict, *, event="bond", level=None, rarity=None, capped=False, own=True,
            place=None, servantId=None, lantern_rules=None, exempt=()):
    """Shared decision for previews and results. No I/O and no authorization to spend."""
    _validate_post(post)
    if type(capped) is not bool or type(own) is not bool:
        raise ValueError("请明确是否为自有从者及羁绊已满")
    if ((place is not None and (type(place) is not int or place not in range(1,7)))
            or (servantId is not None and (type(servantId) is not int or servantId <= 0))):
        raise ValueError("从者图鉴编号或队伍位置无效")
    rules = {**post_defaults({}), **post}

    def decide(action, detail):
        if action == "suggest":
            detail += "，已暂停，建议换人"
        elif action == "replace":
            detail += "。仅在本次出击已获准修改编队时，尝试更换不参战的后排。优先选择未到 9 绊的原生 1～4 星中羁绊最高者，无法安全换人时暂停。"
        return {"action": action, "reason": detail}

    if event == "box":
        return decide(rules["box"], {"native": "从者满仓，按游戏任务原有策略处理",
                                    "pause": "从者满仓，按战后设置暂停，不消耗材料",
                                    "feed": "从者满仓，核对主本后喂种火"}[rules["box"]])
    if event != "bond":
        raise ValueError("未知的战后事件")
    if own is False:
        return decide("continue", "助战不参与自有从者羁绊判定")
    if type(level) is not int or level not in range(16):
        return decide("pause", "未能确认羁绊等级")
    if level == 15 and place in exempt:
        return decide("allow", f"第 {place} 位已豁免 15 绊保护，继续上场，不使用梦火")
    if level == 15 and type(rarity) is int and rarity == 5:
        return decide(rules["at15"], "原生五星已达 15 绊")
    target = 0
    if rules["cap"] == "lantern":
        target = lanterns.target(lantern_rules or lanterns.defaults(), servantId, rarity)
    if type(rarity) is not int or (rarity not in range(1,6) and not (rarity == 0 and level < target)):
        if level >= 9 or capped:
            return decide("pause", "无法核对原生星级，不使用梦火")
    elif rarity < 5 and level >= 9 and level >= target:
        return decide(rules["nine"], f"原生 {rarity} 星，羁绊已达 {level}")
    if capped:
        if level < 10:
            return decide("pause", "未达到使用梦火所需的 10 绊")
        if rules["cap"] == "lantern":
            if not target:
                return decide("pause", "羁绊已满，不在梦火名单中，已暂停")
            if level >= target:
                return decide("pause", f"已达到梦火目标 {target} 绊，暂停且不再使用梦火")
            return decide("lantern", f"当前羁绊已满，核对身份和额度后使用梦火，每次一个，最多开放至 {target} 绊")
        return decide(rules["cap"], "羁绊已满，不使用梦火")
    if target and rarity < 5 and level >= 9:
        return decide("continue", f"已指定梦火目标 {target} 绊，在达到目标前保留该从者")
    return decide("continue", "未达到暂停条件")


def _scope(app):
    config = Path(app.data_dir).absolute()
    if config.name != "config" or config.resolve() != config:
        raise ValueError("无法验证账号配置目录")
    manager = app.accounts
    history = History.bind(config.parent, manager, manager.active_id, "CH")
    if history is None:
        raise ValueError("未选择有效国服账号")
    return history


def _local_file(path):
    if (path.resolve() != path.absolute() or path.is_symlink()
            or (path.exists() and (not path.is_file() or path.stat().st_nlink != 1))):
        raise ValueError("养成文件不能指向其他文件或目录")


def _unique_fields(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("养成文件中存在重复字段，无法确认额度")
    return obj


def _read(path):
    _local_file(path)
    if not path.exists():
        return None
    data = json.loads(path.read_text("utf-8-sig"), object_pairs_hook=_unique_fields)
    if not isinstance(data, dict):
        raise ValueError("养成文件格式异常")
    return data


def _save(path, data, scope=None):
    _local_file(path)
    temp = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, encoding="utf-8",
                                         delete=False, prefix="care-", suffix=".tmp") as f:
            temp = Path(f.name)
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        if scope is not None:
            scope.check()
        _local_file(path)
        os.replace(temp, path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


@contextmanager
def _exclusive(scope):
    # Desktop and terminal workers share the same filesystem. Keep this
    # critical section short and never hold it while talking to a device.
    with _LOCK:
        scope.check()
        lock = scope.folder.parent.parent / "care-policy.lock"
        _local_file(lock)
        with lock.open("a+b") as f:
            if os.name == "nt":
                import msvcrt
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_LOCK, 1)
            else:
                import fcntl
                fcntl.flock(f.fileno(), fcntl.LOCK_EX)
            scope.check()
            yield


def _flags(values):
    return {k: isinstance(values, dict) and values.get(k) is True for k in _KEYS}


def _legacy(scope):
    # Only an existing sole account can inherit an old installation's
    # settings. An account created after the legacy file cannot claim it.
    folder = scope.folder
    root = folder.parents[2]
    if not SETTINGS.absolute().is_relative_to(root) or not SETTINGS.is_file():
        return {}
    if any(p != folder and p.is_dir() for p in folder.parent.iterdir()):
        return {}
    if (getattr(folder.stat(), "st_birthtime_ns", 0) > SETTINGS.stat().st_mtime_ns
            or not latest_parsed(folder)):
        return {}
    return _read(SETTINGS) or {}


def _validate_limits(values):
    if (not isinstance(values, dict) or not values or not values.keys() <= set(_KEYS)
            or any(type(n) is not int or not 0 <= n <= 99999 for n in values.values())):
        raise ValueError("每日上限需为 0～99999 的整数，0 表示不限制")


def _policy(scope):
    scope.check()
    path = scope.folder / "care-policy-CH.json"
    data = _read(path)
    if data is None:
        flags = _flags(_legacy(scope))
        return dict(version=1, owner=scope.folder.name, switches=flags, bondRulesV2=True,
                    lanternRules=lanterns.defaults(), at15Exempt=[],
                    limits=dict.fromkeys(_KEYS, 0), post=post_defaults(flags), grailRules=grail.defaults())
    if (type(data.get("version")) is not int or data["version"] != 1 or data.get("owner") != scope.folder.name
            or set(data["switches"]) != set(_KEYS) or set(data["limits"]) != set(_KEYS)
            or any(type(b) is not bool for b in data["switches"].values())):
        raise ValueError("养成设置与当前账号不匹配")
    _validate_limits(data["limits"])
    data["grailRules"] = grail.validate(data.get("grailRules", grail.defaults()))
    data["lanternRules"] = lanterns.validate(data.get("lanternRules", lanterns.defaults()))
    data["at15Exempt"] = lanterns.positions(data.get("at15Exempt", []))
    post = data.setdefault("post", post_defaults(data["switches"]))
    _validate_post(post)
    if "bondRulesV2" in data and type(data["bondRulesV2"]) is not bool:
        raise ValueError("羁绊规则版本无效")
    if not data.get("bondRulesV2"):
        # 仅迁移尚未标注规则版本的本地设置。保留之后手动选择的暂停策略。
        if post.get("nine") == "pause":
            post["nine"] = "replace"
        if post.get("at15") in ("pause", "suggest"):
            post["at15"] = "allow"
        data["bondRulesV2"] = True
    if (set(post) != set(_ROUTES)
            or any(data["switches"][k] != (post[name] == value)
                   for k, (name, value) in _MAPPING.items())):
        raise ValueError("战后处理与养成开关不一致")
    return data


def grail_rules(scope):
    """Read only the current account's caps, priority and low-star return switch."""
    if scope is None:
        return grail.defaults()
    with _LOCK:
        try:
            return _policy(scope)["grailRules"]
        except _INVALID as exc:
            raise RuntimeError("无法核对当前账号的圣杯及变还设置，已停止养成") from exc


def bond_choices(scope):
    if scope is None:
        return lanterns.defaults(), ()
    try:
        data = _policy(scope)
        return data["lanternRules"], tuple(data["at15Exempt"])
    except _INVALID as exc:
        raise RuntimeError("无法核对梦火名单和 15 绊豁免位置") from exc


def post_rules(scope, flags):
    if scope is None:
        return post_defaults(flags)
    try:
        return _policy(scope)["post"]
    except _INVALID as exc:
        raise RuntimeError("无法核对当前账号的战后处理设置") from exc


def switches(scope=_LEGACY) -> dict[str, bool]:
    """Unbound automation is always disabled. No-argument calls are legacy only."""
    with _LOCK:
        if scope is _LEGACY:
            try:
                return _flags(_read(SETTINGS))
            except _INVALID:
                return _flags({})
        if scope is None:
            return _flags({})
        try:
            return _policy(scope)["switches"]
        except _INVALID as exc:
            raise RuntimeError("当前账号或养成设置发生变化，已停止养成") from exc


def update_settings(changes: dict | None = None, *, app=None, **kw) -> dict[str, bool]:
    """Update only the active account. Existing direct boolean callers still work."""
    if changes is not None and not isinstance(changes, dict):
        raise ValueError("请提供养成开关字典")
    values = {**(changes or {}), **kw}
    limits, post, grail_changes, lantern_changes, exempt = {}, {}, {}, {}, None
    if app is not None:
        if "lanternRules" in values:
            lantern_changes = values.pop("lanternRules")
            if not isinstance(lantern_changes, dict) or not lantern_changes:
                raise ValueError("请提供梦火设置")
        if "at15Exempt" in values:
            exempt = lanterns.positions(values.pop("at15Exempt"))
        if "grailRules" in values:
            grail_changes = values.pop("grailRules")
            if not isinstance(grail_changes, dict) or not grail_changes:
                raise ValueError("请提供养成规则")
        if "limits" in values:
            limits = values.pop("limits")
            _validate_limits(limits)
        if "post" in values:
            post = values.pop("post")
            _validate_post(post)
        expected = values.pop("expectedAccount", _LEGACY)
        revision = values.pop("expectedRevision", _LEGACY)
        if revision is not _LEGACY and (expected is _LEGACY or not isinstance(revision, str)
                                        or len(revision) != 64):
            raise ValueError("请提供账号和养成设置版本")
        if not limits and not values and not post and not grail_changes and not lantern_changes and exempt is None:
            raise ValueError("请提供要更新的养成设置")
    if any(k not in _KEYS or type(v) is not bool for k, v in values.items()):
        raise ValueError("仅支持 lanterns、embers、grails 三个布尔开关")
    if app is None:
        with _LOCK:
            flags = switches()
            if values:
                flags.update(values)
                _save(SETTINGS, flags)
            return flags
    try:
        scope = _scope(app)
        with _exclusive(scope):
            if expected is not _LEGACY and scope.folder.name != expected:
                raise ValueError("账号已切换，请刷新后重试")
            data = _policy(scope)
            previous = _revision(data)
            if revision is not _LEGACY and revision != previous:
                raise PolicyConflict("设置已在其他页面更改，请重置后再编辑。")
            for k, (field, enabled) in _MAPPING.items():
                if field in post:
                    switch = post[field] == enabled
                    if k in values and values[k] != switch:
                        raise ValueError("战后处理与养成开关冲突")
                    values[k] = switch
                elif k in values and data["switches"][k] != values[k]:
                    data["post"][field] = post_defaults(values)[field]
            data["switches"].update(values)
            data["limits"].update(limits)
            data["post"].update(post)
            data["grailRules"] = grail.validate({**data["grailRules"], **grail_changes})
            data["lanternRules"] = lanterns.validate({**data["lanternRules"], **lantern_changes})
            if exempt is not None:
                data["at15Exempt"] = exempt
            if _revision(data) != previous:
                data["changeId"] = uuid.uuid4().hex
            _save(scope.folder / "care-policy-CH.json", data, scope)
            return data["switches"]
    except (TypeError, KeyError, AttributeError) as exc:
        raise ValueError("无法核对当前账号的养成设置") from exc


def report(phase: str, message: str, scope=_LEGACY, *, replacements=(), team=None) -> None:
    """The latest status belongs to the task owner, even after an account switch."""
    if scope is None:
        return
    with _LOCK:
        state = _last if scope is _LEGACY else _scoped.setdefault((scope.folder, scope._stamp), {})
        state.update(phase=phase, message=" ".join(message.split())[:180],
                     at=datetime.now().isoformat(timespec="seconds"))
        if scope is not _LEGACY:
            # Replacement hints belong only to this task's stop. No persistence
            # and no reuse when the account starts or finishes another task.
            slots = [dict(row) for row in replacements] if phase == "stopped" else []
            state.update(replacementSlots=slots, replacementTeam=team if slots else None)


def _ledger(scope):
    path = scope.folder / "care-spend-CH.json"
    data = _read(path)
    if data is None:
        data = dict(version=1, owner=scope.folder.name, days={}, events=[])
    if (type(data.get("version")) is not int or data["version"] != 1 or data.get("owner") != scope.folder.name
            or not isinstance(data["days"], dict) or not isinstance(data["events"], list)):
        raise ValueError("无法核对当前账号的养成消耗记录")
    for day, totals in data["days"].items():
        if (datetime.fromisoformat(day).date().isoformat() != day
                or not isinstance(totals, dict) or set(totals) != set(_KEYS)
                or any(type(n) is not int or n < 0 for n in totals.values())):
            raise ValueError("无法核对养成消耗数量")
    # Events are a rolling window. The totals may be higher, never lower.
    seen, charged = set(), {}
    for row in data["events"]:
        if (not isinstance(row, dict) or row["kind"] not in _KEYS
                or type(row["count"]) is not int or row["count"] < 1
                or (row["kind"] != "embers" and row["count"] != 1)
                or not isinstance(row["at"], str) or not isinstance(row["id"], str)
                or datetime.fromisoformat(row["at"]).isoformat(timespec="seconds") != row["at"]
                or not row["id"] or row["id"] in seen
                or row["state"] not in {"reserved", "submitted", "uncertain"}):
            raise ValueError("养成日志格式有误")
        seen.add(row["id"])
        day, kind = row["at"][:10], row["kind"]
        key = (day, kind)
        charged[key] = charged.get(key, 0) + row["count"]
        if charged[key] > data["days"][day][kind]:
            raise ValueError("养成日志与每日额度不一致")
    return path, data


def check_task(loop, *, final=False):
    """Revalidate the same worker and rotation at care input boundaries."""
    loop.cancel.check()
    scope = getattr(loop, "_care_history", None)
    if scope is None:
        return None  # Unbound callers cannot enable switches.
    try:
        scope.check()
    except _INVALID as exc:
        raise RuntimeError("养成账号或导入记录已变化，请重新核对") from exc
    worker = getattr(getattr(loop, "log", None), "__self__", None)
    rotation = getattr(worker, "_era_rotation", None)
    device = getattr(worker, "device", None)
    if not hasattr(loop, "_care_binding"):
        loop._care_binding = (worker, device, rotation)
    prior, connection, session = loop._care_binding
    if (prior is not worker or connection is not device or session is not rotation
            or (rotation is None and hasattr(loop, "_rotation_verified"))):
        raise RuntimeError("任务、设备或轮换已变化，取消养成")
    if rotation is not None:
        from Campaign.rotation import current
        from witchalice_app.api_error import ApiError
        try:
            if (rotation.stopped or rotation.worker is not worker or current(loop) is not rotation
                    or rotation.app.accounts is not scope.manager or rotation.account != scope.folder.name):
                raise RuntimeError("轮换已停止或账号、设备已变化，取消养成")
            if final:
                rotation.check_files()
            else:
                rotation.guard()
        except (ApiError, *_INVALID) as exc:
            raise RuntimeError("无法确认轮换授权、账号或编队文件，取消养成") from exc
    loop.cancel.check()
    return rotation


def _budget(policy, kind, count, totals):
    limit = policy["limits"][kind]
    if limit and totals[kind]+count > limit:
        raise DailyLimitReached(f"{_LABEL[kind]}今日上限 {limit}，已占用 {totals[kind]}，本次需要 {count}，未提交")


def _allocation(policy, kind, count, totals):
    if not policy["switches"][kind] or kind == "grails" and not policy["switches"]["embers"]:
        raise RuntimeError("当前账号已关闭自动养成")
    if type(count) is not int or count < 1 or (kind != "embers" and count != 1):
        raise ValueError("无法核对消耗数量")
    _budget(policy, kind, count, totals)
    if kind == "grails":
        # Grails are only used to unlock the next EXP enhancement.
        _budget(policy, "embers", 1, totals)


def check_enhancement_budget(scope, kind, count=1):
    """Preflight only. A subsequent atomic reservation is always required."""
    if scope is None:  # An unbound room cannot enable a live switch.
        return
    try:
        with _exclusive(scope):
            policy = _policy(scope)
            _, data = _ledger(scope)
            day = datetime.now().date().isoformat()
            _allocation(policy, kind, count, data["days"].get(day, dict.fromkeys(_KEYS, 0)))
    except _INVALID as exc:
        raise RuntimeError("无法核对今日强化额度，未提交养成") from exc


def check_lantern_budget(scope, count):
    """Read-only preflight before AP recovery or the first of multiple lifts."""
    try:
        with _exclusive(scope):
            policy = _policy(scope)
            if not policy["switches"]["lanterns"]:
                raise RuntimeError("当前账号已关闭自动梦火")
            _, data = _ledger(scope)
            day = datetime.now().date().isoformat()
            _budget(policy, "lanterns", count, data["days"].get(day, dict.fromkeys(_KEYS, 0)))
    except _INVALID as exc:
        raise RuntimeError("无法核对梦火额度，未提交养成") from exc


def _reserve(scope, kind, count):
    with _exclusive(scope):
        policy = _policy(scope)
        path, data = _ledger(scope)
        at = datetime.now().isoformat(timespec="seconds")
        totals = data["days"].setdefault(at[:10], dict.fromkeys(_KEYS, 0))
        _allocation(policy, kind, count, totals)
        totals[kind] += count
        event = dict(id=uuid.uuid4().hex, kind=kind, count=count, at=at, state="reserved")
        data["events"].append(event)
        data["events"] = data["events"][-100:]
        if not (scope.folder / "care-policy-CH.json").exists():
            _save(scope.folder / "care-policy-CH.json", policy, scope)
        _save(path, data, scope)
        return event


def _settle(scope, event, state):
    if state not in {"submitted", "uncertain"} and not (state is None and event["kind"] == "lanterns"):
        raise ValueError("不能撤销已提交或不明的消耗")
    with _exclusive(scope):
        path, data = _ledger(scope)
        for record in data["events"]:
            if record["id"] != event["id"]:
                continue
            if record != event:
                raise ValueError("消耗记录有变化")
            if state is None:  # Native reader positively identified no need to lift.
                totals = data["days"][event["at"][:10]]
                totals[event["kind"]] -= event["count"]
                data["events"].remove(record)
            else:
                record["state"] = state
            _save(path, data, scope)
            return
        raise ValueError("未找到已预留的消耗记录")


class _Charge(dict):
    """Keep the existing outcome mapping and recheck the reservation before input."""

    def __init__(self, scope=None, event=None):
        super().__init__(state="submitted")
        self.scope, self.event = scope, event

    def verify(self):
        if self.scope is None:
            return
        try:
            with _exclusive(self.scope):
                policy = _policy(self.scope)
                _, data = _ledger(self.scope)
                kind, day = self.event["kind"], self.event["at"][:10]
                flags, limit = policy["switches"], policy["limits"][kind]
                if not flags[kind] or (kind == "grails" and not flags["embers"]):
                    raise RuntimeError("养成开关已关闭，未提交")
                if day != datetime.now().date().isoformat():
                    raise RuntimeError("养成确认已跨日，请重新核对每日额度")
                if self.event not in data["events"] or (limit and data["days"][day][kind] > limit):
                    raise RuntimeError("预留记录或每日上限已变化，未提交")
                if kind == "grails":
                    _budget(policy, "embers", 1, data["days"][day])
        except _INVALID as exc:
            raise RuntimeError("无法复核已预留的消耗记录，未提交") from exc


@contextmanager
def spend(scope, kind, count):
    """Reserve before the sole confirmation. Never undo an ambiguous attempt."""
    if scope is None:
        # Only offline replay with injected switches can reach an unbound
        # transaction. Live callers cannot enable an unbound switch.
        yield _Charge()
        return
    try:
        event = _reserve(scope, kind, count)
    except _INVALID as exc:
        raise RuntimeError("无法预留当前账号的每日额度，未提交养成") from exc
    outcome = _Charge(scope, event)
    try:
        yield outcome
    except BaseException:
        try:
            _settle(scope, event, "uncertain")
        except _INVALID:
            pass  # Persistent reservation is already charged. Keep original error.
        raise
    else:
        try:
            _settle(scope, event, outcome["state"])
        except _INVALID as exc:
            raise RuntimeError("本次消耗已预留，无法确认记录，已停止养成") from exc


def status(app=None) -> dict:
    if app is None:
        with _LOCK:
            return {"switches": switches(), **_last}
    empty = dict(switches=_flags({}), limits=dict.fromkeys(_KEYS, 0), post=post_defaults({}),
                 grailRules=grail.defaults(), lanternRules=lanterns.defaults(), at15Exempt=[],
                 spentToday=dict.fromkeys(_KEYS, 0), recentSpend=[],
                 snapshot=snapshot_status(None), careAccount=None, careReady=False, careRevision=None,
                 replacementSlots=[], replacementTeam=None,
                 phase="idle", message="等待当前国服账号", at="")
    try:
        scope = _scope(app)
        with _LOCK:
            settings = _policy(scope)
            _, ledger = _ledger(scope)
            now = datetime.now().date().isoformat()
            recent = [{k: row[k] for k in ("at", "kind", "count", "state")}
                      for row in reversed(ledger["events"][-12:])]
            snapshot = snapshot_status(scope)
            scope.check()
            state = dict(_scoped.get((scope.folder, scope._stamp), _last))
            state["replacementSlots"] = [dict(row) for row in state.get("replacementSlots", ())]
            state.setdefault("replacementTeam", None)
            return dict(**state, switches=settings["switches"], careRevision=_revision(settings),
                        grailRules=settings["grailRules"], lanternRules=settings["lanternRules"],
                        at15Exempt=settings["at15Exempt"],
                        limits=settings["limits"], post=settings["post"], careReady=True, careAccount=scope.folder.name,
                        spentToday=ledger["days"].get(now, dict.fromkeys(_KEYS, 0)),
                        recentSpend=recent, snapshot=snapshot)
    except _INVALID:
        return empty
