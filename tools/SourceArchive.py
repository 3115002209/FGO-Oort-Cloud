"""Check a committed source snapshot or audit a local range of commits without exporting."""
from pathlib import Path, PurePosixPath
import argparse
import os
import re
import subprocess
import tempfile
import zipfile
import hashlib
import io
import json

ROOT = Path(__file__).resolve().parents[1]
# Approved artwork and generic recognition templates. Keep device screenshots
# and account-specific templates out even when a destination name is reused.
STATIC = {
    '_internal/ui/img/astra.png':'c33ced75c0bcea6e342caa726aee2da927ee447fbfb40a389b771bd815221fd6',
    'Brand/new-era.ico':'2537024191881e1f27f77a7586004a755e60543204f0600fdd61be2791dbb020',
    'Brand/new-era.png':'c33ced75c0bcea6e342caa726aee2da927ee447fbfb40a389b771bd815221fd6',
    'Care/care/materials.npz':'8e5cadba687915845a5355a63d21626b53cda31003c65e21f507b62d6944e28c',
    'Care/care/numbers.npz':'7a531c1ebb1fdf2fb2b9081741febd087ec9ce4e485e226d5dc2b6cae57b9525',
    'Care/care/refs.npz':'fe232289463c8fced9150c6cb0eca428009da6c8a4162afbf4ba8afa6baae026',
    '_internal/ui/favicon.png':'612df191adea84b0547eeb07c7b6c46acb4f1ab3251c561fcc10a0a39a7e9e2d',
    '_internal/ui/img/oort.png':'84df93304947b54ed5dd15223a3fe077489309d4c4ab254e0f3a66741c3eef09',
    '_internal/ui/img/mark.png':'612df191adea84b0547eeb07c7b6c46acb4f1ab3251c561fcc10a0a39a7e9e2d',
    '_internal/ui/img/quartz.png':'3168401f4121aecf95406627b2e4e63317d6bc0c909d167dd16846480e203a14',
}
# Retired artwork is pinned to exact historical commits. Only STATIC is
# accepted for new ZIPs, even if a path was reused across releases.
RETIRED = {}
# Match explicit credential values in code, JSON, HTTP headers and dotenv.
# Return only the file name on failure. Do not echo the match into build logs.
AUTH = (
    rb"\b(?:sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{16,}|github_pat_\w{20,}|AIza[\w-]{30,})"
    rb"|-----BEGIN (?:ENCRYPTED |[A-Z0-9]+ )?PRIVATE KEY-----"
    rb"|\b(?:bearer|basic)[ \t]+[a-z0-9._+/~=-]{16,}"
    rb"|\beyJ[a-z0-9_-]{12,}\.[a-z0-9_-]{12,}\.[a-z0-9_-]{8,}"
    rb"|\b(?:(?:[a-z0-9]+[_-])*(?:api[_-]?key|(?:ai|mcp|agent|access|refresh|auth|bearer)?[_-]?token|"
    rb"client[_-]?secret|authorization|password|private[_-]?key|model[_-]?key|deepseek[_-]?key))"
    rb"['\"]?\s*[:=]\s*(?:['\"](?:bearer\s+)?[a-z0-9._+/~=-]{16,}['\"]"
    rb"|[a-z0-9._+/~=-]{16,}(?=[\s,;}\]#'\"]|$))"
)
PRIVATE = re.compile(
    rb"(?i)" + AUTH +
    rb"|[a-z]:[\\/]+(?:users|data|tools|fgo-new-era|fgo-oort-cloud|witchgo)[\\/]"
    rb"|[a-z0-9._%+-]{2,}@[a-z0-9.-]+\.(?:com|cn|net|org)\b"
    rb"|(?:\$owner\s*=\s*['\"][\w-]+['\"]|(?<![\w-])\d{6,}/fgo-(?:new-era|oort-cloud)\b)"
)


def git_bytes(*args, data=None):
    env = {k:v for k,v in os.environ.items() if not k.startswith('GIT_')}
    env.update(GIT_NO_REPLACE_OBJECTS='1',GIT_NO_LAZY_FETCH='1',GIT_TERMINAL_PROMPT='0',
               GIT_ALLOW_PROTOCOL='',GIT_OPTIONAL_LOCKS='0')
    return subprocess.check_output(['git', *args], cwd=ROOT,env=env,input=data,stderr=subprocess.DEVNULL)


def git(*args):
    return git_bytes(*args).decode('utf-8').strip()


def check_entry(path):
    parts = PurePosixPath(path).parts
    if (not parts or '..' in parts or '\\' in path or ':' in path or path.startswith('/')
            or '/'.join(parts)!=path or re.search(r'[\x00-\x1f]',path)
            or any(p.casefold() in {'sniffs','config','captures','logs','accounts','runs','secrets','.env'}
                   for p in parts)):
        raise ValueError(path)
    if path in {'.gitignore', '.gitattributes', 'README.md', 'CHANGELOG.md', 'Start.py', 'engine.py',
                'Brand/new-era.png', 'Brand/new-era.ico', 'Care/care-settings.example.json',
                'Campaign/枪柱α-剑美杜莎-双斯卡蒂.json', 'Care/care/materials.npz',
                'Care/care/refs.npz', 'Care/care/numbers.npz'}:
        return
    if re.fullmatch(r'_internal/ui/(?:[\w./-]+\.(?:js|css|html)|core/constants\.json|'
                    r'i18n/(?:zh-Hans|zh-Hant|en)\.json|img/(?:oort|astra|mark|quartz)\.png|'
                    r'favicon\.png|vendor/(?:VERSIONS|licenses/[\w-]+)\.txt)',path):
        return
    if parts[0] in {'Launcher','Care','Campaign','tools','tests','guide'} and path.endswith(
            ('.py', '.cs', '.ps1', '.md', '.cjs')):
        return
    raise ValueError(f'Unexpected archive entry: {path}')


def check_content(path, raw):
    check_entry(path)
    if path.endswith(('.ico','.png','.npz')):
        if hashlib.sha256(raw).hexdigest()!=STATIC.get(path):
            raise ValueError(f'Unreviewed binary asset: {path}')
        return
    raw.decode('utf-8-sig')
    if PRIVATE.search(raw):
        raise ValueError(f'Potential sensitive data in {path}')
    if path=='Care/care-settings.example.json':
        values=json.loads(raw.decode('utf-8-sig'))
        if (not isinstance(values, dict) or set(values)!={'lanterns','embers','grails'}
                or any(flag is not False for flag in values.values())):
            raise ValueError('Example spending must be off')


def verify(snapshot,base,paths):
    with zipfile.ZipFile(snapshot) as z:
        entries=[i for i in z.infolist() if not i.is_dir()]
        if (len({p.casefold() for p in paths})!=len(paths) or len(entries)!=len(paths)
                or {i.filename for i in entries}!={base+'/'+n for n in paths} or z.testzip() is not None):
            raise ValueError('File set or ZIP integrity check failed')
        for i in entries:
            check_content(i.filename[len(base)+1:],z.read(i))


# Read the original object headers. Pretty log formats and .mailmap can hide
# the identity actually going into a push. GitHub noreply IDs can link a user
# to a repository, so accept only this project's neutral local identity.
PROJECT_ID = re.compile(rb'FGO(?::)? Oort Cloud <developer@localhost> -?\d+ [+-]\d{4}')
MESSAGE_PRIVATE = re.compile(
    rb'(?im)[\w.+%-]+@[\w.-]+\.[a-z]{2,}\b|(?:^|\s)@[\w-]{2,}\b'
    rb'|(?:^|\s)/(?:users|home)/[^/\s]+/|https?://[^/\s]+@'
    rb'|(?:^|\s)(?:\+?86[ -]?)?1[3-9]\d{9}\b'
    rb'|^(?:co-authored|signed-off|reviewed|reported|tested|acked)-by:'
)


def metadata_issues(raw):
    headers, separator, message = raw.partition(b'\n\n')
    if not separator:
        raise ValueError('Invalid commit object')
    lines = headers.split(b'\n')
    for role in (b'author', b'committer'):
        identities = [line[len(role)+1:] for line in lines if line.startswith(role+b' ')]
        if len(identities) != 1 or not PROJECT_ID.fullmatch(identities[0]):
            yield role.decode('ascii') + '-identity'
    # Also flag unreviewed headers such as signatures and embedded merge tags.
    if any(not line.startswith((b'tree ',b'parent ',b'author ',b'committer ')) and
           line.lower() != b'encoding utf-8' for line in lines):
        yield 'extra-commit-metadata'
    try:
        message.decode('utf-8')
    except UnicodeError:
        yield 'commit-message-encoding'
    if PRIVATE.search(message) or MESSAGE_PRIVATE.search(message) or b'\0' in message:
        yield 'commit-message'


def tree_objects(commit, seen, issues):
    # Each tree includes the exact merge result, including manual conflict
    # edits. A renamed asset must be checked again under its new path.
    folded = set()
    retired = RETIRED.get(commit, {})
    rows = git_bytes('ls-tree','--full-tree','-rz',commit).rstrip(b'\0')
    for index, row in enumerate(rows.split(b'\0') if rows else (), 1):
        header, name = row.split(b'\t',1)
        mode, kind, oid = header.split()
        location = f'{commit[:12]} entry-{index}'
        if kind != b'blob' or mode not in (b'100644',b'100755'):
            issues.append(location+' file-mode')
            continue
        try:
            path = name.decode('utf-8')
            if path not in retired:
                check_entry(path)
            if PRIVATE.search(name) or MESSAGE_PRIVATE.search(name):
                raise ValueError('Sensitive path')
        except ValueError:
            issues.append(location+' path')
            continue
        if path.casefold() in folded:
            issues.append(location+' path-alias')
        folded.add(path.casefold())
        key = (path, oid, retired.get(path))
        if key not in seen:
            seen.add(key)
            yield oid,path,location


def audit_history(base_ref, target_ref):
    """Audit all reachable commits, optionally excluding a previously checked base."""
    if git('rev-parse','--is-shallow-repository') != 'false':
        raise ValueError('Incomplete history')
    target = git('rev-parse','--verify','--end-of-options',target_ref+'^{commit}')
    span = target
    if base_ref:
        base = git('rev-parse','--verify','--end-of-options',base_ref+'^{commit}')
        git('merge-base','--is-ancestor',base,target)
        span = base+'..'+target
    commits = git('rev-list','--reverse','--topo-order',span).splitlines()
    if not base_ref and not commits:
        raise ValueError('Missing root commit')
    seen, issues, merges = set(), [], 0
    for commit in commits:
        objects = [(commit.encode('ascii'),None,commit[:12]), *tree_objects(commit,seen,issues)]
        # Batch only new (path, blob) pairs. Read raw object bytes, never
        # checkout filters, archive substitutions, external diffs or hooks.
        batch = io.BytesIO(git_bytes('cat-file','--batch',data=b''.join(oid+b'\n' for oid,_,_ in objects)))
        for oid,path,location in objects:
            actual, kind, size = batch.readline().split()
            if actual != oid or kind != (b'commit' if path is None else b'blob') or not size.isdigit():
                raise ValueError('Unexpected Git object')
            raw = batch.read(int(size))
            if len(raw) != int(size) or batch.read(1) != b'\n':
                raise ValueError('Incomplete Git object')
            if path is None:
                merges += raw.partition(b'\n\n')[0].count(b'\nparent ') > 1
                issues.extend(location+' '+issue for issue in metadata_issues(raw))
            elif path in RETIRED.get(commit, {}):
                if hashlib.sha256(raw).hexdigest() != RETIRED[commit][path]:
                    issues.append(location+' asset-digest')
            else:
                try:
                    check_content(path, raw)
                except ValueError:
                    issues.append(location+(' asset-digest' if path in STATIC else ' content'))
        if batch.read(1):
            raise ValueError('Unexpected Git data')
    print(f'{len(commits)} commits | {merges} merges | {len(seen)} file versions | {len(issues)} findings')
    for issue in issues:
        print(issue)
    return not issues


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ref', nargs='?', default='HEAD', help='committed tag, branch or SHA')
    parser.add_argument('--into',type=Path,default=ROOT,help='existing local output directory')
    parser.add_argument('--check-only',action='store_true')
    parser.add_argument('--audit-history', nargs='?', const='', metavar='BASE',
                        help='audit all reachable history, or BASE..ref, without creating a ZIP')
    args = parser.parse_args()
    if args.audit_history is not None:
        try:
            clean = audit_history(args.audit_history,args.ref)
        except (OSError, subprocess.SubprocessError, ValueError, OverflowError, RecursionError):
            # Git diagnostics and exception details may contain a private ref,
            # filename, identity or repository path.
            raise SystemExit('History audit incomplete. Check local refs, ancestry and Git objects.') from None
        if not clean:
            raise SystemExit(1)
        return
    commit = git('rev-parse', '--verify', '--end-of-options', args.ref+'^{commit}')
    version = re.search(r"""^VERSION\s*=\s*['"]([\d.]+)['"]""", git('show', commit+':Start.py'), re.M)
    if not version or not re.fullmatch(r'[1-9][0-9]*(?:\.(?:0|[1-9][0-9]*)){2}',version[1]):
        raise ValueError('Invalid product version')
    base = 'FGO-Oort-Cloud-' + version[1]
    paths = set()
    for row in git('ls-tree', '-rz', commit).rstrip('\0').split('\0'):
        attrs, name = row.split('\t', 1)
        if attrs.split()[0] not in {'100644','100755'}:
            raise ValueError(f'Invalid file mode: {name}')
        check_entry(name)
        paths.add(name)
    destination=args.into.absolute()
    if not destination.is_dir() or destination.resolve()!=destination:
        raise ValueError('Invalid output directory')
    output = destination / (base+'-source.zip')
    sidecar = output.with_suffix('.zip.sha256')
    if not args.check_only and (os.path.lexists(output) or os.path.lexists(sidecar)):
        raise FileExistsError('Source archive or checksum already exists')
    with tempfile.TemporaryDirectory(dir=destination) as tmp:
        snapshot = Path(tmp) / 'snapshot.zip'
        git('archive', '--format=zip', '--prefix='+base+'/', '--output='+str(snapshot), commit)
        verify(snapshot,base,paths)
        digest=hashlib.sha256(snapshot.read_bytes()).hexdigest()
        if not args.check_only:
            # No overwrite, including a raced destination or a dangling link.
            checksum = Path(tmp) / 'checksum'
            checksum.write_text(f'{digest}  {output.name}\n', encoding='ascii', newline='\n')
            os.link(snapshot,output)
            os.link(checksum,sidecar)
    print(f'{output.name} | {commit[:12]} | {len(paths)} files verified | {digest}')


if __name__ == '__main__':
    main()
