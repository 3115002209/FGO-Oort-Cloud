"""离线迁移到独立的 Windows 便携版。请先阅读同目录的 Migrate.md。"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes as win
from datetime import datetime, timedelta
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import stat
import sys
import tempfile
from zipfile import ZipFile

# Load only the trusted companion script, never import from the old install.
spec = importlib.util.spec_from_file_location("portable", Path(__file__).with_name("Portable.py"))
portable = importlib.util.module_from_spec(spec)
spec.loader.exec_module(portable)
SERVER = {"CH": "CN", "JP": "JP", "CNTW": "TW"}
KINDS = {"grails", "embers", "lanterns"}
PARSED = re.compile(r"toplogin-([0-9]{8}-[0-9]{6})(?:-([0-9]{1,9}))?\.(parsed\.json|txt)")
MAX_BYTES = 128 * 1024 ** 2
GUI = r"Local\FGO.NewEra.GUI"
LAUNCHERS = {name.casefold() for name in portable.LAUNCHERS}
PROCESS_NAMES = LAUNCHERS | {"python.exe", "pythonw.exe"}


class Rejected(ValueError):
    pass


def require(condition, message="数据不完整或格式有误。请在旧版核对，切勿修改账本绕过检查。"):
    if not condition:
        raise Rejected(message)


def _proc_images():
    """Look up executable locations only. Never read command lines or stop processes."""
    class Entry(ctypes.Structure):
        _fields_ = [("size", win.DWORD), ("usage", win.DWORD), ("pid", win.DWORD),
                    ("heap", ctypes.c_size_t), ("module", win.DWORD), ("threads", win.DWORD),
                    ("parent", win.DWORD), ("priority", win.LONG), ("flags", win.DWORD),
                    ("name", win.WCHAR * 260)]

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateToolhelp32Snapshot.restype = k.OpenProcess.restype = win.HANDLE
    snap = k.CreateToolhelp32Snapshot(2, 0)  # TH32CS_SNAPPROCESS
    require(snap != ctypes.c_void_p(-1).value, "无法核对运行状态。")
    try:
        entry = Entry(ctypes.sizeof(Entry))
        step = k.Process32FirstW
        result = []
        while step(win.HANDLE(snap), ctypes.byref(entry)):
            step = k.Process32NextW
            if entry.name.casefold() not in PROCESS_NAMES or entry.pid == os.getpid():
                continue
            handle = k.OpenProcess(0x1000, False, entry.pid)  # QUERY_LIMITED_INFORMATION
            if not handle and ctypes.get_last_error() == 87:  # already exited
                continue
            require(handle, "无法确认后台 Python 或启动器状态，请退出相关程序后重试。")
            try:
                path = ctypes.create_unicode_buffer(32768)
                size = win.DWORD(len(path))
                require(k.QueryFullProcessImageNameW(win.HANDLE(handle), 0, path, ctypes.byref(size)),
                        "无法确认后台运行路径。")
                result.append(Path(path.value))
            finally:
                k.CloseHandle(win.HANDLE(handle))
        require(ctypes.get_last_error() == 18, "枚举进程失败。")
        return result
    finally:
        k.CloseHandle(win.HANDLE(snap))


def _idle(source):
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenMutexW.restype = win.HANDLE
    handle = k.OpenMutexW(0x100000, False, GUI)
    if handle:
        k.CloseHandle(win.HANDLE(handle))
        raise Rejected("客户端正在运行，请等任务结束并正常退出后再迁移。")
    require(ctypes.get_last_error() == 2, "无法核对客户端运行状态。")
    for path in _proc_images():
        require(path.name.casefold() not in LAUNCHERS and not path.is_relative_to(source),
                "启动器或旧版后台仍在运行，请正常退出后重试。")


def local(path, directory=True):
    """Reject UNC, device, relative, redirected, ADS, 8.3 alias and traversal paths."""
    path = Path(path)
    require(re.fullmatch("[A-Za-z]:", path.drive) and path.is_absolute() and len(path.parts) > 1,
            "请指定本地磁盘上的绝对路径。")
    portable.safe_name("/".join(path.parts[1:]))
    require(ctypes.windll.kernel32.GetDriveTypeW(path.anchor) == 3, "仅支持本地固定磁盘。")
    for part in reversed(path.parents):
        check(part, directory=True)
    check(path, directory=directory)
    require(path.resolve(strict=True) == path, "请使用未重定向的完整路径。")
    return path


def check(path, *, directory=False, optional=False):
    meta = portable.PREP["regular"](path)
    if optional and meta is None:
        return None
    require(meta and (stat.S_ISDIR(meta.st_mode) if directory else
                      stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1),
            "目录或文件缺失，或检测到链接、非普通文件。")
    return meta


def _pair_map(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs), "存在重复 JSON 字段，已拒绝迁移。")
    return obj


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def versioned(data, fmt=None):
    require(type(data.get("version")) is int and data["version"] == 1
            and (not fmt or data.get("format") == "witchalice." + fmt))


def number(value, low=0, high=2**63-1):
    return type(value) is int and low <= value <= high


def plain(value, limit=128):
    require(isinstance(value, str) and 0 < len(value) <= limit and not re.search(
        r"[\x00-\x1f]|(?i:\bsk-[A-Za-z0-9_-]{18,}|bearer\s+|-----BEGIN .*PRIVATE KEY)", value))
    return value


def date(value):
    require(isinstance(value, str) and datetime.fromisoformat(value).isoformat(timespec="seconds") == value)
    return value


def fields(row, keys):
    require(isinstance(row, dict))
    return {key: row[key] for key in keys.split() if key in row}


def policy(data, owner):
    versioned(data)
    flags, limits = data["switches"], data["limits"]
    require(data["owner"] == owner and isinstance(flags, dict) and isinstance(limits, dict)
            and flags.keys() == limits.keys() == KINDS and all(type(v) is bool for v in flags.values())
            and all(number(v, 0, 99999) for v in limits.values()), "养成限额或归属异常。")
    require(type(data.get("bondRulesV2", False)) is bool, "羁绊规则版本异常。")
    post = data.get("post", dict(box="feed" if flags["embers"] else "native",
                                 cap="lantern" if flags["lanterns"] else "pause", nine="replace", at15="allow"))
    require(post["nine"] in ("pause", "suggest", "replace") and post["at15"] in ("allow", "replace", "pause", "suggest")
            and post["box"] in ("feed", "pause", "native") and post["cap"] in ("lantern", "pause", "suggest")
            and (post["box"] == "feed") == flags["embers"] and (post["cap"] == "lantern") == flags["lanterns"])
    clean = fields(post, "nine at15 box cap")
    if clean["cap"] == "lantern":
        clean["cap"] = "pause"
    if clean["box"] == "feed":
        clean["box"] = "pause"
    return dict(version=1, owner=owner, switches=dict.fromkeys(sorted(KINDS), False), limits=limits, post=clean,
                bondRulesV2=data.get("bondRulesV2", False))


def ledger(data, owner):
    versioned(data)
    days, rows = data["days"], data["events"]
    require(data["owner"] == owner and isinstance(days, dict) and isinstance(rows, list),
            "消费账本归属或格式异常。")
    for day, totals in days.items():
        require(datetime.fromisoformat(day).date().isoformat() == day and isinstance(totals, dict)
                and totals.keys() == KINDS and all(number(n) for n in totals.values()))
    charged, seen, events = {}, set(), []
    for row in rows:
        event = fields(row, "id at state kind count")
        identity, kind, amount = event["id"], event["kind"], event["count"]
        key = (date(event["at"])[:10], kind)
        require(re.fullmatch("[a-f0-9]{32}", identity) and identity not in seen
                and kind in KINDS and number(amount, 1) and (kind == "embers" or amount == 1)
                and event["state"] in ("reserved", "submitted", "uncertain"))
        seen.add(identity)
        charged[key] = charged.get(key, 0) + amount
        require(charged[key] <= days[key[0]][kind], "每日已用额度小于消费及预留合计。")
        events.append(event)
    return dict(version=1, owner=owner, days=days, events=events)


def numeric_row(row, keys):
    data = fields(row, keys)
    for key, value in data.items():
        if key in ("skills", "appends"):
            require(isinstance(value, list) and len(value) <= 5
                    and all(x is None or number(x, 0, 10) for x in value))
        else:
            require(value is None or type(value) in (int, bool))
    return data


def roster(data):
    versioned(data, "roster")
    clean = dict(format="witchalice.roster", version=1, servants={}, master={}, meta={})
    for server, cards in data["servants"].items():
        require(server in SERVER)
        dest = clean["servants"][server] = {}
        for name, row in cards.items():
            saved = numeric_row(row, "level skills np appends fou hpFou bondNext bondLevel bondCap bondMax limit")
            if "bondDoubt" in row:
                pair = row["bondDoubt"]
                require(isinstance(pair, list) and len(pair) == 2 and all(number(x, 0, 15) for x in pair))
                saved["bondDoubt"] = pair
            if "bondFrom" in row:
                require(row["bondFrom"] in ("login", "results", "lantern", "sniff", "import"))
                saved["bondFrom"] = row["bondFrom"]
            for key in ("seen", "formSeen", "importedAt", "bondAt"):
                if row.get(key):
                    saved[key] = date(row[key])
            dest[plain(name)] = saved
    for server, row in data.get("master", {}).items():
        require(server in SERVER)
        master = numeric_row(row, "level next gained")
        if row.get("at"):
            master["at"] = date(row["at"])
        clean["master"][server] = master
    return clean


def snapshot(data, server, user):
    summary = data["summary"]
    for part in (data, data["account"], summary):
        for field in ("region", "server"):
            require(part.get(field) in ("", None, server, SERVER[server]), "导入区服与账号不一致。")
    require(user and str(data["account"]["userId"]) == user and str(summary["userId"]) == user
            and summary["salvaged"] is False and data.get("complete", True) is True, "快照不完整或账号不匹配。")
    clean = {"account": {"server": server, "userId": user}, "summary": {"salvaged": False, "userId": user}}
    ids = set()
    for table, count, kind in (("servants", "servants", "servant"), ("craft_essences", "craftEssences", "ce"),
                               ("collection", "collection", None)):
        rows = data[table]
        require(isinstance(rows, list) and number(summary[count]) and len(rows) == summary[count]
                and (kind != "servant" or rows))
        clean["summary"][count] = len(rows)
        output = clean[table] = []
        for row in rows:
            require(number(row["svtId"], 1))
            if kind:
                item = numeric_row(row, "id svtId lv limitCount skills np fou hpFou isLock storage appends status "
                                        "canEnhance canGrail exp friendshipRank friendshipExceedCount bondCap")
                require(row["kind"] == kind and number(item["id"], 1) and item["id"] not in ids
                        and type(item["storage"]) is bool and number(item["lv"], 1, 120)
                        and number(item["limitCount"], 0, 4))
                ids.add(item["id"])
                item["kind"] = kind
            else:
                item = numeric_row(row, "svtId totalGetNum getNum friendship friendshipRank "
                                        "friendshipExceedCount maxLv status")
            output.append(item)
    return clean


def latest(folder):
    if not check(folder, directory=True, optional=True):
        return None
    raw, parsed = None, {}
    for path in folder.iterdir():
        match = PARSED.fullmatch(path.name)
        if not match:
            require(not path.name.lower().endswith((".parsed.json", ".txt")), "导入批次名称异常。")
            continue
        stamp = datetime.strptime(match[1], "%Y%m%d-%H%M%S"), int(match[2] or 0)
        if match[3] == "txt":
            raw = max(raw or stamp, stamp)  # never open native login data
        else:
            require(stamp not in parsed, "导入批次编号冲突。")
            parsed[stamp] = path
    require(not raw or parsed and raw <= max(parsed), "最近一次导入未完成，请先在旧版重新导入。")
    if parsed:
        require(max(parsed)[0] <= datetime.now() + timedelta(minutes=5), "导入时间在未来。")
        return parsed[max(parsed)]


def team(data):
    versioned(data, "team")
    plain(data["name"], 60)
    require(data.get("server", "CH") in SERVER and isinstance(data.get("plan"), dict)
            and isinstance(data["plan"].get("waves"), list))
    clean = fields(data, "format version name server support plan party supportPlace servants art ces master "
                         "quest sim eraReviewRequired")

    def validate(obj, depth=0):
        require(depth <= 24)
        if isinstance(obj, dict):
            for k, v in obj.items():
                key = re.sub(r"[\s._-]", "", plain(k)).casefold()
                require(not re.search(r"token|password|bearer|credential|cookie|authorization|"
                                      r"apikey|secret|^mcp|^agent$|reviv|commandseal|quartz|^proto$|"
                                      r"resurrect|^apples$|^continuebattle$|^battlecontinue$|续关|复活", key))
                if key == "spell":
                    require(v in ("np", "heal"))
                    clean["eraReviewRequired"] = True
                validate(v, depth+1)
        elif isinstance(obj, list):
            for v in obj:
                validate(v, depth+1)
        elif isinstance(obj, str):
            require(len(obj) <= 512 and not re.search(r"\\|^\s*/|\.\.[/\\]|[A-Za-z]:/|://", obj))
            if obj:
                plain(obj, 512)
        elif isinstance(obj, float):
            require(math.isfinite(obj))

    # Avoid mutating the dictionary being visited if a plan includes a spell.
    validate(dict(clean))
    support = clean.get("support") or {}
    names = [support.get("servant"), (clean.get("quest") or {}).get("route")]
    for values in [support.get("ce"), *(support.get("grand") or {}).values()]:
        names.extend(values if isinstance(values, list) else [values])
    for value in names:
        if value:
            require("/" not in plain(value, 60))
            portable.safe_name(value)
    clean["editParty"] = False
    clean["run"] = dict(times=1, apples=[], stop=dict(bondMax=True), lanterns=[0]*6,
                        teapot=False, stormpod=False, swapAuto=False, swapOn=False, leftoverAp=False)
    return clean


def collect(source):
    """Read only the named source files. No profile contents enter a log or plan file."""
    _idle(source)
    launchers = [name for name in portable.LAUNCHERS if check(source / name, optional=True)]
    require(len(launchers) == 1, "请指定包含单个已知启动器的原安装目录。")
    check(source / "Start.py")
    config, teams = source / "config", source / "teams"
    check(config, directory=True)
    check(teams, directory=True)
    check(config / "accounts", directory=True)
    output, hashes, total = {}, {}, 0
    counts = dict(accounts=0, snapshots=0, policies=0, ledgers=0, teams=0)

    def read(path, maximum=2**20):
        nonlocal total
        meta = check(path)
        total += meta.st_size
        require(meta.st_size <= maximum and total <= MAX_BYTES and len(hashes) < 4096, "迁移量超过安全上限。")
        require(path.resolve(strict=True) == path)
        with path.open("rb") as file:
            require(os.path.samestat(meta, os.fstat(file.fileno())), "读取过程中数据发生变化。")
            raw = file.read(maximum+1)
        require(len(raw) == meta.st_size)
        name = path.relative_to(source).as_posix()
        hashes[name] = portable.sha(raw)
        value = json.loads(raw.decode("utf-8-sig"), object_pairs_hook=_pair_map)
        require(isinstance(value, dict))
        return value

    def keep(path, obj):
        name = path.relative_to(source).as_posix()
        portable.safe_name(name)
        require(name not in output and name in hashes)
        output[name] = encode(obj)

    index = config / "accounts.json"
    data = read(index)
    versioned(data, "accounts")
    items = data["accounts"]
    require(isinstance(items, list) and 1 <= len(items) <= 128)
    owners, users, accounts = set(), set(), []
    for item in items:
        key, server = item["id"], item["server"]
        require(re.fullmatch("[a-zA-Z0-9_-]{1,128}", key) and key.lower() not in owners and server in SERVER,
                "账号目录、区服或标识异常。")
        portable.safe_name(key)
        owners.add(key.lower())
        user = str(item["userId"]) if item.get("userId") not in (None, "") else None
        if user:
            require(re.fullmatch("[0-9]{1,30}", user) and (server, user) not in users, "游戏身份重复或格式不正确。")
            users.add((server, user))
        account = dict(id=key, server=server, name=plain(item["name"]), userId=user,
                       userName=plain(item["userName"]) if item.get("userName") else None,
                       createdAt=date(item["createdAt"]), updatedAt=date(item["updatedAt"]), lastImport=None)
        accounts.append(account)
        counts["accounts"] += 1
        base = config / "accounts" / key
        check(base, directory=True)
        require(base.resolve(strict=True) == base)
        path = base / "roster.json"
        if check(path, optional=True):
            keep(path, roster(read(path, 8*2**20)))
        path = latest(base / "sniffs")
        if path:
            parsed = snapshot(read(path, 32*2**20), server, user)
            keep(path, parsed)
            stamp = datetime.strptime(PARSED.fullmatch(path.name)[1], "%Y%m%d-%H%M%S")
            account["lastImport"] = dict(at=stamp.isoformat(), source="import", summary=parsed["summary"], file=None)
            counts["snapshots"] += 1
        policy_path = base / "care-policy-CH.json"
        spend_path = base / "care-spend-CH.json"
        bond_path = base / "care-bond15-CH.json"
        if check(policy_path, optional=True):
            require(server == "CH")
            keep(policy_path, policy(read(policy_path), key))
            counts["policies"] += 1
        if check(spend_path, optional=True):
            require(server == "CH" and policy_path.is_file(), "消费账本缺少对应的养成设置。")
            keep(spend_path, ledger(read(spend_path, 4*2**20), key))
            counts["ledgers"] += 1
        if check(bond_path, optional=True):
            data15 = read(bond_path)
            versioned(data15)
            require(server == data15["server"] == "CH" and isinstance(data15["ids"], list)
                    and all(number(x, 1) for x in data15["ids"]))
            keep(bond_path, fields(data15, "version server ids"))
    require(data["activeId"] in [acc["id"] for acc in accounts], "当前账号不在索引内。")
    keep(index, dict(format="witchalice.accounts", version=1, activeId=data["activeId"], accounts=accounts))
    for path in teams.iterdir():
        if path.name.lower().endswith(".json"):
            require(re.fullmatch(r"[^.].{0,59}\.json", path.name))
            portable.safe_name(path.name)
            keep(path, team(read(path, 4*2**20)))
            counts["teams"] += 1
    require(len({name.casefold() for name in output}) == len(output), "迁移路径冲突。")
    return counts, output, hashes


def package(archive, digest):
    require(portable.HEX.fullmatch(digest), "请提供可信的便携包 SHA-256。")
    with archive.open("rb") as file:
        require(hashlib.file_digest(file, "sha256").hexdigest() == digest, "便携包摘要有误。")
        file.seek(0)
        with ZipFile(file) as z:
            folder, records = portable.checked_files(z)
            manifest = z.read(portable.MANIFEST)
            return folder, records | {portable.MANIFEST: [len(manifest), portable.sha(manifest)]}


def write(stage, output):
    for name, raw in output.items():
        path = stage / name
        for directory in reversed(path.parents):
            if directory.is_relative_to(stage) and directory != stage:
                directory.mkdir(exist_ok=True)
                check(directory, directory=True)
        with path.open("xb") as file:
            file.write(raw)
            file.flush()
            os.fsync(file.fileno())


def verify_stage(stage, records, output):
    """Verify the staged installation against the trusted ZIP, including unexpected files."""
    expected = records | {name: [len(raw), portable.sha(raw)] for name, raw in output.items()}
    require(len(expected) == len(records) + len(output))
    for directory in portable.EMPTY:
        check(stage/directory, directory=True)

    def visit(folder):
        check(folder, directory=True)
        for path in folder.iterdir():
            meta = portable.PREP["regular"](path)
            require(meta)
            if stat.S_ISDIR(meta.st_mode):
                visit(path)
            else:
                name = path.relative_to(stage).as_posix()
                require(meta.st_nlink == 1 and name in expected
                        and [meta.st_size, portable.PREP["digest"](path)] == expected.pop(name),
                        "临时目录出现未知文件或内容变化。")
    visit(stage)
    require(not expected, "临时安装缺少文件。")


def migrate(source, archive, digest, into, apply=None):
    require(sys.platform == "win32" and sys.implementation.name == "cpython" and sys.version_info[:2] == (3, 12)
            and sys.maxsize > 2**32, "需要 Windows 64 位 CPython 3.12。")
    source, archive, into = local(source), local(archive, False), portable.any_local_dir(local(into))
    require(not into.is_relative_to(source) and not archive.is_relative_to(source), "便携包和安装位置须在旧版目录之外。")
    _idle(source)
    folder, records = package(archive, digest)
    target = into / folder
    require(not os.path.lexists(target), "目标已经存在，请保留原目录并另选安装位置。")
    counts, output, hashes = collect(source)
    # Bind the two steps to the exact inputs AND the transformed outputs, paths and package.
    plan = ["era-migration-v1", str(source), str(archive), digest, str(target),
            sorted(hashes.items()), sorted((name, portable.sha(raw)) for name, raw in output.items())]
    code = portable.sha(encode(plan))
    if apply is None:
        return counts, code
    require(code == apply, "预检后数据、路径或迁移规则有变化。请重新预检。")
    with tempfile.TemporaryDirectory(dir=into, prefix=".migrate-") as temp:
        stage = portable.verify(archive, digest, install=Path(temp))
        require(stage == Path(temp)/folder)
        _idle(source)
        write(stage, output)
        verify_stage(stage, records, output)
        require((counts, output, hashes) == collect(source), "安装期间旧版数据有变，请退出旧版后重新预检。")
        require(local(into) == into and not os.path.lexists(target), "目标目录已变化。")
        _idle(source)
        stage.rename(target)  # same-volume Windows rename refuses to replace an existing destination
    return counts, code


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--source", required=True, help="旧版完整目录")
    args.add_argument("--archive", required=True, help="可信的新版 ZIP")
    args.add_argument("--sha256", required=True, help="从可信渠道取得的新版 ZIP 摘要")
    args.add_argument("--into", required=True, help="独立的安装父目录")
    args.add_argument("--apply", help="预检输出的校验码；省略时仅预检")
    options = args.parse_args()
    try:
        counts, code = migrate(options.source, options.archive, options.sha256.lower(), options.into, options.apply)
    except Rejected as exc:
        sys.exit("未迁移。" + str(exc))
    except Exception:
        # Never put raw validation errors, JSON values, source paths or account IDs in CLI output.
        sys.exit("迁移中止。请核对安装目录、权限、剩余磁盘空间、离线包及旧版数据。")
    print("账号 {accounts}，卡片快照 {snapshots}，养成设置 {policies}，消费账本 {ledgers}，队伍 {teams}。".format(**counts))
    if options.apply is None:
        print("仅预检，未安装。确认数量后，用相同参数加 --apply", code)
    else:
        print("新版已独立安装。旧版未修改。请先核对账号、每日额度和队伍，自动消耗已关闭。")


if __name__ == "__main__":
    main()
