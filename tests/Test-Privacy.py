"""Local, synthetic diagnostics and account isolation checks. No devices."""
from pathlib import Path
import io
import json
import sys
import tempfile
from types import SimpleNamespace as NS
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT/'tests'))
from Launcher import privacy
import Start
from Preview import preview

SECRET = "PRIVATE-" + "AB" * 17


class Privacy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ctx = preview()
        cls.entry, cls.app, cls.base = cls.ctx.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.ctx.__exit__(None,None,None)

    def test_summary_only_even_when_devices_logs_and_recordings_exist(self):
        root = self.base
        for folder in ('config/logs','config','teams','runs/private'):
            target=root/folder
            target.mkdir(exist_ok=True,parents=True)
            (target/'private.txt').write_text(SECRET)
        task = dict(team=SECRET+".json",device=SECRET,screen='party',started=SECRET,
                    ended='support.none',status='failed',runs=4,times=12,
                    log=[dict(event='support',detail=SECRET),dict(event=SECRET), SECRET],
                    recording='private',error=dict(detail=SECRET),apples={'gold':2,'private':SECRET})
        file=Path(self.app.runs.diagnostics(task))
        self.assertNotIn(SECRET, file.name)
        with ZipFile(file) as data:
            self.assertEqual(data.namelist(),['summary.json'])
            raw = data.read('summary.json')
            self.assertNotIn(SECRET.encode(),raw)
            safe = json.loads(raw)
        self.assertEqual(safe['ended'],'support.none')
        self.assertEqual(safe['runs'],4)
        self.assertEqual(safe['apples']['gold'],2)
        self.assertEqual(safe['events'],['support'])
        self.assertEqual(safe['version'],Start.VERSION)

    def test_untrusted_field_types_and_private_error_content(self):
        data = privacy.diagnostic(dict(ended=[SECRET],status=dict(status=SECRET),screen=SECRET,
                   log=[{'kind':SECRET}, {'event':dict(x=SECRET)}],runs=True,times=10**12,
                   apples=dict(gold=SECRET,silver=-1,blue=True,copper=123456789)),Start.VERSION)
        self.assertNotIn(SECRET,json.dumps(data))
        self.assertEqual((data['runs'],data['times'],sum(data['apples'].values())),(0,0,0))
        self.assertEqual(privacy.startup_error(OSError(SECRET)),'OSError')
        self.assertEqual(privacy.startup_error(type(SECRET,(Exception,),{})()),'unknown')

    def test_fragmented_local_log_disallows_paths_names_and_tokens(self):
        text = io.StringIO()
        stream = privacy.SafeLog(text)
        stamp='2026-01-02 03:04:05,678 '
        for row in ('worker: id: support name='+SECRET+' np=5 level=120',
                    'worker: device: apple apple=gold used=1',
                    'worker: id: rotation.continue button=run.again.yes',
                    'worker: device: screen id=support.list extra='+SECRET,
                    'worker: id: task started: '+SECRET,
                    'task: task failed: bond.care: '+SECRET,
                    'worker: id: battle turn=3 of=123456 device='+SECRET,
                    'worker: id: screen id='+SECRET, 'task: '+SECRET):
            for part in (stamp, 'witchalice.', row[:8], row[8:], '\n'):
                stream.write(part)
        stream.write('Traceback\nFile '+SECRET+'\n')
        stream.flush()
        safe=text.getvalue()
        self.assertNotIn(SECRET,safe)
        self.assertNotIn('123456',safe)
        for s in ('level=120','used=1','button=run.again.yes','id=support.list','bond.care','turn=3'):
            self.assertIn(s,safe)

    def test_real_redirect_only_applies_to_desktop_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            out,err = sys.stdout,sys.stderr
            dest=None
            try:
                self.entry.log_to_file(tmp)
                self.assertIsInstance(sys.stderr,privacy.SafeLog)
                dest=sys.stderr.dest
                print(SECRET)
                print('2026-01-02 03:04:05,678 witchalice.worker: device: run runs=2 of=3')
                sys.stderr.flush()
            finally:
                sys.stdout,sys.stderr=out,err
                if dest: dest.close()
            log=(Path(tmp)/'logs/witchalice.log').read_text(encoding='utf8')
            self.assertIn('run runs=2 of=3',log)
            self.assertNotIn(SECRET,log)

    def test_mcp_read_projection_removes_credentials_from_json_and_text(self):
        from witchalice_app import agent
        mcp = agent.Mcp(agent.Local(self.app))
        settings = {"fixture": {"visible":True, "provider":[
            {"apiKey":SECRET,"api_key":SECRET,"Authorization":SECRET,"modelKey":SECRET},
            {"env":{"OTHER":SECRET},"headers":{"Authorization":SECRET},"password":SECRET},
            {"userId":SECRET,"friendCode":SECRET,"token":SECRET,"privateKey":SECRET},
        ]}}
        with patch.dict(self.app.store.settings, settings):
            reply = mcp.handle(dict(jsonrpc="2.0",id=1,method="tools/call",
                                    params=dict(name="get_state",arguments=dict(keys=["settings"],full=True))))
        self.assertNotIn(SECRET,json.dumps(reply))
        result = reply["result"]
        self.assertFalse(result.get("isError"))
        self.assertTrue(result["structuredContent"]["settings"]["fixture"]["visible"])
        self.assertTrue(result["content"])

    def test_mcp_backend_failure_redacts_tracebacks_and_responses(self):
        from witchalice_app import agent
        mcp = agent.Mcp(agent.Local(self.app))
        with patch.object(self.app,"call",side_effect=OSError(str(self.base/SECRET))), \
                self.assertLogs(agent.log,level="ERROR") as logs:
            reply = mcp.handle(dict(jsonrpc="2.0",id=1,method="tools/call",
                                    params=dict(name="read_team",arguments=dict(file="fixture.json"))))
        self.assertTrue(reply["result"]["isError"])
        text = json.dumps(reply) + "\n".join(logs.output)
        self.assertNotIn(SECRET,text)
        self.assertNotIn(self.base.name,text)
        self.assertNotIn("Traceback",text)
        self.assertTrue(all(r.exc_info is None and not r.args for r in logs.records))

    def test_owner_switch_never_transfers_or_returns_an_unbound_report(self):
        from Campaign.recovery import _scope, _tag
        a=self.app
        scope=_scope(a)
        w=NS(device_id='demo',_task_state={'started':'then'})
        w._era_record=NS(app=a,worker=w,scope=scope,row={'team':_tag(scope,'team','A')})
        row=dict(team='A',device='demo',started='then')
        with patch.dict(a.workers,{'demo':w}):
            self.assertEqual(privacy.bound_record(a,row),scope[1])
            self.assertIsNone(privacy.bound_record(a,dict(row,team='B')))
            self.assertIsNone(privacy.bound_record(a,dict(row,started='later')))
            with patch.object(privacy,'owner',return_value='other'):
                self.assertIsNone(privacy.bound_record(a,row))
        self.assertFalse(privacy.belongs({'eraOwner':None},None,True))
        self.assertFalse(privacy.belongs({'eraOwner':scope[1]},None,True))
        self.assertFalse(privacy.belongs({},scope[1]))

    def test_native_recent_and_rpc_drop_foreign_legacy_and_unconfirmed(self):
        a=self.app
        rows=[dict(eraOwner=privacy.owner(a),runs=5),dict(runs=6),
              dict(eraOwner='foreign',runs=7),dict(eraOwner=None,runs=8)]
        with patch.object(a.runs,'recent',return_value=rows):
            self.assertEqual(a.recent_runs('demo','then'),{'tasks':[{'runs':5}]})
            with patch.object(privacy,'owner',side_effect=['one','two']):
                self.assertEqual(a.recent_runs('demo','then'),{'tasks':[]})
        self.assertFalse(a.store.snapshot()['devices'])

if __name__=='__main__':
    unittest.main(verbosity=2)
