"""Print one numeric JSON object per completed run in a local Oort recording."""
import argparse
import json
import sys
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from Campaign.run_facts import RunWindow, _number


def facts(recording, *, vector=False):
    if (not isinstance(recording, dict) or recording.get("format") != "witchalice.recording"
            or type(recording.get("version")) is not int or recording["version"] != 1
            or not isinstance(recording.get("timeline"), list)):
        raise ValueError("Unsupported recording")
    window = RunWindow()
    last = 0
    for event in recording["timeline"]:
        if not isinstance(event, dict) or event.get("kind") != "event":
            continue
        name = event.get("event")
        if name != "run":
            window.observe(name, event)
            continue
        n = _number(event.get("runs"), 1, 2**31 - 1)
        settled, window = window, RunWindow()
        if n is None or n <= last:
            continue
        complete = n == last + 1 and settled.results
        last = n
        v = settled.vector(n)
        if vector:
            if complete:
                yield list(v)
        else:
            yield dict(runs=n, level=v[2], np=v[3], skills=list(v[4:7]), refreshes=v[7],
                       bondLevels=list(v[8:13]), bondNext=list(v[13:18]))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recording", type=Path, help="absolute path to recording.json")
    parser.add_argument("--vector", action="store_true",
                        help="Print 18 numeric columns, including a 1T/2+T class")
    args = parser.parse_args(argv)
    path = args.recording
    if not path.is_absolute() or path.name.lower() != "recording.json":
        parser.error("Expected an absolute path to recording.json")
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        for row in facts(data, vector=args.vector):
            print(json.dumps(row, separators=(",", ":")))
    except (OSError, ValueError, RecursionError):
        parser.error("Cannot read a valid version 1 Oort recording")


if __name__ == "__main__":
    main()
