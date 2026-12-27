"""Additional read-only probes, confined to a single traversal of one tab."""
from .support_proof import requirements


class Alternatives:
    def __init__(self, rotation):
        self.options = {}
        self.hint = None
        self.complete = True
        self.calls = 0
        self.pages = 0
        self.scanned = ()
        base = rotation.candidate
        if rotation.independent or not base.one_turn:
            return
        from .loan_group import compatible
        items = rotation.candidates
        current = rotation.reserve_data.get(base.file, base.data)
        for step in range(1, len(items)):
            index = (rotation.index + step) % len(items)
            other = items[index]
            if index in rotation.swept or not other.one_turn:
                continue
            if compatible(base, other, current, rotation.reserve_data.get(other.file, other.data)):
                alt, main = requirements(other.team), requirements(base.team)
                if (alt.grand_mlb, alt.grand_normal, alt.skills) == (main.grand_mlb, main.grand_normal, main.skills):
                    self.options[index] = alt

    def probe(self, finder):
        # The selector never hands us a point or a frame. A hit is only a
        # suggestion about which approved task to start at the present row.
        self.calls += 1
        for index, needed in self.options.items():
            if finder(needed):
                self.hint = index
                return

    def missed_page(self, counts):
        self.pages += 1
        valid = (self.calls == 1 and counts.get('matched') is False
                 and not counts.get('unstable') and not counts.get('rejected'))
        self.calls = 0
        if not valid:
            self.complete = False
            self.hint = None
        return self.hint is not None

    def finish(self, coverage, visits):
        if (coverage == 'continuous' and self.complete and self.pages == visits
                and visits > 0 and not self.calls and self.hint is None):
            self.scanned = tuple(self.options)
