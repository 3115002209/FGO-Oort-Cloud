"""One Oort event window, shared by live settlement and offline replay.

No device, account data, image buffers, persistence or game input. Only bounded
numbers are retained. A missing value is never replaced by a guessed zero.
"""

def _number(value, low, high):
    return value if type(value) is int and low <= value <= high else None


def _columns(values, size):
    return values if isinstance(values, (list, tuple)) and len(values) == size else [None] * size


def _support(event):
    return [_number(event.get("level"), 1, 120), _number(event.get("np"), 1, 5),
            *(_number(x, 0, 10) for x in _columns(event.get("skills"), 3)),
            _number(event.get("refreshes"), 0, 2**31 - 1)]


def _bond(event):
    return [_number(x.get("level"), 0, 15) if isinstance(x, dict) else None
            for x in _columns(event.get("levels"), 5)] + [
            _number(x, 0, 2_000_000) for x in _columns(event.get("next"), 5)]


def _merge_bond(previous, current, *, supplemental):
    # A later, partial bond event can follow the drops screen. It contains
    # empty placeholders for unchanged slots. Never resurrect a conflict.
    if previous is None:
        return current
    result = list(previous)
    for i in range(5):
        a, b = previous[i::5], current[i::5]
        if supplemental and b == [None, None]:
            continue
        if supplemental and a == [None, None] and None not in b:
            result[i::5] = b
        else:
            result[i::5] = [x if x == y else _CONFLICT for x, y in zip(a, b)]
    return result


_CONFLICT = object()


def _agree(previous, current):
    # Never assemble missing fields from different attempts.
    if previous is None:
        return current
    return [a if a == b else None for a, b in zip(previous, current)]


class RunWindow:
    def __init__(self):
        self.support = self.bond = None
        self.reset_turns()

    def reset_turns(self):
        self.cards_turn = 0
        self.results = self.drops = self.unclear = False

    def observe(self, event, fields):
        """Read only selected numeric event fields. Never infer a win from a tap."""
        if event == 'support':
            if self.bond is not None:
                # A second attempt cannot finish an unconfirmed settlement.
                self.support = self.bond = None
                self.reset_turns()
            self.support = _agree(self.support, _support(fields))
        elif event == 'bond':
            self.bond = _merge_bond(self.bond, _bond(fields), supplemental=self.drops)
        elif event == 'screen':
            screen=fields.get('id')
            if screen in ('support.list', 'quest.list'):
                self.support = self.bond = None
            if screen in ('support.list','quest.list','party'):
                self.reset_turns()
            if screen == 'drops':
                self.drops = True
            if screen in ('results','drops'):
                self.results=True
        elif event=='battle':
            turn=fields.get('turn')
            screen=fields.get('screen')
            if screen=='battle.command':
                # A late command screen or a previous wave conflicts with a
                # later OCR reading of "turn 1", even if cards were missed.
                wave=fields.get('wave')
                if (self.cards_turn or type(turn) is int and turn>1
                        or isinstance(wave,(tuple,list)) and tuple(wave)!=(1,1)):
                    self.unclear=True
            if screen=='battle.cards':
                if type(turn) is not int or turn<1:
                    self.unclear=True
                    return
                self.cards_turn=max(self.cards_turn,turn)
                wave=fields.get('wave')
                if not isinstance(wave,(tuple,list)) or len(wave)!=2 or tuple(wave)!=(1,1):
                    self.unclear=True

    def outcome(self):
        # 2 denotes multiple turns. It is not an exact turn count.
        if self.results:
            if self.cards_turn > 1:
                return 2
            if self.cards_turn == 1 and not self.unclear:
                return 1
        return None

    def vector(self, number):
        bond = [None if x is _CONFLICT else x for x in (self.bond or [None] * 10)]
        return (number, self.outcome(), *(self.support or [None] * 6), *bond)
