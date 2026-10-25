#!/usr/bin/env python3
"""Read-only public package scanner, Python 3.9 standard library.

Filesystem and real ASAR member names/content are scanned, including safely closed links
and unpacked members. Incomplete coverage always blocks. ASAR parsing is validated by
fixtures generated with the project's original @electron/asar, not a private writer.
No archive code is executed. Findings contain relative paths/rules/hashes, never matched text.
An exact harmless allow needs content SHA and readable SHA-bound T6 review evidence;
Private keys, tokens, secret files, home paths, unapproved history, authorization,
local RECORD paths and private huizuo URLs cannot be waived.
The root must be the Resources directory. The physical original legacy catalogue below
is mandatory with its exact SHA; absence, aliases or altered bytes block every release scan.
"""
import argparse, fnmatch, hashlib, io, json, os, re, stat, struct, sys

HOME = re.compile(rb'/Users/(?!runner/|Shared/|runneradmin/)[A-Za-z0-9._-]+/')
PKEY = re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----')
TOKEN = re.compile(rb'(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9]{32,}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,}|AKIA[0-9A-Z]{16}|xox[bp]-[0-9A-Za-z-]{20,})')
PRIVATE_URL = re.compile(rb'github\.com[/:]andychenfromchina/huizuo(?:[/.#?\s"\'<>()]|$)', re.I)
SECRET_NAMES = ['*.p12', '*.pfx', '*.pem', '*.key', '.env', '.env.*', 'id_rsa*', 'id_ed25519*', '*.mobileprovision', '*.keychain', '*.keychain-db']
DEFAULT_PRIVATE = ['authorization*.json', '*RECEIPT*', '*LEDGER*', 'STATUS.md', '*.secrets*', 'EXPECTED-DESCRIPTOR.json', 'INTAKE.json']
DEFAULT_MARKERS = ['github.com/Andychenfromchina/huizuo/', 'Documents/Chats/outputs', 'COORD-NEXT-IMPROVEMENTS']
MAX_SCAN = 256 * 1024 * 1024
HASH = re.compile(r'^[a-f0-9]{64}$')
NONWAIVABLE = {'PRIVATE_HISTORY', 'PRIVATE_AUTHORIZATION', 'PRIVATE_HUIZUO_URL', 'PRIVATE_RECORD_HOME',
               'PRIVATE_KEY', 'TOKEN_LIKE', 'SECRET_FILE', 'HOME_PATH'}
LEGACY_SHA = 'c963f30e10e7eb1729c87f8ead5f60a18eb6d09fbac456711d59568450503d3c'
LEGACY_MEMBER = 'assets/builtin/history/' + LEGACY_SHA + '.json'
REQUIRED_HISTORY = 'baishang-entry/app/input/packages/dsh-character-settings/' + LEGACY_MEMBER
PLACEHOLDER = re.compile(r'\b(todo|tbd|fixme|placeholder|lorem|reason here|some reason)\b', re.I)

def digest(body):
    return hashlib.sha256(body).hexdigest()

def strict_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON key')
        result[key] = value
    return result

def path_parts(name, root=False):
    if root and name == '':
        return []
    if not isinstance(name, str) or '\\' in name or ':' in name or '\0' in name or any(p in ('', '.', '..') for p in name.split('/')):
        raise ValueError('invalid member path')
    return name.split('/')

class Scanner:
    def __init__(self, args):
        self.a = args
        self.root = os.path.realpath(args.root)
        self.findings, self.not_scanned, self.accepted, self.seen_findings = [], [], [], set()
        self.coverage = dict(files=0, directories=0, filesystemLinks=0, asarArchives=0, asarHeaders=0, asarMembers=0, asarUnpacked=0, asarLinks=0)
        self.allow = []
        if args.allow:
            try:
                with open(args.allow, encoding='utf-8') as f:
                    rows = json.load(f, object_pairs_hook=strict_object)
                if not isinstance(rows, list):
                    raise ValueError('invalid allow list')
                for row in rows:
                    review = row.get('review', {})
                    reason = row.get('reason')
                    path_parts(row.get('path'))
                    if (row.get('kind') in NONWAIVABLE or row.get('kind') == '*' or any(c in row['path'] for c in '*?[')
                        or not isinstance(reason, str) or len(reason.strip()) < 12 or PLACEHOLDER.search(reason)
                        or not HASH.fullmatch(row.get('sha256', '')) or review.get('kind') != 'T6'
                        or not isinstance(review.get('id'), str) or len(review['id'].strip()) < 3
                        or PLACEHOLDER.search(review['id']) or not HASH.fullmatch(review.get('sha256', ''))):
                        raise ValueError('invalid exact allow')
                    proof = os.path.join(os.path.dirname(os.path.abspath(args.allow)), review['path'])
                    with open(proof, 'rb') as f:
                        body = f.read(MAX_SCAN + 1)
                    if not body or len(body) > MAX_SCAN or digest(body) != review['sha256']:
                        raise ValueError('unverified T6 evidence')
                    self.allow.append(row)
            except Exception as error:
                self.incomplete('<allow>', 'INVALID_ALLOW_' + type(error).__name__)
        self.private_names = DEFAULT_PRIVATE + (args.private_names or [])
        self.markers = DEFAULT_MARKERS + (args.private_markers or [])

    def incomplete(self, path, kind):
        self.not_scanned.append({'path': path, 'kind': kind})

    def add(self, kind, path, sha=None):
        key = (kind, path)
        if key in self.seen_findings:
            return
        self.seen_findings.add(key)
        row = {'kind': kind, 'path': path}
        if sha:
            row['sha256'] = sha
        if kind not in NONWAIVABLE:
            for allowed in self.allow:
                if allowed['kind'] == kind and allowed['path'] == path and sha == allowed['sha256']:
                    self.accepted.append(dict(row, rule='EXACT_CONTENT_T6_EVIDENCE', reviewSha256=allowed['review']['sha256']))
                    return
        self.findings.append(row)

    def name_rules(self, name, sha=None, directory=False):
        normalized = name.replace('!/', '/').casefold()
        if not directory and re.search(r'(?:^|/)assets/builtin/history(?:/|$)', normalized):
            if not (normalized.endswith('/' + LEGACY_MEMBER) or normalized == LEGACY_MEMBER) or sha != LEGACY_SHA:
                self.add('PRIVATE_HISTORY', name, sha)
        if directory:
            return
        base = normalized.rsplit('/', 1)[-1]
        if fnmatch.fnmatchcase(base, 'authorization*.json'):
            self.add('PRIVATE_AUTHORIZATION', name, sha)
        if any(fnmatch.fnmatchcase(base, p.casefold()) for p in SECRET_NAMES):
            self.add('SECRET_FILE', name, sha)
        if base.endswith('.map'):
            self.add('SOURCE_MAP', name, sha)
        if any(fnmatch.fnmatchcase(base, p.casefold()) for p in self.private_names):
            self.add('PRIVATE_EVIDENCE', name, sha)

    def content(self, data, name, header=False):
        sha = digest(data)
        self.name_rules(name, sha)
        if re.search(r'(?:^|/)[^/]+\.dist-info/RECORD$', name.replace('!/', '/'), re.I) and HOME.search(data):
            self.add('PRIVATE_RECORD_HOME', name, sha)
        for kind, pattern in [('HOME_PATH', HOME), ('PRIVATE_KEY', PKEY), ('TOKEN_LIKE', TOKEN)]:
            if pattern.search(data):
                self.add(kind, name, sha)
        if PRIVATE_URL.search(data.replace(b'\\/', b'/')):
            self.add('PRIVATE_HUIZUO_URL', name, sha)
        if any(marker.encode() in data for marker in self.markers):
            self.add('PRIVATE_MARKER', name, sha)
        self.coverage['asarHeaders' if header else 'files'] += 1

    def closed_path(self, path, boundary):
        real = os.path.realpath(path)
        if os.path.commonpath([os.path.realpath(boundary), real]) != os.path.realpath(boundary):
            raise ValueError('path escapes boundary')
        return real

    def filesystem(self, path, name='', ancestors=()):
        try:
            info = os.lstat(path)
            real = self.closed_path(path, self.root)
            if real in ancestors:
                raise ValueError('link cycle')
            if stat.S_ISLNK(info.st_mode):
                self.coverage['filesystemLinks'] += 1
                info = os.stat(real)
            if stat.S_ISDIR(info.st_mode):
                self.name_rules(name, directory=True)
                if name and any(fnmatch.fnmatchcase(name, pattern) for pattern in self.a.skip_dirs):
                    self.incomplete(name, 'SKIPPED_DIRECTORY')
                    return
                self.coverage['directories'] += 1
                for child in sorted(os.listdir(real)):
                    # Native filesystem names containing alternate separators must not bypass package rules.
                    path_parts(child)
                    self.filesystem(os.path.join(real, child), name + '/' + child if name else child, ancestors + (real,))
            elif stat.S_ISREG(info.st_mode):
                if name.casefold().endswith('.asar') or real.casefold().endswith('.asar'):
                    self.name_rules(name)
                    with open(real, 'rb') as f:
                        before = os.fstat(f.fileno())
                        self.asar(f, info.st_size, name, real + '.unpacked')
                        after = os.fstat(f.fileno())
                        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns) or before.st_size != info.st_size:
                            raise ValueError('archive changed during scan')
                elif info.st_size > MAX_SCAN:
                    self.name_rules(name)
                    self.incomplete(name, 'FILE_SIZE_LIMIT')
                else:
                    with open(real, 'rb') as f:
                        before = os.fstat(f.fileno())
                        data = f.read(MAX_SCAN + 1)
                        after = os.fstat(f.fileno())
                        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                            raise ValueError('file changed during scan')
                    if len(data) != info.st_size or len(data) > MAX_SCAN:
                        raise ValueError('file changed or over limit')
                    self.content(data, name)
            else:
                raise ValueError('unsupported filesystem entry')
        except Exception as error:
            self.incomplete(name or '.', 'FILESYSTEM_' + type(error).__name__)

    def asar(self, stream, total, name, unpacked=None, depth=0):
        try:
            if depth >= 16:
                raise ValueError('nested archive depth')
            stream.seek(0)
            first = stream.read(8)
            if len(first) != 8:
                raise ValueError('truncated size pickle')
            payload, header_size = struct.unpack('<II', first)
            if payload != 4 or header_size < 8 or header_size > MAX_SCAN or header_size % 4 or 8 + header_size > total:
                raise ValueError('invalid header bounds')
            header = stream.read(header_size)
            if len(header) != header_size:
                raise ValueError('truncated header')
            payload_size, json_size = struct.unpack('<II', header[:8])
            if payload_size != header_size - 4 or not json_size or json_size > header_size - 8 or header_size != 8 + ((json_size + 3) // 4) * 4:
                raise ValueError('invalid string pickle')
            if any(header[8 + json_size:]):
                raise ValueError('invalid pickle padding')
            tree = json.loads(header[8:8 + json_size].decode('utf-8'), object_pairs_hook=strict_object)
            # Header metadata also contains bytes that leave in the package; member enumeration remains mandatory.
            self.content(header[8:8 + json_size], name + '!/<header>', header=True)
            entries, intervals = {}, []
            data_start = 8 + header_size
            def collect(node, path):
                if not isinstance(node, dict):
                    raise ValueError('invalid entry')
                if 'unpacked' in node and not isinstance(node['unpacked'], bool):
                    raise ValueError('invalid unpacked flag')
                entries[path] = node
                if 'files' in node:
                    if not isinstance(node['files'], dict) or 'link' in node or 'size' in node or 'offset' in node:
                        raise ValueError('invalid directory')
                    for child, value in node['files'].items():
                        if len(path_parts(child)) != 1:
                            raise ValueError('invalid child')
                        collect(value, path + '/' + child if path else child)
                elif 'link' in node:
                    path_parts(node['link'], root=True)
                    if 'size' in node or 'offset' in node:
                        raise ValueError('ambiguous link')
                else:
                    size = node.get('size')
                    if type(size) is not int or size < 0:
                        raise ValueError('invalid file size')
                    if node.get('unpacked'):
                        if 'offset' in node:
                            raise ValueError('ambiguous unpacked file')
                    else:
                        offset = node.get('offset')
                        if not isinstance(offset, str) or not re.fullmatch(r'0|[1-9][0-9]*', offset):
                            raise ValueError('invalid file offset')
                        start = int(offset)
                        if start + size > total - data_start:
                            raise ValueError('member out of bounds')
                        if size:
                            intervals.append((start, start + size))
            collect(tree, '')
            if 'files' not in tree:
                raise ValueError('root is not directory')
            end = 0
            for start, stop in sorted(intervals):
                if start != end:
                    raise ValueError('overlapping or unscanned data')
                end = stop
            if data_start + end != total:
                raise ValueError('unscanned archive tail')
            self.coverage['asarArchives'] += 1

            def resolve(target):
                seen = set()
                while True:
                    if target in seen:
                        raise ValueError('link cycle')
                    seen.add(target)
                    parts = path_parts(target, root=True)
                    for i in range(1, len(parts) + 1):
                        prefix = '/'.join(parts[:i])
                        node = entries.get(prefix)
                        if node is None:
                            raise ValueError('missing link target')
                        if 'link' in node:
                            target = '/'.join(path_parts(node['link'], root=True) + parts[i:])
                            break
                        if i < len(parts) and 'files' not in node:
                            raise ValueError('non-directory link component')
                    else:
                        return target

            def visit(path, display, ancestors=()):
                shown = name + '!/' + display
                try:
                    if path in ancestors:
                        raise ValueError('member cycle')
                    node = entries[path]
                    self.coverage['asarMembers'] += 1
                    if 'files' in node:
                        self.name_rules(shown, directory=True)
                        for child in node['files']:
                            visit(path + '/' + child if path else child, display + '/' + child if display else child, ancestors + (path,))
                    elif 'link' in node:
                        self.coverage['asarLinks'] += 1
                        self.name_rules(shown)
                        visit(resolve(node['link']), display, ancestors + (path,))
                    else:
                        size = node['size']
                        if size > MAX_SCAN:
                            self.name_rules(shown)
                            self.incomplete(shown, 'ASAR_MEMBER_SIZE_LIMIT')
                            return
                        if node.get('unpacked'):
                            self.coverage['asarUnpacked'] += 1
                            if unpacked is None:
                                raise ValueError('nested unpacked root unavailable')
                            target = self.closed_path(os.path.join(unpacked, *path_parts(path)), unpacked)
                            self.closed_path(target, self.root)
                            if not os.path.isfile(target) or os.path.getsize(target) != size:
                                raise ValueError('missing or changed unpacked file')
                            with open(target, 'rb') as f:
                                body = f.read(size + 1)
                        else:
                            stream.seek(data_start + int(node['offset']))
                            body = stream.read(size)
                        if len(body) != size:
                            raise ValueError('truncated member')
                        if path.casefold().endswith('.asar') or display.casefold().endswith('.asar'):
                            self.name_rules(shown)
                            self.asar(io.BytesIO(body), len(body), shown, depth=depth + 1)
                        else:
                            self.content(body, shown)
                except Exception as error:
                    self.incomplete(shown, 'ASAR_MEMBER_' + type(error).__name__)
            visit('', '')
        except Exception as error:
            self.incomplete(name, 'ASAR_PARSE_' + type(error).__name__)

    def required_history(self):
        # A package-local physical file is required even if an archive or safe alias has the same bytes.
        try:
            path = os.path.join(self.root, *path_parts(REQUIRED_HISTORY))
            if os.path.realpath(path) != path:
                raise ValueError('required file alias')
            info = os.lstat(path)
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 1024 * 1024:
                raise ValueError('required file identity')
            with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
                before = os.fstat(f.fileno())
                if (before.st_dev, before.st_ino) != (info.st_dev, info.st_ino) or not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size > 1024 * 1024:
                    raise ValueError('required file identity')
                body = f.read(1024 * 1024 + 1)
                after = os.fstat(f.fileno())
                if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                    raise ValueError('required file changed')
            if len(body) != before.st_size or digest(body) != LEGACY_SHA:
                raise ValueError('required file digest')
            return [{'path': REQUIRED_HISTORY, 'sha256': LEGACY_SHA, 'bytes': len(body)}]
        except Exception as error:
            self.incomplete(REQUIRED_HISTORY, 'REQUIRED_HISTORY_' + type(error).__name__)
            return []

    def run(self):
        required = self.required_history()
        if not os.path.isdir(self.root):
            self.incomplete('.', 'ROOT_NOT_DIRECTORY')
        else:
            self.filesystem(self.root)
        counts = {}
        for row in self.findings:
            counts[row['kind']] = counts.get(row['kind'], 0) + 1
        return {'schema': 'public-package-hygiene-scan.v2', 'root': '.', 'filesScanned': self.coverage['files'],
                'coverage': self.coverage, 'requiredFiles': required, 'skipDirs': self.a.skip_dirs, 'notScanned': self.not_scanned,
                'countsByKind': counts, 'verdict': 'FINDINGS' if self.findings or self.not_scanned else 'CLEAN',
                'findings': self.findings, 'accepted': self.accepted,
                'boundary': 'Content/path coverage only. T6 evidence bytes checked, not semantic approval, legal clearance, install, business or release acceptance.'}

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('root')
    ap.add_argument('--out', required=True)
    ap.add_argument('--allow', help='Exact kind/path/content SHA/reason/T6 evidence list; forbidden Owner items cannot be allowed')
    ap.add_argument('--private-names', nargs='*', default=[], help='Additional names, never disables mandatory rules')
    ap.add_argument('--private-markers', nargs='*', default=[], help='Additional markers, never disables mandatory rules')
    ap.add_argument('--skip-dirs', nargs='*', default=[], help='Skipped coverage is recorded and always blocks')
    args = ap.parse_args()
    report = Scanner(args).run()
    with open(args.out, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(json.dumps({k: report[k] for k in ('verdict', 'filesScanned', 'countsByKind', 'coverage')} |
                     {'notScanned': len(report['notScanned'])}, indent=1))
    return 1 if report['verdict'] != 'CLEAN' else 0

if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print(json.dumps({'verdict': 'NOT_EVALUATED', 'kind': type(error).__name__}))
        sys.exit(2)
