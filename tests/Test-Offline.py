"""Exercise the same app entry points as the client without attaching any device."""
import argparse
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import Start


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--fixtures', type=Path, help='private game frame folder')
    parser.add_argument('--profile', action='store_true', help='read the existing local snapshot and check the dedicated team')
    args = parser.parse_args()
    samples = args.fixtures.resolve() if args.fixtures else None
    entry = Start.prepare()
    from Campaign import campaign as c, test_campaign as replay
    from witchalice_app.api_error import ApiError
    app = Start.offline(entry)
    try:
        assert not app.store.snapshot()['devices']
        assert app.call('era.status', {})['version'] == Start.VERSION
        for method, payload, key in [
            ('task.start', {'apples': ['quartz']}, 'era.quartz'),
            ('task.startQueue', {'entries': [{'data': {'run': {'apples': ['quartz']}}}]}, 'era.quartz'),
            ('update.install', {}, 'era.protected'),
            ('update.download', {}, 'era.protected'),
            ('update.importPath', {}, 'era.protected'),
            ('era.care', {'embers': 1}, 'error.api.args')]:
            try:
                app.call(method, payload)
            except ApiError as exc:
                assert exc.key == key, (method, exc.key)
            else:
                raise AssertionError(method)
        print('OK: version, AP policy, update guards, strict switches')
        team = c._expected()
        with TemporaryDirectory() as folder, patch.object(c, 'BASE', Path(folder)):
            replay.refuse(lambda: c._validate(team))
        print('OK: dedicated team refused without private support template')
        if args.profile:
            profile = app.get_userdata()
            assert profile['servants'] and profile['ces']
            print('OK: local profile, servant and CE groups:', len(profile['servants']), len(profile['ces']))
        if (c.BASE / 'medusa.npz').is_file():
            replay.run(ROOT, samples)
            if samples and args.profile:
                replay.check_desktop(ROOT, app, samples)
        elif samples:
            raise RuntimeError('Private campaign replays need the local support template.')
        else:
            print('SKIP: dedicated team replays require the local support template')
        assert not app.store.snapshot()['devices']
    finally:
        app.close()


if __name__ == '__main__':
    main()
