"""Expose support fallback through the bundled, authenticated MCP bridge."""
from __future__ import annotations


_APPLES = ("gold", "silver", "blue", "copper")
_SWITCH = ("switch between the listed teams when their support is missing. "
           "This may overwrite their in-game party presets")


def _rotation_status(self, device):
    return self.b.call("era.rotation.status", {"id": device})


def _start_rotation(self, device, teams, times, apples=(), here=False, userAgreed=(), scan="hybrid"):
    from witchalice_app.agent_errors import AgentError

    self._agree("start_rotation", {"switchParty": _SWITCH}, userAgreed)
    if any(a not in _APPLES for a in apples):
        raise AgentError("Only apples are allowed. Never use Saint Quartz.",
                         key="tool.arguments", argument="apples")
    if (len({name.casefold() for name in teams}) != len(teams)
            or any(not name.lower().endswith(".json") or any(c in name for c in "/\\:\0")
                   for name in teams)):
        raise AgentError("Use different local team filenames from list_teams.",
                         key="tool.arguments", argument="teams")

    # Reuse the native device, team and planNotSure checks. The queue helper
    # adds all AP costs and assumes zero runs never eat apples. In rotation
    # the budget is shared and a zero count can still explicitly allow apples.
    checks = [dict(team=name, times=times if i == 0 else 0, apples=[], here=here)
              for i, name in enumerate(teams)]
    state = self.b.state(["accounts", "teams"])
    expected = state["accounts"]["activeId"]
    scope = self.b.call("era.rotation.context", {"id":device, "expectedAccount":expected})["scope"]
    stamps = {row["file"]:row.get("stamp") for row in state["teams"] if row["file"] in teams}
    checked, notes = self._before_start("start_rotation", device, checks, False, userAgreed)
    if [entry["team"] for entry in checked] != teams:
        raise AgentError("Use exact team filenames from list_teams, not display names.",
                         key="tool.arguments", argument="teams")
    entries = [dict(team=name, times=times, apples=list(apples), here=here,
                    teapot=False, stormpod=False, leftoverAp=False) for name in teams]
    if times == 0 and apples:
        notes.append("No run limit. When AP runs out, rotation may use " + ", ".join(apples)
                     + " apples until depleted. Use stop_task to stop.")
    # One task shares a counter. Do not mark it as a sequential queue.
    result = self._start(device, "era.rotation.start",
                         {"id": device, "entries": entries, "shutdown": False, "allowEdit": True,
                          "expectedAccount": expected, "expectedScope":scope,
                          "expectedStamps": stamps, "scan":scan}, [], notes)
    result["next"] = ("Use rotation_status for the current team and shared run count. "
                      "Use stop_task to stop the entire rotation.")
    return result


def install():
    """Extend the shared registry used by both stdio and in-process MCP."""
    from witchalice_app import agent, agent_schema as schema

    status = schema._tool(
        "rotation_status",
        "Read the support fallback rotation on one device without changing its task.",
        schema._args(("device",), device=schema.DEVICE), schema._READS)
    start = schema._tool(
        "start_rotation",
        "Farm one quest with support fallback. If the current team's support is missing, "
        "try the next team's own support. Requires prior user agreement to switch parties. "
        "With times=0 any explicitly listed apples can still be spent until exhausted. "
        "Use rotation_status for progress and stop_task to stop.",
        schema._args(
            ("device", "teams", "times"),
            device=schema.DEVICE,
            teams={"type": "array", "minItems": 2, "maxItems": 20, "uniqueItems": True,
                   "items": {"type": "string"},
                   "description": "Different filenames from list_teams, in priority order. "
                                  "Use the same server and quest, a named support servant "
                                  "in each team and no dynamic substitutes."},
            times=schema._whole("Total runs shared by all teams. 0 means no run limit, "
                                "including when apples are allowed.", 0, 999),
            apples={"type": "array", "uniqueItems": True, "default": [],
                    "items": {"type": "string", "enum": list(_APPLES)},
                    "description": "Only with prior user permission. Tried in order even at "
                                   "times=0. Omit for no refills. Saint Quartz is forbidden. "
                                   "The special Saber Medusa team only supports gold apples."},
            here=schema._flag("Start at the current game location.", default=False),
            scan={"type":"string","enum":["hybrid","page","full"],"default":"hybrid",
                  "description":"hybrid checks visible rows in all teams before trying deeper rows. "
                                "page checks the visible rows of each class without scrolling. "
                                "full scrolls through the list before switching teams."},
            userAgreed=schema._agreed(["switchParty", "planNotSure"],
                                     "switchParty is required on every call to " + _SWITCH
                                     + ". planNotSure also permits an uncertain clear.")),
        schema._RISKY)
    for spec, func in ((status, _rotation_status), (start, _start_rotation)):
        name = spec["name"]
        if name not in agent.TOOL_NAMES:
            setattr(agent.Tools, "t_" + name, func)
            schema.SCHEMAS[name] = spec["inputSchema"]
            agent.TOOLS.append(spec)
            agent.TOOL_NAMES.add(name)
