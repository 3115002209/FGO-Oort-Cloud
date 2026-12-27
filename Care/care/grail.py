"""Shared limits and ranking for the offline plan and the live CH list."""
from __future__ import annotations

LEVELS = tuple(range(90, 120, 2))
ORDER = ("np", "level", "bond")


def defaults():
    return dict(np5Cap=120, otherCap=100, priority=list(ORDER), returnLowStars=False)


def validate(rules):
    if not isinstance(rules, dict) or rules.keys() != defaults().keys():
        raise ValueError("养成规则缺失或有未知选项")
    top, other = rules["np5Cap"], rules["otherCap"]
    if (type(top) is not int or top not in range(90, 121, 2)
            or type(other) is not int or other not in range(90, 101, 2) or other > top):
        raise ValueError("圣杯上限须为 90～120 的偶数，未满五宝不得高于 100 级或五宝上限")
    order = rules["priority"]
    if (not isinstance(order, list) or len(order) != len(ORDER)
            or any(order.count(key) != 1 for key in ORDER)):
        raise ValueError("圣杯优先级必须各含一次宝具、等级和羁绊")
    if type(rules["returnLowStars"]) is not bool:
        raise ValueError("低星变还开关须为布尔值")
    return {**rules, "priority": list(order)}


def effective(rules=None):
    if rules is None:
        return defaults()
    if not isinstance(rules, dict):
        raise ValueError("请提供养成规则")
    return validate({**defaults(), **rules})


def ceiling(rules, np):
    if type(np) is not int or np not in range(1, 6):
        raise ValueError("无法核对宝具等级")
    return rules["np5Cap"] if np == 5 else rules["otherCap"]


def sort_key(rules, np, level, bond, sid):
    scores = dict(np=np or 0, level=level, bond=bond if type(bond) is int else -1)
    return tuple(-scores[key] for key in rules["priority"]) + (sid,)
