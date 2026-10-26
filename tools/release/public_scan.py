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
import argparse, fnmatch, hashlib, importlib.util, json, os, re, stat, struct, sys

# Resolve alongside this file for both the CLI and original runpy fault fixtures.
_classification_spec = importlib.util.spec_from_file_location('public_scan_classification', os.path.join(os.path.dirname(__file__), 'public_scan_classification.py'))
_classification = importlib.util.module_from_spec(_classification_spec)
_classification_spec.loader.exec_module(_classification)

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

def filesystem_identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)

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

# Same existential TOKEN semantics: a minimum-length witness is enough, even in an unbounded token.
STREAM_TOKEN = re.compile(rb'(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9]{32}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60}|AKIA[0-9A-Z]{16}|xox[bp]-[0-9A-Za-z-]{20})')
STREAM_URL = re.compile(rb'github\.com[/:]andychenfromchina/huizuo[/.#?\s"\'<>()]', re.I)
STREAM_CHUNK = 1024 * 1024

class MemberRange:
    """Seekable view of an exact packed member; nested archives never allocate it."""
    def __init__(self, stream, start, size):
        self.stream, self.start, self.size, self.position = stream, start, size, 0

    def seek(self, offset):
        if not 0 <= offset <= self.size:
            raise ValueError('member seek outside range')
        self.position = offset

    def read(self, size):
        if size < 0:
            raise ValueError('unbounded member read')
        self.stream.seek(self.start + self.position)
        body = self.stream.read(min(size, self.size - self.position))
        self.position += len(body)
        return body

class ContentRules:
    """Bounded state for finite witnesses and an arbitrarily long HOME username."""
    def __init__(self, markers, name=None):
        self.evidence = _classification.Evidence(name)
        self.markers = [x.encode() for x in markers]
        self.keep = max([256] + [len(x) + 2 for x in self.markers])
        self.tail = self.home_tail = b''
        self.kinds = set()
        self.bytes = self.home_count = self.key_count = 0
        self.home_users, self.key_offsets = set(), []
        self.home_offsets = []
        # Fixed, hash-bound native contracts need their full offset vector. Keep
        # unknown paths at four and an absolute ceiling even for trusted data.
        self.home_offset_limit = min(4096, max(4, _classification.UPSTREAM_NATIVE.get(name, {}).get('count', 0)))

    def feed(self, chunk):
        self.evidence.feed(chunk)
        data = self.tail + chunk
        old = len(self.tail)
        for match in PKEY.finditer(data):
            if match.end() > old:
                self.kinds.add('PRIVATE_KEY')
                self.key_count += 1
                if len(self.key_offsets) < 4:
                    self.key_offsets.append(self.bytes - old + match.start())
        if any(m.end() > old for m in STREAM_TOKEN.finditer(data)):
            self.kinds.add('TOKEN_LIKE')
        # EOF-sensitive URL recognition is deferred to finish(), never each chunk end.
        if STREAM_URL.search(data.replace(b'\/', b'/')):
            self.kinds.add('PRIVATE_HUIZUO_URL')
        if any(marker in data for marker in self.markers):
            self.kinds.add('PRIVATE_MARKER')
        home = self.home_tail + chunk
        for match in HOME.finditer(home):
            user = match.group()[7:-1]
            if len(self.home_offsets) < self.home_offset_limit:
                self.home_offsets.append(self.bytes - len(self.home_tail) + match.start())
            self.home_users.add(user.decode('ascii') if user in (b'ci', b'admin') else 'other')
            self.home_count += 1
            self.kinds.add('HOME_PATH')
        pending = re.search(rb'/Users/([A-Za-z0-9._-]*)$', home)
        if pending:
            # 12 characters exceed every excluded username; shortening a longer run cannot
            # turn it into runner/Shared/runneradmin or lose an eventual closing slash.
            self.home_tail = b'/Users/' + pending.group(1)[:12]
        else:
            self.home_tail = home[-6:]
        self.tail = data[-self.keep:]
        self.bytes += len(chunk)

    def finish(self):
        if PRIVATE_URL.search(self.tail.replace(b'\/', b'/')):
            self.kinds.add('PRIVATE_HUIZUO_URL')


class Scanner:
    def __init__(self, args):
        self.a = args
        self.root = os.path.realpath(args.root)
        self.findings, self.not_scanned, self.accepted, self.seen_findings = [], [], [], set()
        self.coverage = dict(files=0, directories=0, filesystemLinks=0, asarArchives=0, asarHeaders=0, asarMembers=0, asarUnpacked=0, asarLinks=0)
        self.filesystem_links, self.filesystem_content, self.filesystem_archives = [], {}, set()
        self.large_files = []
        self.classifications = []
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

    def name_rules(self, name, sha=None, directory=False, classified=None):
        normalized = name.replace('!/', '/').casefold()
        if not directory and re.search(r'(?:^|/)assets/builtin/history(?:/|$)', normalized):
            if not (normalized.endswith('/' + LEGACY_MEMBER) or normalized == LEGACY_MEMBER) or sha != LEGACY_SHA:
                self.add('PRIVATE_HISTORY', name, sha)
        if directory:
            return
        base = normalized.rsplit('/', 1)[-1]
        if fnmatch.fnmatchcase(base, 'authorization*.json'):
            self.add('PRIVATE_AUTHORIZATION', name, sha)
        if classified != 'SECRET_FILE' and any(fnmatch.fnmatchcase(base, p.casefold()) for p in SECRET_NAMES):
            self.add('SECRET_FILE', name, sha)
        if base.endswith('.map'):
            self.add('SOURCE_MAP', name, sha)
        if any(fnmatch.fnmatchcase(base, p.casefold()) for p in self.private_names):
            self.add('PRIVATE_EVIDENCE', name, sha)

    def content(self, data, name, header=False):
        sha = digest(data)
        rules = ContentRules(self.markers, name)
        rules.feed(data)
        rules.finish()
        self.content_result(name, sha, rules, header)

    def content_result(self, name, sha, rules, header=False):
        classification = None if header else rules.evidence.classify(sha, rules)
        self.content_findings(name, sha, rules.kinds, classification)
        self.coverage['asarHeaders' if header else 'files'] += 1
        return classification

    def content_findings(self, name, sha, kinds, classification=None):
        # A physical target's exact-path classification never grants another display path.
        if classification and classification['path'] != name:
            classification = None
        classified = classification['kind'] if classification else None
        if classification and classification not in self.classifications:
            self.classifications.append(classification)
        self.name_rules(name, sha, classified=classified)
        if re.search(r'(?:^|/)[^/]+\.dist-info/RECORD$', name.replace('!/', '/'), re.I) and 'HOME_PATH' in kinds:
            self.add('PRIVATE_RECORD_HOME', name, sha)
        for kind in sorted(kinds):
            if kind != classified:
                self.add(kind, name, sha)

    def member_content(self, stream, size, name, validate=None):
        hashed, rules = hashlib.sha256(), ContentRules(self.markers, name)
        while rules.bytes < size:
            expected = min(STREAM_CHUNK, size - rules.bytes)
            chunk = stream.read(expected)
            if len(chunk) != expected:
                raise ValueError('truncated member')
            if validate:
                validate()
            hashed.update(chunk)
            rules.feed(chunk)
        if validate:
            if stream.read(1):
                raise ValueError('unpacked data tail')
            validate()
        rules.finish()
        sha = hashed.hexdigest()
        self.content_result(name, sha, rules)
        if size > MAX_SCAN:
            self.large_files.append(dict(path=name, bytes=size, sha256=sha))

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
                target = os.stat(real)
                if not (stat.S_ISDIR(target.st_mode) or stat.S_ISREG(target.st_mode)):
                    raise ValueError('unsupported link target')
                self.filesystem_links.append((path, name, real, filesystem_identity(info), filesystem_identity(target)))
                if stat.S_ISDIR(target.st_mode):
                    self.name_rules(name)
                    if any(fnmatch.fnmatchcase(name, pattern) for pattern in self.a.skip_dirs):
                        self.incomplete(name, 'SKIPPED_DIRECTORY')
                # Contents are visited at their physical location, never through directory aliases.
                return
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
                    self.filesystem_archives.add(real)
                    with open(real, 'rb', opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as f:
                        before = os.fstat(f.fileno())
                        if filesystem_identity(before) != filesystem_identity(info):
                            raise ValueError('archive replaced before scan')
                        self.asar(f, info.st_size, name, real + '.unpacked')
                        after = os.fstat(f.fileno())
                        if (filesystem_identity(before) != filesystem_identity(after)
                            or filesystem_identity(before) != filesystem_identity(os.lstat(real))):
                            raise ValueError('archive changed during scan')
                else:
                    hashed, rules = hashlib.sha256(), ContentRules(self.markers, name)
                    with open(real, 'rb', opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as f:
                        before = os.fstat(f.fileno())
                        expected = filesystem_identity(info)
                        if filesystem_identity(before) != expected or not stat.S_ISREG(before.st_mode):
                            raise ValueError('file replaced before scan')
                        while True:
                            size = min(STREAM_CHUNK, info.st_size - rules.bytes + 1)
                            chunk = f.read(size)
                            if (filesystem_identity(os.fstat(f.fileno())) != expected
                                or filesystem_identity(os.lstat(real)) != expected):
                                raise ValueError('file changed during scan')
                            if not chunk:
                                if rules.bytes != info.st_size:
                                    raise ValueError('short read before EOF')
                                break
                            hashed.update(chunk)
                            rules.feed(chunk)
                            if rules.bytes > info.st_size or (len(chunk) < size and rules.bytes != info.st_size):
                                raise ValueError('file length changed or short read')
                    rules.finish()
                    sha = hashed.hexdigest()
                    classification = self.content_result(name, sha, rules)
                    # Keep bounded rule results before classification, never payload bytes.
                    self.filesystem_content[real] = (sha, frozenset(rules.kinds), classification)
                    if rules.bytes > MAX_SCAN:
                        self.large_files.append(dict(path=name, bytes=rules.bytes, sha256=sha))
            else:
                raise ValueError('unsupported filesystem entry')
        except Exception as error:
            self.incomplete(name or '.', 'FILESYSTEM_' + type(error).__name__)

    def check_filesystem_links(self):
        for path, name, real, link_before, target_before in self.filesystem_links:
            try:
                if (filesystem_identity(os.lstat(path)) != link_before
                    or self.closed_path(path, self.root) != real
                    or filesystem_identity(os.stat(real)) != target_before):
                    raise ValueError('link or target changed during scan')
                if stat.S_ISDIR(target_before[2]):
                    continue
                sha, kinds, classification = self.filesystem_content.get(real, (None, (), None))
                self.content_findings(name, sha, kinds, classification)
                if real not in self.filesystem_archives:
                    if sha is None:
                        raise ValueError('link target not scanned')
                    # An archive extension on a file alias must not hide ASAR members.
                    if name.casefold().endswith('.asar'):
                        with open(real, 'rb') as f:
                            before = os.fstat(f.fileno())
                            self.asar(f, before.st_size, name, real + '.unpacked')
                            if filesystem_identity(os.fstat(f.fileno())) != target_before or filesystem_identity(before) != target_before:
                                raise ValueError('archive changed during scan')
                        self.filesystem_archives.add(real)
            except Exception as error:
                self.incomplete(name, 'FILESYSTEM_' + type(error).__name__)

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
                        nested = path.casefold().endswith('.asar') or display.casefold().endswith('.asar')
                        if node.get('unpacked'):
                            self.coverage['asarUnpacked'] += 1
                            if unpacked is None:
                                raise ValueError('nested unpacked root unavailable')
                            target = self.closed_path(os.path.join(unpacked, *path_parts(path)), unpacked)
                            self.closed_path(target, self.root)
                            info = os.lstat(target)
                            if not stat.S_ISREG(info.st_mode) or info.st_size != size:
                                raise ValueError('missing or changed unpacked file')
                            with open(target, 'rb', opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as f:
                                def validate():
                                    expected = filesystem_identity(info)
                                    if (filesystem_identity(os.fstat(f.fileno())) != expected
                                        or filesystem_identity(os.lstat(target)) != expected):
                                        raise ValueError('unpacked file changed')
                                validate()
                                if nested:
                                    self.name_rules(shown)
                                    self.asar(f, size, shown, depth=depth + 1)
                                    f.seek(size)
                                else:
                                    self.member_content(f, size, shown, validate)
                                if f.read(1):
                                    raise ValueError('unpacked data tail')
                                validate()
                        else:
                            member = MemberRange(stream, data_start + int(node['offset']), size)
                            if nested:
                                self.name_rules(shown)
                                self.asar(member, size, shown, depth=depth + 1)
                            else:
                                self.member_content(member, size, shown)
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
            self.check_filesystem_links()
        counts = {}
        for row in self.findings:
            counts[row['kind']] = counts.get(row['kind'], 0) + 1
        return {'schema': 'public-package-hygiene-scan.v2', 'root': '.', 'filesScanned': self.coverage['files'],
                'coverage': self.coverage, 'requiredFiles': required, 'skipDirs': self.a.skip_dirs, 'notScanned': self.not_scanned,
                'countsByKind': counts, 'verdict': 'FINDINGS' if self.findings or self.not_scanned else 'CLEAN',
                'findings': self.findings, 'accepted': self.accepted,
                'largeFilesScanned': self.large_files,
                'classifications': self.classifications,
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
