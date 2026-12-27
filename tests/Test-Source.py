"""Test only source archives. No GitHub or personal directories are read."""
from pathlib import Path
from contextlib import redirect_stderr, redirect_stdout
import io
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/"tools"))
import SourceArchive as a


class Source(unittest.TestCase):
    def test_private_entries_and_substitution(self):
        for path in ("_internal/ui/img/support.png","config/settings.json","tests/accounts/account.py",
                     "_internal/ui/config/log.js","teams/a.json","_internal/ui/i18n/private.json",
                     "Campaign/medusa.npz","../bad.js","tools//a.py","tests/token:copy.py"):
            with self.subTest(path=path),self.assertRaises(ValueError):
                a.check_entry(path)
        for path in a.STATIC:
            a.check_content(path,(ROOT/path).read_bytes())
            with self.assertRaises(ValueError):
                a.check_content(path,b"replacement private screenshot")
        with self.assertRaises(ValueError):
            a.check_content("Care/care-settings.example.json",b'{"lanterns":true}')

    def test_secrets_are_blocked_without_printing_the_value(self):
        for field in (b"sk-"+b"a"*32,b"ghp"+b"_"+b"b"*30,b"api_key="+b"'"+b"C"*43+b"'",
                      b"mailbox"+b"@example.com",b"D:"+b"/Users/Private/config"):
            with self.assertRaises(ValueError) as exc:
                a.check_content('tests/test.py',field)
            self.assertNotIn(field.decode(),str(exc.exception))

    def test_embedded_ai_secrets_and_headers_are_rejected(self):
        filler = b"z" * 25
        for prefix in (b'{"aiToken":"', b'{"apiKey": "', b"DEEPSEEK_API_KEY=",
                       b'agent_token = "', b'mcpToken:', b"Bearer ", b'clientSecret: '):
            with self.assertRaises(ValueError) as caught:
                a.check_content("tests/test.py",prefix+filler+b'"')
            self.assertNotIn(filler.decode(), str(caught.exception))
        a.check_content("tests/test.py",b'{"agentApi":false,"apiKey":null,"aiToken":""}')

    def test_publisher_has_no_fixed_account_and_no_binary_upload(self):
        path = 'tools/Publish-Private.ps1'
        script = (ROOT/path).read_bytes()
        a.check_content(path, script)
        self.assertIn(b"$Version = '1.0.0'", script)
        self.assertIn(b'--audit-history', script)
        self.assertIn(b'--no-force', script)
        self.assertIn(b'--no-follow-tags', script)
        self.assertIn(b'$($MainId):refs/heads/main', script)
        self.assertNotIn(b"'release','create'", script)
        self.assertNotIn(b':refs/tags/', script)
        self.assertNotIn(b"'release','upload'", script)
        self.assertNotIn(b'.zip', script)
        for line in (b"$Owner = " + b"'example-user'", b'123456789' + b'/FGO-Oort-Cloud'):
            with self.assertRaises(ValueError):
                a.check_content(path, line)

    def test_case_alias_and_rogue_member(self):
        with tempfile.TemporaryDirectory() as tmp:
            file=Path(tmp)/"test.zip"
            with ZipFile(file,'w') as z:
                for name in ("Start.py","start.py"):
                    z.writestr("demo/"+name,b"print(1)")
            for entries in ({"Start.py"},{"Start.py","start.py"}):
                with self.assertRaises(ValueError):
                    a.verify(file,'demo',entries)

    def test_single_snapshot_outputs_source_and_checksum_without_overwrite(self):
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp)
            def fake_git(*args):
                if args[0]=='show':return "VERSION='1.0.0'"
                if args[0]=='ls-tree':return "100644 blob demo\tStart.py"
                if args[0]=='archive':
                    path=next(x for x in args if x.startswith('--output='))[9:]
                    with ZipFile(path,'w') as z:z.writestr("FGO-Oort-Cloud-1.0.0/Start.py",b"print(1)")
                    return ''
                self.assertEqual(args, ('rev-parse','--verify','--end-of-options','HEAD^{commit}'))
                return 'a' * 40
            with patch.object(a,'git',fake_git),patch.object(sys,'argv',['test','--into',tmp]):
                dest=base/'FGO-Oort-Cloud-1.0.0-source.zip'
                sidecar=dest.with_suffix('.zip.sha256')
                with patch.object(sys,'argv',['test','--check-only','--into',tmp]):
                    a.main()
                self.assertEqual(list(base.iterdir()), [])
                a.main()
                self.assertEqual(sidecar.read_text('ascii'),
                                 f'{a.hashlib.sha256(dest.read_bytes()).hexdigest()}  {dest.name}\n')
                dest.unlink()
                with self.assertRaises(FileExistsError):
                    a.main()
                self.assertFalse(dest.exists())
                sidecar.unlink()
                dest.write_bytes(b"original")
                with self.assertRaises(FileExistsError):
                    a.main()
                self.assertEqual(dest.read_bytes(),b'original')


class History(unittest.TestCase):
    """Synthetic Git plumbing. Nothing is written to the working repository."""
    def setUp(self):
        self.base, self.left, self.side, self.merge, self.tip = [c*40 for c in '12345']
        self.neutral = b'FGO Oort Cloud <developer@localhost> 1700000000 +0000'
        self.secret = b'sk-' + b'z'*32
        self.email = b'synthetic-person' + b'@example.dev'
        self.objects = {}
        self.reads = []
        self.trees = {}
        self.refs = {'base':self.base,'HEAD':self.tip,'target':self.tip}
        self.parents = {self.left:[self.base],self.side:[self.base],
                        self.merge:[self.left,self.side],self.tip:[self.merge]}
        self.clean = [('Start.py',b'print(1)')]
        for oid in self.parents:
            self.snapshot(oid,self.clean)

    def snapshot(self, oid, files, message=b'change', author=None, committer=None):
        rows = []
        for path, raw, *mode in files:
            key = a.hashlib.sha256(raw).hexdigest().encode()
            self.objects[key] = b'blob',raw
            rows.append((mode or [b'100644'])[0]+b' blob '+key+b'\t'+path.encode()+b'\0')
        self.trees[oid] = b''.join(rows)
        parents = b''.join(b'parent '+p.encode()+b'\n' for p in self.parents[oid])
        self.objects[oid.encode()] = (b'commit',b'tree '+b'a'*40+b'\n'+parents+
            b'author '+(author or self.neutral)+b'\ncommitter '+(committer or self.neutral)+b'\n\n'+message)

    def plumbing(self,*args,data=None):
        if args == ('rev-parse','--is-shallow-repository'):
            return b'false'
        if args[:3] == ('rev-parse','--verify','--end-of-options'):
            ref = args[3].removesuffix('^{commit}')
            if ref not in self.refs:
                raise subprocess.CalledProcessError(128,args,stderr=self.secret)
            return self.refs[ref].encode()
        if args == ('merge-base','--is-ancestor',self.base,self.tip):
            return b''
        if args == ('rev-list','--reverse','--topo-order',self.base+'..'+self.tip):
            return '\n'.join(self.parents).encode()
        if args == ('rev-list','--reverse','--topo-order',self.tip):
            self.assertEqual(self.parents,{self.tip:[]})
            return self.tip.encode()
        if args[:3] == ('ls-tree','--full-tree','-rz'):
            return self.trees[args[3]]
        if args == ('cat-file','--batch'):
            result = bytearray()
            for key in data.splitlines():
                self.reads.append(key)
                kind,raw = self.objects[key]
                result += key+b' '+kind+b' '+str(len(raw)).encode()+b'\n'+raw+b'\n'
            return bytes(result)
        self.fail('Unexpected Git command in read-only audit')

    def check(self, *args, success=False):
        text = io.StringIO()
        with (patch.object(a,'git_bytes',self.plumbing),
              patch.object(sys,'argv',['audit','--audit-history',*args]),
              patch.object(a.tempfile,'TemporaryDirectory',side_effect=AssertionError('Unexpected archive')),
              redirect_stdout(text),redirect_stderr(text)):
            if success:
                a.main()
            else:
                with self.assertRaises(SystemExit) as stopped:
                    a.main()
                self.assertTrue(stopped.exception.code)
                if isinstance(stopped.exception.code,str):
                    print(stopped.exception.code)
        report = text.getvalue()
        for private in (self.secret.decode(),self.email.decode(),'synthetic-person','sensitive-filename'):
            self.assertNotIn(private,report)
        return report

    def test_clean_range_reads_each_blob_once_and_never_exports(self):
        text = self.check('base',success=True)
        self.assertIn('4 commits | 1 merges | 1 file versions | 0 findings',text)
        self.assertEqual(len(self.reads),5)
        self.assertNotIn(self.base.encode(),self.reads)

    def test_old_icon_is_only_allowed_in_the_pinned_commit(self):
        path, data = 'Brand/new-era.png', b'old icon'
        with patch.dict(a.RETIRED, {self.left: {path: a.hashlib.sha256(data).hexdigest()}}):
            self.snapshot(self.left, self.clean + [(path, data)])
            self.check('base', success=True)
            self.snapshot(self.tip, self.clean + [(path, data)])
            self.assertIn(self.tip[:12]+' entry-2 asset-digest', self.check('base'))
            self.snapshot(self.left, self.clean + [(path, b'changed')])
            self.assertIn(self.left[:12]+' entry-2 asset-digest', self.check('base'))
            with self.assertRaises(ValueError):
                a.check_content(path, data)

    def test_root_commit_and_its_private_data_are_included_without_a_base(self):
        self.parents = {self.tip:[]}
        self.snapshot(self.tip,self.clean)
        self.assertIn('1 commits | 0 merges | 1 file versions | 0 findings', self.check(success=True))
        self.assertEqual(self.reads[0],self.tip.encode())
        self.snapshot(self.tip,self.clean+[('tests/sensitive-filename.py',self.secret)],message=self.email)
        text = self.check()
        self.assertIn(self.tip[:12]+' entry-2 content',text)
        self.assertIn(self.tip[:12]+' commit-message',text)

    def test_transient_secrets_merged_branch_and_merge_only_changes(self):
        self.snapshot(self.left,self.clean+[('tests/sensitive-filename.py',self.secret)])
        self.snapshot(self.side,self.clean+[('config/sensitive-filename.json',b'{}'),
                                             ('tests/'+self.email.decode()+'.py',b'print(1)')])
        self.snapshot(self.merge,self.clean+[('Brand/new-era.png',b'substituted private asset'),
            ('tools/temporary.py',b'symlink',b'120000'),('tests/a.py',b'1'),('tests/A.py',b'2')])
        text = self.check('base','target','--check-only')
        self.assertIn(self.left[:12]+' entry-2 content',text)
        self.assertIn(self.side[:12]+' entry-2 path',text)
        self.assertIn(self.side[:12]+' entry-3 path',text)
        self.assertIn(self.merge[:12]+' entry-2 asset-digest',text)
        self.assertIn(self.merge[:12]+' entry-3 file-mode',text)
        self.assertIn(self.merge[:12]+' entry-5 path-alias',text)
        self.assertNotIn(self.tip[:12],text)

    def test_raw_author_committer_and_message_are_redacted(self):
        self.snapshot(self.left,self.clean,message=b'feature\n\n'+self.secret)
        self.snapshot(self.side,self.clean,author=self.neutral.replace(b'FGO Oort Cloud',b'synthetic-person'))
        self.snapshot(self.merge,self.clean,committer=self.neutral.replace(b'developer@localhost',
            b'123+synthetic-person'+b'@users.noreply.github.com'),message=self.email)
        text = self.check('base')
        self.assertIn(self.left[:12]+' commit-message',text)
        self.assertIn(self.side[:12]+' author-identity',text)
        self.assertIn(self.merge[:12]+' committer-identity',text)
        self.assertIn(self.merge[:12]+' commit-message',text)

    def test_bad_ref_does_not_echo_git_diagnostics(self):
        self.assertIn('audit incomplete',self.check('base',self.secret.decode()))


if __name__=='__main__':
    unittest.main()
