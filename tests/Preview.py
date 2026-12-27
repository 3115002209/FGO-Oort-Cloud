"""Private test fixture shared by the headless browser and WebView2 tests."""
import json
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start


def _team():
    return {
        "format": "witchalice.team", "version": 1, "name": "演示队伍", "server": "CH",
        "party": 1, "editParty": False, "supportPlace": 2,
        "servants": ["阿尔托莉雅·潘德拉贡", "玛修·基列莱特", "罗宾汉", "美狄亚", "荆轲", "赫拉克勒斯"],
        "support": {"servant": "玛修·基列莱特", "otherwise": "stop"},
        "plan": {"waves": [{"turns": [{"do": [], "chain": [1]}]}]},
        "run": {"times": 1, "apples": [], "stop": {"bondMax": True}},
    }


def _demo_profile():
    """Only static card definitions are read. All ownership and levels are synthetic."""
    from witchalice_app import userdata
    from care.profile import _atlas
    atlas = ROOT / "assets/atlas/userdata"
    servant_defs = _atlas(atlas / "CN", "servants")
    ce_defs = _atlas(atlas / "CN", "ces")
    cards = [{"svtId": sid, "lv": 50, "skills": [1, 2, 3], "np": 1}
             for sid in (100100, 800100, 200300, 500100, 601100, 700100)]
    bonds = [{"svtId": card["svtId"], "friendshipRank": 3, "friendship": 500,
              "friendshipExceedCount": 0} for card in cards]
    ces = [{"svtId": sid, "lv": 10, "limitCount": 4 if n == 0 else 0}
           for n, sid in enumerate(sorted(ce_defs)[:8])]
    servants = userdata._servants({"servants": cards}, {"userSvtCollection": bonds}, servant_defs)
    for card in servants:
        card.update(coins="—", grand=None)
    view = {
        "accountId": "demo", "account": {"name": "演示资料"},
        "dump": {"file": "demo.json", "at": "2025-01-01T00:00:00", "server": "CH", "region": "CN"},
        "parsedOnly": True, "availableViews": ["servants", "ces"], "named": True,
        "servants": servants, "ces": userdata._grouped(ces, "svtId", ce_defs, userdata._ce_extra),
        "totals": {"servants": len(servant_defs), "ces": len(ce_defs), "ccs": None},
        "currency": [], "ccs": [], "boards": [], "summons": None,
        "items": {g: [] for g in ("tickets", "beast", "gems", "pieces", "materials", "special")},
    }
    view = userdata._local_pics(view, atlas)
    for card in view["servants"] + view["ces"]:
        if not (card.get("face") or "").startswith("/udpic/"):
            card["face"] = None
    return view


def _history(app, *, legacy=False):
    return [dict(teamName="未归属旧队" if legacy else "演示队伍", status=status, device="演示设备", runs=n, times=2,
                 started="2025-01-01T10:00:00", finished="2025-01-01T10:03:00",
                 apples={}, bond={}) for status, n in (("done", 2), ("stopped", 1))]


@contextmanager
def preview():
    entry = Start.prepare()
    from care import settings
    with tempfile.TemporaryDirectory(prefix="OortCloud-preview-") as temp:
        base = Path(temp)
        for d in ("config", "teams", "runs", "captures", "Care"):
            (base / d).mkdir()
        team = _team()
        (base / "teams" / (team["name"] + ".json")).write_text(
            json.dumps(team, ensure_ascii=False), encoding="utf-8")
        with (patch.object(settings, "SETTINGS", base / "Care" / "care-settings.json"),
              patch.object(Start, "history", _history),
              patch.object(entry, "program_dir", lambda: str(base))):
            app = entry.App(str(base/"config"), (), captures_dir=str(base/"captures"),
                            teams_dir=str(base/"teams"), runs_dir=str(base/"runs"),
                            assets_dir=str(ROOT/"assets"), program_dir=str(base))
            try:
                profile = _demo_profile()
                app.methods["userdata.get"] = lambda refresh=False: profile
                state = app.store.snapshot()
                if state["devices"] or len(state["teams"]) != 1 or state["teams"][0].get("error"):
                    raise RuntimeError("Invalid isolated preview state")
                yield entry, app, base
            finally:
                app.close()


@contextmanager
def serving():
    with preview() as (entry, app, base):
        server = entry.Server(app, 0)
        server.start()
        try:
            yield entry, server.url, base
        finally:
            server.stop()


if __name__ == "__main__":
    with serving() as (_, url, _base):
        print(url, flush=True)
        for line in sys.stdin:
            if line.strip() != "wait":
                break
