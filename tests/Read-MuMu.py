"""One read-only integration test on MuMu 0. No game launch or UI input."""
from pathlib import Path
import json, sys, time, tempfile, logging

root=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(root))
import Start

def verify():
    logging.disable(logging.CRITICAL)
    entry=Start.prepare()
    device='mumu:0'
    sources=[s for s in entry.default_sources(demo=False) if type(s).__name__=='MuMuSource']
    if len(sources)!=1:
        raise RuntimeError('No unique MuMu provider')
    with tempfile.TemporaryDirectory(prefix='Era-readonly-') as tmp:
        p=Path(tmp)
        for name in ('config','teams','runs','captures'):
            (p/name).mkdir()
        app=entry.App(str(p/'config'),sources,captures_dir=str(p/'captures'),teams_dir=str(p/'teams'),
            runs_dir=str(p/'runs'),assets_dir=str(root/'assets'),program_dir=str(root))
        try:
            app.find_devices(connect=False)
            if not app.store.device(device):
                raise RuntimeError('MuMu 0 is not running')
            app.connect(device)
            until=time.monotonic()+18
            while time.monotonic()<until and app.store.device(device).get('status')!='connected':
                time.sleep(.25)
            d=app.store.device(device)
            if d.get('status')!='connected':
                raise RuntimeError('Connection unavailable')
            result=app.device_screen(device,server='CH')
            if not isinstance(result,dict):
                raise RuntimeError('No frame classification')
            screen=result.get('screen')
            print(json.dumps({'device':device,'connected':True,'screen':screen if isinstance(screen,str) else None,
                              'fields':list(result),'actions':0},ensure_ascii=False))
            app.disconnect(device)
        finally:
            app.close()
if __name__=='__main__':verify()
