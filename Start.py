"""FGO: Oort Cloud. Local Windows application entry, engine adapter and self-test."""
from __future__ import annotations
import os, sys, json, ctypes, datetime, threading
from copy import deepcopy
from functools import lru_cache
from pathlib import Path

ROOT=Path(__file__).resolve().parent
sys.path[:0]=[str(ROOT), str(ROOT/'Care')]
from engine import TITLE
VERSION='1.0.0'
ENGINE='0.5.3'
lock=threading.Lock()

def prepare():
    os.chdir(ROOT)
    import engine
    engine.prepare(ROOT)
    from witchalice_app import __main__ as entry, server
    from care.integration import install
    from care.settings import PolicyConflict,status,update_settings
    entry.program_dir=lambda: str(ROOT)
    entry.icon_path=lambda *_:str(ROOT/'Brand'/'new-era.ico')
    install(ROOT)
    from care.profile import install as install_profile
    install_profile(ROOT)
    from Campaign import formation
    formation.install()
    from Campaign.campaign import install as campaign
    campaign(ROOT)
    from Launcher.mcp_integration import install as mcp
    mcp(ROOT)
    from Campaign import rotation
    rotation.install()
    from Launcher.rotation_mcp import install as rotation_mcp
    rotation_mcp()
    from Campaign.safety import install as protect, check_payload
    protect()
    from Campaign import recovery
    recovery.install(ROOT)
    from Campaign import trial
    trial.install()
    from Launcher import privacy
    privacy.install(entry,VERSION)
    base_call=entry.App.call
    def dispatch(self,name,args):
        if name in ('task.start','task.startQueue','era.rotation.start'):
            if not isinstance(args,dict):
                raise server.ApiError(400,'error.api.args')
            check_payload(args)
        if name in ('era.rotation.start','era.rotation.status','era.rotation.context'):
            return rotation.dispatch(self,name,args,bonds=bond15 if name=='era.rotation.start' else None)
        if name in ('era.rotation.presets','era.rotation.save'):
            from Launcher.rotation_presets import dispatch as presets
            return presets(self,name,args)
        if name=='era.raid.closed':
            if args != {}:
                raise server.ApiError(400,'error.api.args')
            from Launcher import raid_window
            return raid_window.consume()
        if name=='era.status':
            return era_status(self)
        if name=='era.history.legacy':
            if args!={'unassigned':True}:
                raise server.ApiError(400,'error.api.args')
            return dict(rows=history(self,legacy=True))
        if name in ('era.sortie.check', 'era.sortie.try'):
            from Campaign.sortie import dispatch as sortie
            return sortie(self,name,args,base_call)
        if name=='era.plan.check':
            if (not isinstance(args,dict) or set(args)-{'data','allowWarnings'}
                    or not isinstance(args.get('data'),dict) or type(args.get('allowWarnings',False)) is not bool):
                raise server.ApiError(400,'error.api.args')
            check_payload(args['data'])
            if args.get('allowWarnings'):
                from Campaign.sortie import plan
                return plan(self,args['data'])
            team=self._asked_team('preview.json',args['data'])
            return dict(valid=True,server=team.server)
        if name=='era.care.roster':
            from care.lanterns import roster
            if not isinstance(args,dict) or set(args)!={'expectedAccount'}:
                raise server.ApiError(400,'error.api.args')
            try:
                return roster(self,args['expectedAccount'],ROOT)
            except (OSError,ValueError,KeyError,TypeError,AttributeError) as exc:
                raise server.ApiError(400,'error.api.args','请核对账号并更新国服从者数据。') from exc
        if name=='era.care.preview':
            from care.settings import dry_run, bond_choices, _scope
            if (not isinstance(args,dict) or set(args)-{'post','event','level','rarity','capped','own',
                                                       'place','servantId','expectedAccount'}
                    or not isinstance(args.get('post'),dict) or args.get('event') not in ('box','bond')):
                raise server.ApiError(400,'error.api.args')
            try:
                if any(k in args for k in ('place','servantId','expectedAccount')):
                    args = dict(args)
                    scope = _scope(self)
                    if args.pop('expectedAccount',None) != scope.folder.name:
                        raise ValueError('账号已变化')
                    args['lantern_rules'], args['exempt'] = bond_choices(scope)
                return dry_run(**args)
            except (OSError,TypeError,KeyError,ValueError,RuntimeError,AttributeError) as exc:
                raise server.ApiError(400,'error.api.args') from exc
        if name in ('era.party.preview','era.party.cancel'):
            return trial.dispatch(self,name,args,ROOT)
        if name=='era.support120':
            from Launcher.support_finder import find120
            return find120(self,args,ROOT)
        if name=='era.support.scan':
            from Launcher.support_finder import scan_page
            return scan_page(self,args,ROOT)
        if name=='era.support.page':
            from Launcher.support_finder import page
            return page(self,args,ROOT)
        if name=='era.raid.map':
            from Launcher.support_finder import raid_map
            return raid_map(self,args,ROOT)
        if name in ('era.shop.scan','era.shop.next','era.shop.select','era.shop.cancel'):
            from Launcher.shop import dispatch as shop
            return shop(self,name,args,ROOT)
        if name=='era.care':
            with lock:
                if any((d.get('task') or {}).get('status') in ('preparing','running','stopping')
                       for d in self.store.snapshot()['devices']):
                    raise server.ApiError(409,'era.busy')
                if (not isinstance(args,dict) or not args
                        or set(args)-{'embers','grails','lanterns','limits','expectedAccount','expectedRevision','post',
                                      'grailRules','lanternRules','at15Exempt'}
                        or any(type(args[k]) is not bool for k in ('embers','grails','lanterns') if k in args)):
                    raise server.ApiError(400,'error.api.args')
                try:
                    update_settings(args,app=self)
                except PolicyConflict as exc:
                    raise server.ApiError(409,'error.api.args',str(exc)) from exc
                except (OSError,ValueError,TypeError) as exc:
                    raise server.ApiError(400,'error.api.args','请核对当前账号、养成规则和额度。') from exc
                return status(self)
        if name in ('update.install','update.download','update.importPath'):
            raise server.ApiError(409,'era.protected')
        return base_call(self,name,args)
    entry.App.call=dispatch
    from Launcher.snapshot_only import install as install_snapshots
    install_snapshots(entry)
    return entry

def era_status(app):
    from care.settings import status
    from Campaign.recovery import summary
    from Launcher.privacy import owner
    # Progress and switches are live. Cache only the expensive file projections.
    token=owner(app)
    result={**status(app), 'version':VERSION, 'engine':ENGINE, 'log':history(app), 'bond15':bond15(app),
            'recovery':summary(app)}
    if token!=owner(app):
        return dict(version=VERSION,engine=ENGINE,careReady=False,careAccount=None,log=[],
                    switches={},bond15=None,recovery=dict(ready=False,records=[]),
                    message='账号资料在读取中变化，请刷新。')
    return result


def _signature(path):
    try:
        stat = path.stat()
    except FileNotFoundError:
        return (path, None)
    return (path, stat.st_mtime_ns, stat.st_size, stat.st_ino)


_bond_lock = threading.Lock()
_bond_cache = (None, ())


def _bond_sources(ledger):
    from care.imports import latest_parsed
    folder = ledger.folder
    latest = latest_parsed(folder)
    return (ledger.server, _signature(ledger.path), _signature(folder / 'roster.json'),
            _signature(latest) if latest else None)


def bond15(app):
    """Read-only. Never use the installed account for an isolated preview."""
    global _bond_cache
    from care.bond15 import History
    from care.integration import _catalog
    try:
        if Path(app.data_dir).resolve(strict=True) != ROOT / 'config':
            return None
        accounts = app.accounts
        active = accounts.active_id
        ledger = History.bind(ROOT, accounts, active, 'CH')
        with _bond_lock:
            # Each path includes the active account. Keep no account objects,
            # full roster, or imported snapshot in the dashboard cache.
            key = _bond_sources(ledger)
            stored, names = _bond_cache
            if key != stored:
                catalog = _catalog(ROOT)
                ids = ledger.known(catalog)
                names = tuple(sorted(name for name, (sid, _) in catalog.items() if int(sid) in ids))
                if key != _bond_sources(ledger):
                    return None
            ledger.check()
            if app.accounts is not accounts or accounts.active_id != active:
                return None
            _bond_cache = key, names
            return {'accountId': active, 'server': ledger.server, 'names': list(names)}
    except Exception:
        # The dashboard is informational. A missing or changing account must
        # not expose another roster or disable the separate task-time guard.
        return None


def _started(row):
    return str(row.get('started') or '')


@lru_cache(maxsize=48)
def _history_rows(signature,token,legacy):
    """Only keep the newest 60 display rows per source, never full raw logs."""
    path = signature[0]
    if signature[1] is None or path.resolve()!=path or path.is_symlink():
        return ()
    from Launcher.privacy import belongs
    data = json.loads(path.read_text(encoding='utf-8-sig'))
    rows = data.get('tasks', []) if isinstance(data, dict) else data
    if not isinstance(rows, list):
        return ()
    fields = ('team','teamName','status','started','finished','device')
    result = []
    for row in sorted((v for v in rows if belongs(v,token,legacy)), key=_started, reverse=True)[:60]:
        values = row.get('bond')
        bond = {name:{k:v.get(k) for k in ('cap','level','max') if type(v.get(k)) in (int,bool)}
                for name,v in (values if isinstance(values,dict) else {}).items()
                if isinstance(v,dict) and type(v.get('level')) is int}
        apples=row.get('apples')
        fruit={k:n for k,n in (apples if isinstance(apples,dict) else {}).items()
               if k in ('gold','silver','copper','blue') and type(n) is int and n>=0}
        text={k:row.get(k) for k in fields if isinstance(row.get(k),str)}
        # Only the fixed policy marker is useful to the history list.
        # Never expose arbitrary terminal messages or native error objects.
        if row.get("ended") in ("box.paused", "box.budget") and row.get("status") == "failed":
            text["ended"] = row["ended"]
        counts={k:row[k] if type(row.get(k)) is int and row[k]>=0 else 0 for k in ('runs','times')}
        result.append(dict(**text,**counts,apples=fruit,bond=bond))
    return tuple(result)


def history(app, *, legacy=False):
    from Launcher.privacy import owner
    token=None if legacy else owner(app)
    if not token and not legacy:
        return []
    base=Path(app.data_dir).absolute()
    if base.name!='config' or base.resolve()!=base:
        return []
    folder=Path(getattr(getattr(app,'runs',None),'folder',base.parent/'runs')).absolute()
    if folder.resolve()!=folder or folder!=base.parent/'runs':
        return []
    sources = [base/'history.json']
    sources.extend(sorted(folder.glob('20??-??-??.json'), reverse=True)[:30])
    rows = []
    for path in sources:
        try:
            rows.extend(_history_rows(_signature(path), token, legacy))
        except (OSError, ValueError):
            continue
    if not legacy and owner(app)!=token:
        return []
    return deepcopy(sorted(rows, key=_started, reverse=True)[:60])


def offline(entry,base=ROOT,*,read_only=True):
    """Open without devices. By default initialization leaves team files untouched.

    This switch covers automatic team maintenance only. A test can still use
    explicit save APIs in its own temporary profile after construction.
    """
    if type(read_only) is not bool:
        raise TypeError('read_only must be a boolean')
    cls=entry.App
    if read_only:
        class InspectionApp(entry.App):
            def _remember_levels(self):
                # A second process can see a freshly settled roster while the
                # first is validating the originally authorized file stamps.
                pass

            def __setattr__(self,name,value):
                if name=='teams' and name not in vars(self):
                    # App.__init__ also renames mismatched files and seeds or
                    # upgrades the example. Suppress these on this instance
                    # only, before the native constructor first loads teams.
                    value.match_names=dict
                    value._write=lambda *args: None
                    if not Path(value.folder).is_dir():
                        value.load=list
                super().__setattr__(name,value)

        cls=InspectionApp
    app=cls(str(base/'config'),(),captures_dir=str(base/'captures'),teams_dir=str(base/'teams'),
            runs_dir=str(base/'runs'),assets_dir=str(ROOT/'assets'),program_dir=str(ROOT))
    if read_only:
        for name in ('match_names','_write','load'):
            vars(app.teams).pop(name,None)
    return app

def check(entry):
    import webview
    from witchalice.screens.classify import Classifier
    from witchalice.vision.readers import Readers
    from witchalice.layout import Layout
    from care.flow import active_snapshot
    from witchalice_app import server
    assert Path(server.UI).resolve()==ROOT/'_internal'/'ui'
    assert all((Path(server.UI)/file).is_file() for file in [
        'pages/era.js','styles/era.css','pages/shop.js','styles/shop.css','pages/smart.js','core/smart/solver.js','core/finder.js',
        'components/recovery.js','core/inventory-report.js','img/oort.png','img/astra.png','styles/oort.css',
        'favicon.png','img/mark.png'])
    assert Layout.load('CH').rect('box.full.close') and Classifier.load('CH').templates and Readers.load('CH').spec['partyCards']
    app=offline(entry)
    try:
        state=app.store.snapshot()
        assert state['resources']['ok'] and callable(webview.create_window)
        assert set(app.call('era.status',{})['switches'])=={'embers','grails','lanterns'}
        try:
            snap=active_snapshot(ROOT)
        except FileNotFoundError:
            if any((ROOT/'config'/'accounts').glob('*/sniffs/*.parsed.json')):
                raise
            snap=None
        print(json.dumps(dict(app=TITLE,version=VERSION,engine=ENGINE,teams=len(state['teams']),invalid=sum(bool(v.get('error')) for v in state['teams']),
             owned=len(snap.servants) if snap else 0,ui=True,deviceConnections=0),ensure_ascii=False))
    finally:app.close()

def main(argv):
    entry=prepare()
    if argv==['--self-test']:
        check(entry)
        return 0
    if '--mcp' in argv:
        return entry.main(argv)
    if argv:
        raise ValueError('Only --self-test and --mcp are supported by the desktop launcher.')
    import webview
    ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID('Local.FGO.NewEra')
    create=webview.create_window
    def window(title,*args,**kwargs):
        if title==TITLE and kwargs.get('js_api') is not None:
            w=ctypes.windll.user32.GetSystemMetrics(0)
            h=ctypes.windll.user32.GetSystemMetrics(1)
            kwargs.update(width=max(927,min(1460,int(w*.90))), height=max(586,min(910,int(h*.88))),
                          background_color='#0B1220' if kwargs.get('background_color')!='#F3F1EC' else '#EFF4FC')
        view=create(title,*args,**kwargs)
        if title==TITLE and isinstance(kwargs.get('js_api'),entry.WindowApi):
            from Launcher import raid_window
            raid_window.bind(kwargs['js_api'],view)
        return view
    webview.create_window=window
    return entry.main([])

if __name__=='__main__':
    try:
        raise SystemExit(main(sys.argv[1:]))
    except Exception as exc:
        from Launcher.privacy import startup_error
        path=ROOT/'config'/'startup-error.log'
        issue='Startup failed ('+startup_error(exc)+')'
        if path.resolve()==path and not path.is_symlink():
            with path.open('a',encoding='utf8') as f:
                print(datetime.datetime.now().isoformat(timespec='seconds'),issue,file=f)
        if sys.stderr:print(issue,file=sys.stderr)
        if len(sys.argv)==1:
            ctypes.windll.user32.MessageBoxW(0,'启动失败。请查看 '+str(path),TITLE,16)
        raise SystemExit(1)
