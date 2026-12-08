"""ED05 cooperative writer lock. Legacy calls stay unproven; no lock inode removal."""
from pathlib import Path
from contextlib import contextmanager
import argparse, fcntl, hashlib, json, os, re, runpy, selectors, stat, sys, tempfile, time, uuid
import render_ingest as ingest

VERSION = 1
ACTIVE = None
AUDIT_INSTALLED = False
NAMES = {'state.json', 'ready.json', 'scratch.json', 'cleanup.json', 'terminal.json', 'unknown.json'}
NAMES.update({'artifacts-attempt.json', 'artifacts-confirmed.json'})
ARTIFACT_LIMIT = 16 * 1024 * 1024
ARTIFACT_SCOPE = 'COOPERATING_WRITER_ARTIFACT_SET_ONLY_NOT_SCRATCH_OR_ARBITRARY_WRITERS'
INVALID = 'EDIT_WRITER_CONTROL_INVALID'
UNKNOWN = 'EDIT_WRITER_UNKNOWN'
BUSY = 'EDIT_WRITER_BUSY'

def need(value, code=INVALID):
    if not value:
        raise ValueError(code)

def encode(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode('utf8')

def bound_hash(value):
    return hashlib.sha256(b'HUIZUO_WRITER_LOCK_V1\n' + encode(value)).hexdigest()

def node(info, ref, directory, uid):
    expected = ('dev', 'ino', 'mode') if directory else ('dev', 'ino', 'mode', 'nlink')
    ingest.exact(ref, ' '.join(expected))
    for key in expected:
        ingest.integer(ref[key], 0)
    need((stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
         and info.st_uid == uid and stat.S_IMODE(info.st_mode) == (0o700 if directory else 0o600))
    need((info.st_dev, info.st_ino, stat.S_IMODE(info.st_mode)) == (ref['dev'], ref['ino'], ref['mode']))
    if not directory:
        need(info.st_nlink == ref['nlink'] == 1)

def describe(info):
    return {'dev': info.st_dev, 'ino': info.st_ino, 'mode': stat.S_IMODE(info.st_mode)}

def recheck(ctx, tmp=True):
    b = ctx['binding']; root = Path(b['runRoot'])
    ingest.physical(str(root), directory=True)
    node(root.lstat(), b['root'], True, b['uid'])
    node(os.fstat(ctx['root']), b['root'], True, b['uid'])
    for name, role in [('.writer-control', 'control')] + ([('tmp', 'tmp')] if tmp else []):
        node(os.stat(name, dir_fd=ctx['root'], follow_symlinks=False), b[role], True, b['uid'])
        node(os.fstat(ctx[role]), b[role], True, b['uid'])
    node(os.stat('writer.lock', dir_fd=ctx['control'], follow_symlinks=False), b['lock'], False, b['uid'])
    node(os.fstat(ctx['lock']), b['lock'], False, b['uid'])

def leaf_name(ctx, name):
    return ('continuation-' if ctx.get('continuation') else '') + name

def read_leaf(ctx, name):
    need(name in NAMES or (name == 'continuation-request.json' and not ctx.get('continuation')))
    name = leaf_name(ctx, name)
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=ctx['control'])
    try:
        before = os.fstat(fd)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == ctx['binding']['uid']
             and before.st_nlink == 1 and stat.S_IMODE(before.st_mode) == 0o600 and before.st_size <= 1048576)
        raw = b''
        while len(raw) <= 1048576:
            ingest.checkpoint(ctx['budget'], 'writer-control-read')
            data = os.read(fd, 65536)
            if not data:
                break
            raw += data
        after = os.fstat(fd); current = os.stat(name, dir_fd=ctx['control'], follow_symlinks=False)
        for key in ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns'):
            need(getattr(before, key) == getattr(after, key) == getattr(current, key), UNKNOWN)
        need(len(raw) == before.st_size <= 1048576, UNKNOWN)
        value = ingest.strict_json(raw)
        need(raw == encode(value), UNKNOWN)
        return value, raw
    finally:
        os.close(fd)

def write_leaf(ctx, name, value, replace=False):
    need(name in NAMES); recheck(ctx)
    raw = encode(value); need(len(raw) <= (ARTIFACT_LIMIT if name == 'artifacts-confirmed.json' else 1048576))
    name = leaf_name(ctx, name)
    temporary = '.state-' + uuid.uuid4().hex if replace else name
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=ctx['control'])
    try:
        with os.fdopen(fd, 'wb', closefd=False) as stream:
            stream.write(raw); stream.flush(); os.fsync(fd)
    finally:
        os.close(fd)
    recheck(ctx)
    if replace:
        os.rename(temporary, name, src_dir_fd=ctx['control'], dst_dir_fd=ctx['control'])
    os.fsync(ctx['control'])
    return hashlib.sha256(raw).hexdigest()

def state(ctx, phase, detail=None):
    value = {'protocolVersion': VERSION, 'bindingSha256': ctx['bindingSha256'], 'phase': phase}
    if detail is not None:
        value['detail'] = detail
    write_leaf(ctx, 'state.json', value, replace=True)
    ctx['phase'] = phase

def poison(ctx, reason):
    """Sticky refusal survives a lost lock FD; it never authorizes cleanup."""
    b = ctx['binding']
    node(Path(b['runRoot']).lstat(), b['root'], True, b['uid'])
    node(os.fstat(ctx['control']), b['control'], True, b['uid'])
    node(os.stat('.writer-control', dir_fd=ctx['root'], follow_symlinks=False), b['control'], True, b['uid'])
    try:
        fd = os.open(leaf_name(ctx, 'unknown.json'), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=ctx['control'])
    except FileExistsError:
        ctx['phase'] = 'UNKNOWN'
        return
    try:
        with os.fdopen(fd, 'wb', closefd=False) as stream:
            stream.write(encode({'protocolVersion': VERSION, 'bindingSha256': ctx['bindingSha256'], 'reason': reason}))
            stream.flush(); os.fsync(fd)
    finally:
        os.close(fd)
    os.fsync(ctx['control']); ctx['phase'] = 'UNKNOWN'

@contextmanager
def opened(binding, budget):
    ctx = {'binding': binding, 'bindingSha256': bound_hash(binding), 'budget': budget}
    descriptors = []
    try:
        root = ingest.physical(binding['runRoot'], directory=True)
        fd = os.open(str(root), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW); descriptors.append(fd); ctx['root'] = fd
        for name, role in [('tmp', 'tmp'), ('.writer-control', 'control')]:
            fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=ctx['root']); descriptors.append(fd); ctx[role] = fd
        fd = os.open('writer.lock', os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=ctx['control']); descriptors.append(fd); ctx['lock'] = fd
        recheck(ctx)
        try:
            fcntl.flock(ctx['lock'], fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError(BUSY)
        recheck(ctx)
        yield ctx
    finally:
        # Never LOCK_UN: inherited descriptors share this open-file-description lock.
        primary = sys.exc_info()[1]
        close_error = None
        for fd in reversed(descriptors):
            try:
                os.close(fd)
            except OSError as error:
                close_error = close_error or error
        if primary is None and close_error is not None:
            raise close_error

def active():
    return ACTIVE is not None

def clamp_budget(budget):
    if ACTIVE is None:
        return budget
    need(budget is not None)
    return {**budget, 'started': ACTIVE['budget']['started'],
            'deadline': min(budget['deadline'], ACTIVE['budget']['deadline'])}

def entry_started(fallback):
    return ACTIVE['budget']['started'] if ACTIVE is not None else fallback

def check_request(path, raw, kind, binding=None):
    if binding is None:
        if ACTIVE is None:
            return
        binding = ACTIVE['binding']
    worker = binding['worker']; ref = worker['request']
    need(kind == worker['kind'] and str(path) == ref['path']
         and len(raw) == ref['bytes'] and hashlib.sha256(raw).hexdigest() == ref['sha256'])

def audit(event, args):
    if ACTIVE is None:
        return
    if event not in {'subprocess.Popen', 'os.fork', 'os.forkpty', 'os.posix_spawn', 'os.exec', 'os.system'}:
        return
    if event == 'subprocess.Popen' and ACTIVE.get('spawnPermit') == args[0]:
        ACTIVE['spawnPermit'] = None
        return
    poison(ACTIVE, 'UNAUDITED_SPAWN:' + event)
    raise ValueError(UNKNOWN + ': unaudited spawn')

def writer_fds(argv):
    if ACTIVE is None:
        return ()
    ctx = ACTIVE
    try:
        recheck(ctx); need(ctx['phase'] == 'READY', UNKNOWN)
    except BaseException:
        poison(ctx, 'LOCK_FD_OR_IDENTITY_UNPROVEN')
        raise
    executable = str(argv[0]); refs = ctx['binding']['runtime']
    expected = next((refs[k] for k in ('ffmpeg', 'ffprobe') if refs[k]['path'] == executable), None)
    if expected is None:
        # Planner and writer use the same shipped capability, including its full
        # byte identity. An arbitrary executable cannot opt into this branch.
        candidate = Path(__file__).resolve().parent.parent / 'dsh-auto-editor-runtime-darwin-arm64/bin/auto-editor'
        if executable != str(candidate):
            raise ValueError('EDIT_WRITER_EXECUTABLE_UNREGISTERED')
        from auto_editor_planner import resolve_auto_editor
        expected = resolve_auto_editor()
    need(ingest.hash_file(executable, ctx['budget'], 'writer-executable') == expected, UNKNOWN)
    state(ctx, 'SPAWNING')
    ctx['spawnPermit'] = executable
    return (ctx['lock'],)

def spawned(pid):
    if ACTIVE is not None:
        need(type(pid) is int and pid > 0 and ACTIVE['spawnPermit'] is None, UNKNOWN)
        recheck(ACTIVE)
        state(ACTIVE, 'READY')

def child_outcome(facts):
    if ACTIVE is not None and facts.get('writerState') not in ('REAPED', 'NOT_SPAWNED'):
        poison(ACTIVE, 'CHILD_DRAIN_UNPROVEN')

@contextmanager
def scratch(root, commands):
    ctx = ACTIVE; need(ctx is not None and str(root) == ctx['binding']['runRoot'], UNKNOWN)
    recheck(ctx); ingest.checkpoint(ctx['budget'], 'writer-scratch')
    path = Path(tempfile.mkdtemp(prefix='editing-', dir=str(root / 'tmp')))
    info = path.lstat()
    need(info.st_uid == ctx['binding']['uid'] and stat.S_IMODE(info.st_mode) == 0o700)
    record = {'protocolVersion': VERSION, 'bindingSha256': ctx['bindingSha256'],
              'name': path.name, 'directory': describe(info),
              'files': ['source-analysis.wav', 'source-audio.wav', 'source-audio-completed.wav', 'selected-music.wav']}
    write_leaf(ctx, 'scratch.json', record)
    try:
        yield path
    except BaseException as error:
        error.cleanup = {'status': 'NOT_PROVEN', 'reason': 'EXCLUSIVE_CLAIM_REQUIRED', 'scratch': path.name}
        raise
    # No parent cleanup: another cooperating inherited descriptor may still write.

def ready(ctx, ready_fd):
    need(type(ready_fd) is int and ready_fd >= 3 and ready_fd not in (ctx['root'], ctx['tmp'], ctx['control'], ctx['lock']))
    mode = os.fstat(ready_fd).st_mode
    need(stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode))
    receipt = {'protocolVersion': VERSION, 'phase': 'READY', 'bindingSha256': ctx['bindingSha256'],
               'lock': ctx['binding']['lock'], 'pid': os.getpid()}
    digest = write_leaf(ctx, 'ready.json', receipt)
    state(ctx, 'READY')
    raw = encode({'protocolVersion': VERSION, 'status': 'WRITER_READY', 'bindingSha256': ctx['bindingSha256'], 'readySha256': digest}) + b'\n'
    os.set_blocking(ready_fd, False)
    with selectors.DefaultSelector() as selector:
        selector.register(ready_fd, selectors.EVENT_WRITE)
        while raw:
            ingest.checkpoint(ctx['budget'], 'writer-ready')
            need(selector.select(max(0, ctx['budget']['deadline'] - time.monotonic())), 'RENDER_TIMEOUT')
            try:
                raw = raw[os.write(ready_fd, raw):]
            except BlockingIOError:
                continue
    os.close(ready_fd)
    return digest

def claim_cleanup(ctx, ready_sha):
    recheck(ctx)
    need('unknown.json' not in os.listdir(ctx['control']), UNKNOWN)
    marker, _ = read_leaf(ctx, 'state.json')
    need(set(marker) == {'protocolVersion', 'bindingSha256', 'phase'} and marker['protocolVersion'] == VERSION
         and marker['bindingSha256'] == ctx['bindingSha256'] and marker['phase'] in ('READY', 'TERMINAL'), UNKNOWN)
    receipt, raw = read_leaf(ctx, 'ready.json')
    need(set(receipt) == {'protocolVersion', 'phase', 'bindingSha256', 'lock', 'pid'}
         and receipt['protocolVersion'] == VERSION and type(receipt['protocolVersion']) is int
         and type(receipt['pid']) is int and receipt['pid'] > 0
         and hashlib.sha256(raw).hexdigest() == ready_sha and receipt['bindingSha256'] == ctx['bindingSha256']
         and receipt['lock'] == ctx['binding']['lock'] and receipt['phase'] == 'READY', UNKNOWN)
    names = os.listdir(ctx['tmp']); scratch_fd = None; removed = {}
    if not names:
        # A leftover/malformed scratch journal is not an empty, never-used tmp.
        need('scratch.json' not in os.listdir(ctx['control']), UNKNOWN)
    try:
        if names:
            record, _ = read_leaf(ctx, 'scratch.json')
            need(set(record) == {'protocolVersion', 'bindingSha256', 'name', 'directory', 'files'}
                 and record['protocolVersion'] == VERSION and record['bindingSha256'] == ctx['bindingSha256']
                 and re.fullmatch(r'editing-[a-z0-9_]{8}', record['name'])
                 and names == [record['name']]
                 and record['files'] in (['source-analysis.wav', 'source-audio.wav', 'selected-music.wav'],
                                         ['source-analysis.wav', 'source-audio.wav', 'source-audio-completed.wav', 'selected-music.wav']), UNKNOWN)
            scratch_fd = os.open(record['name'], os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=ctx['tmp'])
            node(os.fstat(scratch_fd), record['directory'], True, ctx['binding']['uid'])
            files = os.listdir(scratch_fd)
            need(not (set(files) - set(record['files'])), UNKNOWN)
            saved = {}
            for name in files:
                info = os.stat(name, dir_fd=scratch_fd, follow_symlinks=False)
                need(stat.S_ISREG(info.st_mode) and info.st_uid == ctx['binding']['uid'] and info.st_nlink == 1, UNKNOWN)
                saved[name] = (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)
        state(ctx, 'RECOVERY_CLAIMED')
        recheck(ctx)
        if scratch_fd is not None:
            node(os.stat(record['name'], dir_fd=ctx['tmp'], follow_symlinks=False), record['directory'], True, ctx['binding']['uid'])
            node(os.fstat(scratch_fd), record['directory'], True, ctx['binding']['uid'])
            for name in files:
                ingest.checkpoint(ctx['budget'], 'writer-cleanup')
                info = os.stat(name, dir_fd=scratch_fd, follow_symlinks=False)
                need((info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns) == saved[name], UNKNOWN)
            for name in files:
                os.unlink(name, dir_fd=scratch_fd); removed[record['name'] + '/' + name] = saved[name][2]
            node(os.stat(record['name'], dir_fd=ctx['tmp'], follow_symlinks=False), record['directory'], True, ctx['binding']['uid'])
            os.rmdir(record['name'], dir_fd=ctx['tmp'])
            os.fsync(ctx['tmp'])
        recheck(ctx)
        need(not os.listdir(ctx['tmp']), UNKNOWN)
        # Keep the exact empty tmp inode. Host may later retire the run; we never
        # recreate it or remove the control/lock/ledger/caches/final artifacts.
        result = {'protocolVersion': VERSION, 'status': 'WRITER_SCRATCH_CLEANED',
                  'bindingSha256': ctx['bindingSha256'], 'readySha256': ready_sha,
                  'root': ctx['binding']['root'], 'tmp': ctx['binding']['tmp'], 'lock': ctx['binding']['lock'],
                  'removedFiles': removed, 'removedBytes': sum(removed.values()), 'tmpRetainedEmpty': True,
                  'scope': 'COOPERATING_FD_CLOSURE_ONLY_NOT_ARBITRARY_WRITERS_OR_DISK_RESERVATION'}
        write_leaf(ctx, 'cleanup.json', result)
        state(ctx, 'CLEANED')
        return result
    finally:
        if scratch_fd is not None:
            os.close(scratch_fd)

def artifact_identity(info, directory=False):
    value = {'dev': str(info.st_dev), 'ino': str(info.st_ino), 'mode': str(info.st_mode), 'uid': str(info.st_uid)}
    if not directory:
        value.update(nlink=str(info.st_nlink), size=str(info.st_size), mtimeNs=str(info.st_mtime_ns), ctimeNs=str(info.st_ctime_ns))
    return value

def artifact_path(value):
    need(type(value) is str and 0 < len(value) <= 4096 and not value.startswith('/')
         and '\\' not in value and all(ord(c) >= 32 and ord(c) != 127 for c in value)
         and all(part not in ('', '.', '..') for part in value.split('/'))
         and value.split('/')[0] not in ('tmp', '.writer-control'))
    return value

def artifact_sort(value):
    return value.encode('utf-16be')

def check_output_parents(ctx, rows, sync=False):
    names = []; at = Path(ctx['binding']['runRoot']).parent
    while True:
        names.insert(0, str(at))
        if at.parent == at:
            break
        at = at.parent
    need(type(rows) is list and [row['path'] for row in rows] == names, UNKNOWN)
    descriptors = []; parent = None
    try:
        for row in rows:
            ingest.exact(row, 'path identity'); ingest.exact(row['identity'], 'dev ino mode uid')
            ingest.checkpoint(ctx['budget'], 'artifact-output-parent')
            path = ingest.physical(row['path'], directory=True)
            fd = os.open(str(path) if parent is None else path.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                         **({} if parent is None else {'dir_fd': parent}))
            descriptors.append(fd); parent = fd
            need(artifact_identity(os.fstat(fd), True) == row['identity'] == artifact_identity(path.lstat(), True), UNKNOWN)
            if sync and row is rows[-1]:
                os.fsync(fd)
        recheck(ctx)
    finally:
        primary = sys.exc_info()[1]; secondary = None
        for fd in reversed(descriptors):
            try:
                os.close(fd)
            except OSError as error:
                secondary = secondary or error
        if primary is None and secondary is not None:
            raise secondary

def publication_binding(value, binding, worker):
    ingest.exact(value, 'ownerKey workId sessionId taskId version operationId reservationId requestDigest snapshotId snapshotSha256 requestSha256')
    for key in ('ownerKey', 'workId', 'sessionId', 'taskId', 'operationId', 'reservationId', 'snapshotId'):
        need(type(value[key]) is str and 0 < len(value[key]) <= 256 and all(ord(c) >= 32 for c in value[key]))
    ingest.integer(value['version'], 1)
    for key in ('requestDigest', 'snapshotSha256', 'requestSha256'):
        ingest.digest(value[key])
    snapshot = worker['snapshot']
    need(binding['worker']['kind'] == 'settings' and worker['mode'] == 'final' and worker['outputRoot'] == binding['runRoot']
         and binding['worker']['request']['path'] == str(Path(binding['runRoot']) / 'render-request.json')
         and value['ownerKey'] == binding['ownerKey'] and value['operationId'] == binding['operationId']
         and all(value[key] == snapshot[key] for key in ('ownerKey', 'workId', 'sessionId', 'taskId', 'version', 'operationId', 'reservationId'))
         and value['snapshotId'] == snapshot['id'] and value['snapshotSha256'] == snapshot['sha256']
         and value['requestSha256'] == worker['requestSha256'], UNKNOWN)

def known_artifact_closure(control):
    return (type(control) is dict and type(control.get('schemaVersion')) is int and control['schemaVersion'] == 1
            and control.get('directChildReaped') is True and control.get('closeObserved') is True
            and type(control.get('processGroup')) is int and control['processGroup'] > 0
            and control.get('groupState') == 'ABSENT' and control.get('quiescence') == 'GROUP_STOPPED'
            and control.get('writerTree') == 'NOT_PROVEN' and control.get('terminationGraceMs') == 2000
            and control.get('drainGraceMs') == 3000 and type(control.get('elapsedMs')) in (int, float)
            and 0 <= control['elapsedMs'] < float('inf') and type(control.get('secondary')) is list
            and all(type(row) is dict and set(row) == {'code', 'stage'} and row['stage'] == 'lifecycle'
                    and type(row['code']) is str and 0 < len(row['code']) <= 256 for row in control['secondary']))

def host_record(pin, budget):
    ingest.exact(pin, 'path bytes sha256 identity'); ingest.digest(pin['sha256']); ingest.integer(pin['bytes'], 1, ARTIFACT_LIMIT)
    path = ingest.physical(pin['path']); before = path.lstat()
    need(before.st_uid == os.geteuid() and before.st_nlink == 1 and stat.S_IMODE(before.st_mode) == 0o600
         and artifact_identity(before) == pin['identity'], UNKNOWN)
    fd = os.open(str(path), os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        need(artifact_identity(os.fstat(fd)) == pin['identity'], UNKNOWN)
        raw = b''
        while len(raw) <= pin['bytes']:
            ingest.checkpoint(budget, 'artifact-host-record'); chunk = os.read(fd, 65536)
            if not chunk:
                break
            raw += chunk
        need(len(raw) == pin['bytes'] and hashlib.sha256(raw).hexdigest() == pin['sha256']
             and artifact_identity(os.fstat(fd)) == pin['identity'] == artifact_identity(path.lstat()), UNKNOWN)
        value = ingest.strict_json(raw); need(raw == encode(value), UNKNOWN)
        return value
    finally:
        os.close(fd)

def artifact_host_records(ctx, request):
    refs = request['hostRecords']; ingest.exact(refs, 'prepared accepted outcome cleanupAccepted')
    b = ctx['binding']; record_id = hashlib.sha256(encode({'ownerKey': b['ownerKey'], 'operationId': b['operationId'], 'kind': b['worker']['kind']})).hexdigest()
    record_root = Path(refs['prepared']['path']).parent
    need(record_root.name == record_id, UNKNOWN)
    for directory in (record_root, record_root.parent):
        ingest.physical(str(directory), directory=True); info = directory.lstat()
        need(info.st_uid == b['uid'] and stat.S_IMODE(info.st_mode) == 0o700, UNKNOWN)
    values = {}
    for role in ('prepared', 'accepted', 'outcome'):
        need(refs[role]['path'] == str(record_root / (role + '.json')), UNKNOWN)
        values[role] = host_record(refs[role], ctx['budget'])
    prepared, accepted, outcome = (values[key] for key in ('prepared', 'accepted', 'outcome'))
    ingest.exact(prepared, 'protocolVersion bindingSha256 binding workerExecution')
    ingest.exact(accepted, 'protocolVersion bindingSha256 readySha256 recordId')
    ingest.exact(outcome, 'protocolVersion bindingSha256 readyAccepted exitCode signal error secondary processControl cleanupEligible')
    need(all(type(value['protocolVersion']) is int and value['protocolVersion'] == 1 and value['bindingSha256'] == ctx['bindingSha256']
             for value in (prepared, accepted, outcome)) and prepared['binding'] == b
         and accepted['recordId'] == record_id and accepted['readySha256'] == request['readySha256']
         and outcome['readyAccepted'] is True and type(outcome['exitCode']) is int and outcome['exitCode'] == 0
         and outcome['signal'] is None and outcome['error'] is None and outcome['secondary'] == []
         and outcome['cleanupEligible'] is True and known_artifact_closure(outcome['processControl']), UNKNOWN)
    if refs['cleanupAccepted'] is not None:
        need(refs['cleanupAccepted']['path'] == str(record_root / 'cleanup-accepted.json'), UNKNOWN)
        return host_record(refs['cleanupAccepted'], ctx['budget'])
    need(not (record_root / 'claim-request.json').exists(), UNKNOWN)
    return None

@contextmanager
def artifact_open(ctx, path, directories):
    parts = artifact_path(path).split('/'); descriptors = []; parent = ctx['root']; prefix = []
    try:
        for part in parts[:-1]:
            prefix.append(part); info = os.stat(part, dir_fd=parent, follow_symlinks=False)
            need(stat.S_ISDIR(info.st_mode) and info.st_uid == ctx['binding']['uid'] and stat.S_IMODE(info.st_mode) & 0o022 == 0, UNKNOWN)
            identity = artifact_identity(info, True); key = '/'.join(prefix)
            if key in directories:
                need(directories[key] == identity, UNKNOWN)
            else:
                directories[key] = identity
            fd = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent); descriptors.append(fd)
            need(artifact_identity(os.fstat(fd), True) == identity, UNKNOWN); parent = fd
        before = os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)
        need(stat.S_ISREG(before.st_mode) and before.st_uid == ctx['binding']['uid'] and before.st_nlink == 1
             and stat.S_IMODE(before.st_mode) & 0o022 == 0, UNKNOWN)
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent); descriptors.append(fd)
        need(artifact_identity(os.fstat(fd)) == artifact_identity(before), UNKNOWN)
        yield fd, before
        need(artifact_identity(os.fstat(fd)) == artifact_identity(before)
             == artifact_identity(os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)), UNKNOWN)
        recheck(ctx)
        for key, identity in directories.items():
            current = ingest.physical(str(Path(ctx['binding']['runRoot']) / key), directory=True)
            need(artifact_identity(current.lstat(), True) == identity, UNKNOWN)
    finally:
        primary = sys.exc_info()[1]; secondary = None
        for fd in reversed(descriptors):
            try:
                os.close(fd)
            except OSError as error:
                secondary = secondary or error
        if primary is None and secondary is not None:
            raise secondary

def artifact_expected(root, result):
    need(type(result) is dict and result.get('schemaVersion') == 1 and result.get('status') == 'RENDERED_LOCAL'
         and type(result.get('artifacts')) is list and 0 < len(result['artifacts']) <= 48)
    need(sum(item.get('kind') == 'video' for item in result['artifacts']) <= 1)
    rows = {}
    def add(path, sha=None, capability='evidence', size=None):
        artifact_path(path)
        if sha is not None:
            ingest.digest(sha)
        if size is not None:
            ingest.integer(size, 0)
        if path in rows:
            old = rows[path]; need((sha is None or old.get('sha256') is None or old['sha256'] == sha)
                                  and (size is None or old.get('bytes') is None or old['bytes'] == size))
            return
        rows[path] = {'capability': capability, 'sha256': sha, 'bytes': size}
    for name in ('snapshot.json', 'render-request.json', 'host-request.json', 'render-result.json'):
        add(name)
    for item in result['artifacts']:
        need(item['path'] not in rows); add(item['path'], item['sha256'], 'delivery', item.get('bytes'))
    def internal(pin):
        need(type(pin) is dict and type(pin.get('path')) is str and Path(pin['path']).is_absolute()
             and str(Path(pin['path'])) == pin['path'])
        add(str(Path(pin['path']).relative_to(root)), pin['sha256'], size=pin.get('bytes'))
    if result.get('cleanCoverFrame'):
        need(result['cleanCoverFrame']['path'] == 'source-frame.png')
        add('source-frame.png', result['cleanCoverFrame']['sha256'])
    editing = result.get('editing') or {}
    codec = (editing.get('audio') or {}).get('loudness', {}).get('codecPeakCalibration')
    if codec:
        probe = 'editing/loudness-codec-probe.' + ('mov' if editing.get('settings', {}).get('outputEncoding', {}).get('audioCodec') == 'source-pcm' else 'mp4')
        need(codec.get('probePath') == str(root / probe) and probe not in rows)
        internal({'path': codec['probePath'], 'sha256': codec['probeSha256']})
    if editing.get('singleFinal'):
        internal(editing['singleFinal']['graph'])
        if editing['singleFinal'].get('subtitle'):
            internal(editing['singleFinal']['subtitle'])
    if editing.get('integratedSubtitle'):
        sub = editing['integratedSubtitle']; internal(sub['sequence'])
        need(type(sub['cues']) is list and len(sub['cues']) <= 10000)
        for cue in sub['cues']:
            internal({'path': cue['png'], 'sha256': cue['png_sha256']})
    need(type(result.get('commands')) is list and len(result['commands']) <= 1000)
    for index in range(len(result['commands'])):
        add('command-%02d.json' % (index + 1))
    return rows

def confirm_artifacts(ctx, request, request_sha):
    recheck(ctx); names = os.listdir(ctx['control'])
    check_output_parents(ctx, request['outputParents'])
    need(not ({'unknown.json', 'artifacts-attempt.json', 'artifacts-confirmed.json'} & set(names)), UNKNOWN)
    marker, _ = read_leaf(ctx, 'state.json'); terminal, _ = read_leaf(ctx, 'terminal.json'); ready_value, ready_raw = read_leaf(ctx, 'ready.json')
    need(marker == {'protocolVersion': 1, 'bindingSha256': ctx['bindingSha256'], 'phase': marker.get('phase')}
         and marker['phase'] in ('TERMINAL', 'CLEANED'), UNKNOWN)
    need(terminal == {'protocolVersion': 1, 'bindingSha256': ctx['bindingSha256'], 'primaryType': None, 'primaryExitCode': None,
                      'scratchDisposition': 'REQUIRES_SEPARATE_EXCLUSIVE_CLAIM'}, UNKNOWN)
    need(hashlib.sha256(ready_raw).hexdigest() == request['readySha256'] and ready_value['bindingSha256'] == ctx['bindingSha256']
         and ready_value['lock'] == ctx['binding']['lock'] and ready_value['phase'] == 'READY', UNKNOWN)
    cleaned = artifact_host_records(ctx, request)
    if marker['phase'] == 'CLEANED':
        cleanup, _ = read_leaf(ctx, 'cleanup.json')
        need(cleaned == cleanup and cleanup['status'] == 'WRITER_SCRATCH_CLEANED' and cleanup['bindingSha256'] == ctx['bindingSha256']
             and cleanup['readySha256'] == request['readySha256'] and cleanup['root'] == ctx['binding']['root']
             and cleanup['tmp'] == ctx['binding']['tmp'] and cleanup['lock'] == ctx['binding']['lock'], UNKNOWN)
    else:
        need(cleaned is None, UNKNOWN)
    write_leaf(ctx, 'artifacts-attempt.json', {'protocolVersion': 2, 'bindingSha256': ctx['bindingSha256'], 'requestSha256': request_sha})
    files = request['files']; need(type(files) is list and 5 <= len(files) <= 12000)
    directories, observed, documents = {}, [], {}
    for row in files:
        ingest.exact(row, 'path bytes sha256 capability identity parents'); artifact_path(row['path']); ingest.integer(row['bytes'], 0); ingest.digest(row['sha256'])
        ingest.exact(row['identity'], 'dev ino mode uid nlink size mtimeNs ctimeNs')
        need(all(type(value) is str and re.fullmatch(r'0|[1-9][0-9]*', value) for value in row['identity'].values())
             and row['identity']['size'] == str(row['bytes']))
        parent_names = []; parent = Path(row['path']).parent
        while str(parent) != '.':
            parent_names.insert(0, str(parent)); parent = parent.parent
        need(type(row['parents']) is list and [item['path'] for item in row['parents']] == parent_names)
        for item in row['parents']:
            ingest.exact(item, 'path identity'); ingest.exact(item['identity'], 'dev ino mode uid')
            need(all(type(value) is str and re.fullmatch(r'0|[1-9][0-9]*', value) for value in item['identity'].values()))
            if item['path'] in directories:
                need(directories[item['path']] == item['identity'], UNKNOWN)
            directories[item['path']] = item['identity']
        need(row['capability'] in ('delivery', 'evidence'))
        with artifact_open(ctx, row['path'], directories) as (fd, before):
            need(before.st_size == row['bytes'] and artifact_identity(before) == row['identity'], UNKNOWN); digest = hashlib.sha256(); chunks = []; count = 0
            capture = row['path'] in ('snapshot.json', 'render-request.json', 'host-request.json', 'render-result.json') or re.fullmatch(r'command-[0-9]+\.json', row['path'])
            if capture:
                need(before.st_size <= ARTIFACT_LIMIT, UNKNOWN)
            while True:
                ingest.checkpoint(ctx['budget'], 'artifact-confirm-hash'); chunk = os.read(fd, 1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk); count += len(chunk); need(count <= row['bytes'], UNKNOWN)
                if capture:
                    chunks.append(chunk)
            need(count == row['bytes'] and digest.hexdigest() == row['sha256'], UNKNOWN)
            os.fsync(fd); ingest.checkpoint(ctx['budget'], 'artifact-content-fsync')
            observed.append(row)
            if capture:
                documents[row['path']] = ingest.strict_json(b''.join(chunks))
    paths = [row['path'] for row in files]
    need(paths == sorted(set(paths), key=artifact_sort), UNKNOWN)
    worker, snapshot, host, result = (documents[name] for name in ('render-request.json', 'snapshot.json', 'host-request.json', 'render-result.json'))
    publication_binding(request['publicationBinding'], ctx['binding'], worker)
    need(worker['snapshot'] == snapshot and {k: v for k, v in worker.items() if k != 'requestSha256'}
         == {k: v for k, v in host.items() if k != 'requestSha256'}, UNKNOWN)
    worker_pin = next(row for row in files if row['path'] == 'render-request.json')
    need(worker_pin['sha256'] == ctx['binding']['worker']['request']['sha256'] and worker_pin['bytes'] == ctx['binding']['worker']['request']['bytes']
         and result['snapshotId'] == snapshot['id'] and result['snapshotSha256'] == snapshot['sha256']
         and result['requestSha256'] == worker['requestSha256'] and result['requestFileSha256'] == worker_pin['sha256']
         and result['sourceSha256'] == worker['source']['sha256'], UNKNOWN)
    expected = artifact_expected(Path(ctx['binding']['runRoot']), result); need(set(expected) == set(paths), UNKNOWN)
    for row in files:
        other = expected[row['path']]
        need(row['capability'] == other['capability'] and (other['sha256'] is None or row['sha256'] == other['sha256'])
             and (other['bytes'] is None or row['bytes'] == other['bytes']), UNKNOWN)
    for index, command in enumerate(result['commands']):
        need(documents['command-%02d.json' % (index + 1)] == command, UNKNOWN)
    # Re-open exact paths under the still-held independent lock; no cleanup or new writer is dispatched.
    for row in observed:
        with artifact_open(ctx, row['path'], directories) as (fd, before):
            need(artifact_identity(before) == row['identity'], UNKNOWN)
    for name, identity in directories.items():
        path = Path(ctx['binding']['runRoot']) / name; ingest.physical(str(path), directory=True)
        fd = os.open(str(path), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            need(artifact_identity(os.fstat(fd), True) == identity == artifact_identity(path.lstat(), True), UNKNOWN); os.fsync(fd)
        finally:
            os.close(fd)
    recheck(ctx); need('unknown.json' not in os.listdir(ctx['control']), UNKNOWN); os.fsync(ctx['root']); os.fsync(ctx['control'])
    check_output_parents(ctx, request['outputParents'], sync=True)
    result = {'protocolVersion': 2, 'status': 'ARTIFACTS_CONFIRMED', 'bindingSha256': ctx['bindingSha256'], 'readySha256': request['readySha256'],
              'confirmationRequestSha256': request_sha, 'publicationBinding': request['publicationBinding'],
              'root': artifact_identity(os.fstat(ctx['root']), True), 'tmp': artifact_identity(os.fstat(ctx['tmp']), True),
              'control': artifact_identity(os.fstat(ctx['control']), True), 'lock': artifact_identity(os.fstat(ctx['lock'])),
              'outputRoot': {'path': ctx['binding']['runRoot'], 'identity': artifact_identity(os.fstat(ctx['root']), True),
                             'parents': request['outputParents']}, 'files': observed,
              'directories': [{'path': name, 'identity': directories[name]} for name in sorted(directories, key=artifact_sort)],
              'contentDurable': True, 'writerTree': 'NOT_PROVEN', 'scratchDisposition': 'RETAINED_NOT_PROVEN', 'scope': ARTIFACT_SCOPE}
    ingest.checkpoint(ctx['budget'], 'artifact-proof'); write_leaf(ctx, 'artifacts-confirmed.json', result)
    return result

def validate(request, budget):
    artifact_action = request.get('action') == 'confirm-artifacts'
    continuation = request.get('action') == 'continue-prepared'
    ingest.exact(request, 'schemaVersion protocolVersion action binding execution readySha256'
                 + (' publicationBinding files hostRecords outputParents' if artifact_action else ' previous' if continuation else ''))
    need(request['schemaVersion'] == request['protocolVersion'] == (2 if artifact_action else VERSION)
         and type(request['schemaVersion']) is int and type(request['protocolVersion']) is int
         and request['action'] in ('launch', 'claim', 'confirm-artifacts', 'continue-prepared'))
    b = request['binding']
    ingest.exact(b, 'runNonce operationId ownerKey uid runRoot root tmp control lock worker runtime implementation')
    ingest.digest(b['runNonce']); need(type(b['uid']) is int and b['uid'] == os.geteuid())
    for key in ('operationId', 'ownerKey'):
        need(type(b[key]) is str and 0 < len(b[key]) <= 256 and all(ord(x) >= 32 for x in b[key]))
    ingest.check_pins(b, budget)
    worker = b['worker']; ingest.exact(worker, 'kind request')
    need(worker['kind'] in ('settings', 'ingest'))
    ref = worker['request']; ingest.exact(ref, 'path bytes sha256')
    need(Path(ref['path']).parent == Path(b['runRoot']) and Path(ref['path']).name not in ('tmp', '.writer-control'))
    need(ingest.hash_file(ref['path'], budget, 'writer-request') == ref)
    raw = Path(ref['path']).read_bytes()
    check_request(ref['path'], raw, worker['kind'], b)
    data = ingest.strict_json(raw)
    need(type(data.get('execution')) is dict and data['execution']['remainingTimeoutMs'] >= request['execution']['remainingTimeoutMs'])
    if worker['kind'] == 'ingest':
        need(data['implementation'] == b['implementation'] and data['runtime'] == b['runtime'])
    else:
        need(data['outputRoot'] == b['runRoot']
             and data['snapshot']['ownerKey'] == b['ownerKey'] and data['snapshot']['operationId'] == b['operationId'])
    if artifact_action:
        publication_binding(request['publicationBinding'], b, data)
    if request['action'] in ('claim', 'confirm-artifacts'):
        ingest.digest(request['readySha256'])
    else:
        need(request['readySha256'] is None)
    return b

def continue_prepared(ctx, request):
    """Consume only the bound Build86 pre-worker failure under its original FD.

    Ordinary launch never accepts this namespace. The old PREPARED marker and
    every historical receipt remain byte-identical; a durable unknown marker
    fences a delayed old helper before the successor can enter its worker.
    """
    b = ctx['binding']; previous = request['previous']; budget = ctx['budget']
    ingest.exact(previous, 'recordId recordPath files'); ingest.digest(previous['recordId'])
    files = previous['files']; ingest.exact(files, 'prepared launch process stdout outcome worker')
    root = Path(b['runRoot']); record = root.parent.parent / 'writer-records' / previous['recordId']
    need(previous['recordPath'] == str(record), UNKNOWN)
    ingest.physical(str(record), directory=True)
    info = record.lstat(); need(info.st_uid == b['uid'] and stat.S_IMODE(info.st_mode) == 0o700, UNKNOWN)
    expected = {'prepared': record / 'prepared.json', 'launch': root / '.writer-control/launch-request.json',
                'process': root / 'process.json', 'stdout': root / 'stdout.bin', 'outcome': record / 'outcome.json',
                'worker': root / 'ingest-request.json'}
    values = {}
    for key, ref in files.items():
        ingest.exact(ref, 'path bytes sha256'); need(ref['path'] == str(expected[key]), UNKNOWN)
        need(ingest.hash_file(ref['path'], budget, 'writer-history') == ref, UNKNOWN)
        info = expected[key].lstat()
        need(stat.S_ISREG(info.st_mode) and info.st_uid == b['uid'] and info.st_nlink == 1
             and stat.S_IMODE(info.st_mode) == 0o600 and info.st_size <= 1048576, UNKNOWN)
        raw = expected[key].read_bytes(); need(len(raw) == ref['bytes'] and hashlib.sha256(raw).hexdigest() == ref['sha256'], UNKNOWN)
        values[key] = ingest.strict_json(raw)
    old = values['prepared']['binding']; old_digest = bound_hash(old)
    need(previous['recordId'] == hashlib.sha256(encode({'ownerKey': b['ownerKey'], 'operationId': b['operationId'], 'kind': 'ingest'})).hexdigest(), UNKNOWN)
    need({k: v for k, v in old.items() if k not in ('worker', 'implementation', 'runtime')} ==
         {k: v for k, v in b.items() if k not in ('worker', 'implementation', 'runtime')}, UNKNOWN)
    need(old['worker'] == {'kind': 'ingest', 'request': files['worker']} and b['worker']['kind'] == 'ingest', UNKNOWN)
    old_rows = {r['role']: r for r in old['implementation']['files']}
    new_rows = {r['role']: r for r in b['implementation']['files']}
    # The reviewed R4 successor is the only graph that may add a role over the inspected
    # Build86 failure. Every R4 pin below holds together or none of them applies; the
    # Build89 successor tuples and the 137-role historical identity are unchanged.
    R4_ADDED_ROLE = 'media-resources-python'
    r4_new_pins = {
        'media-resources-python': (1106, '50cce1686641f86d1c3c81cec48d95f7fea20824ca452dfa7a52f949bca80fc1'),
        'cover-profile-json': (2536, 'da352060e42d734699b7b4b3cfed46044f976f4806363247b3aef2dfc5d18fb0'),
        'cover-renderer-python': (35800, 'de17adb62c039b0947d5bc51ee1e8eebbb5d6c3d6a8679f5afc4696cdfcaf8eb'),
        'dependencies-json': (6611, '03b124ba4a72517c0076e631460d29e3933518778a994cb19180c7221f875d5d'),
        'draw-python': (6262, '1c04a66aef3d51dff038ceebbbb42cc01d5bdb6c91f2866b7ad284686975b812'),
        'font-resources-python': (14152, 'cff87bf73e5132b9389b14e0a61e82b947b2496ebac588c2dbe9e7ec19acbbec'),
    }
    r4_old_pins = {
        'cover-profile-json': (2536, 'fafc4355c26909ab39ecf7dcc8bf4ac4cc94ce0d0d79045de61569b31e114568'),
        'cover-renderer-python': (27650, '6449255925ac68440ebb0951b64445014636ed5b2617cccca8f6718cb1eb973b'),
        'dependencies-json': (6611, '07ad2b7c3b3bde02e06ae529e5eb22bdc59b7133d0c304d18c58cc3cc50e5a4b'),
        'draw-python': (5245, '38ed6abb6a598c51a336823c17d621bb677ce63b390c2b0f6f0454bc9b473ff9'),
        'font-resources-python': (14046, '6238cdcd2f9ebb891db3420b615b59021d8bdbde6247819b3acdafe6147e6854'),
    }
    r4_render_pair = (112716, '08f0e9604185886945ec1624ec86598e20ff14bc8e957afbd79c00ab4a377b43',
                      110272, 'ab3e9297e074317c2827cf4a1916683f2369b8ead57404e32d95ce5f0f1faef2')
    r4_settings = (43821, 'd4b911b764da4d04ab2a196e9e4bdbc3afb2ce06ba9fe5a4cf7cdbb2dd161c44')
    r4_dialogue = (6325, 'eabbcf37a5a40a4759e15a9d2b6b58c9bfa7e721bf37f748d5386602da6fb79e')
    render_pair = tuple(value for role in ('editing-python', 'subtitle-python')
                        for value in (new_rows[role]['bytes'], new_rows[role]['sha256']))
    r4 = (new_rows.keys() == old_rows.keys() | {R4_ADDED_ROLE}
          and all((new_rows[role]['bytes'], new_rows[role]['sha256']) == pin for role, pin in r4_new_pins.items())
          and all((old_rows[role]['bytes'], old_rows[role]['sha256']) == pin for role, pin in r4_old_pins.items())
          and render_pair == r4_render_pair
          and (new_rows['settings-python']['bytes'], new_rows['settings-python']['sha256']) == r4_settings
          and (new_rows['dialogue-plan-python']['bytes'], new_rows['dialogue-plan-python']['sha256']) == r4_dialogue)
    need(len(old_rows) == len(old['implementation']['files']) and len(new_rows) == len(b['implementation']['files'])
         and (old_rows.keys() == new_rows.keys() or r4), UNKNOWN)
    # This admission is limited to the inspected Build86 pre-worker failure.
    # A different old import graph cannot inherit its pre-dispatch conclusion.
    old_identity = ingest.identity({'schemaVersion': 1, 'files': [
        {'role': role, 'sha256': old_rows[role]['sha256']} for role in sorted(old_rows)]})['sha256']
    need(len(old_rows) == 137 and old_identity == old['implementation']['sha256'] ==
         '40da41397ef08b1a991ac805318d668579d0554a7d994bb5c03eb1e39c9de0a8', UNKNOWN)
    # Historical declarations must agree across all original layers; they are
    # never current executable evidence. validate() checks current physical pins.
    need(values['worker']['runtime'] == old['runtime']
         and values['worker']['implementation'] == old['implementation'], UNKNOWN)
    need(old['runtime'].keys() == b['runtime'].keys() == {'ffmpeg', 'ffprobe', 'bundledPython'}, UNKNOWN)
    need(old['runtime']['bundledPython'] == b['runtime']['bundledPython'], UNKNOWN)
    for key, role in (('ffmpeg', 'ffmpeg'), ('ffprobe', 'ffprobe'), ('bundledPython', 'bundled-python')):
        for runtime, rows in ((old['runtime'], old_rows), (b['runtime'], new_rows)):
            need(runtime[key] == {k: rows[role][k] for k in ('path', 'bytes', 'sha256')}, UNKNOWN)
    # Keep the accepted Build89 successor and bind this PRD successor exactly.
    # An arbitrary render/subtitle change cannot inherit the old pre-worker proof.
    need(render_pair in (
        (105494, 'a2fd1fcaeb79b8bdd97320713d095bb0554e8d508b7b69b783a2341d8ec08b73',
         101798, '3b6f3347665cf84f489def4cb1a2ddfcc94855831fdd7c11af774a973ae8cd6e'),
        (105676, 'deb1fa1e7686ec763163c5de88f73fd275802dff8249e69f8762426cc2294f56', 101808, 'e256d328fbef89f9343f5c58bd018c42ce2d12d507d6ae614e3af273a4b30089'),
        (105676, 'deb1fa1e7686ec763163c5de88f73fd275802dff8249e69f8762426cc2294f56', 103990, '10dc54e73a15b3482780e03e9072c08ff6ab8cc47079e875298224c29e0f8c45')) or r4, UNKNOWN)
    need((old_rows['subtitle-python']['bytes'], old_rows['subtitle-python']['sha256']) ==
         (101798, '3b6f3347665cf84f489def4cb1a2ddfcc94855831fdd7c11af774a973ae8cd6e'), UNKNOWN)
    # Only these exact historical -> reviewed successor tuples can cross this boundary.
    # Editing/settings are bound render dependencies, never an old media result;
    # the original PREPARED/failed-before-READY proof below remains mandatory.
    # This preserves the protocol guard; it does not resume any abandoned business task.
    for role, old_size, old_sha, new_size, new_sha in (
        ('ffmpeg', 9457376, '5640ae6fc6f18dc95a871962e6c6c393daefa1fd83dbb42ab14a3248e4e3cafd',
         11727536, '00a5a0329d4e014b403fcaaa7404e48af0bd436e966ba3041a1359a2c21bde04'),
        ('ffprobe', 9249216, 'b6b159c07ffa6357d2d99c3f62c864c36a6395a5fe221657f9eba9b4af321311',
         11519328, '61c38f568b7b9a57cda2d0b0d2313ede60bab858d6cdc83c813e6dba2bcc8cc8'),
        ('editing-python', 103337, '63767ac3845df061a6d8f9523cfbfb1c687a6baebd5e203e4e6e94108246b0a9',
         105494, 'a2fd1fcaeb79b8bdd97320713d095bb0554e8d508b7b69b783a2341d8ec08b73'),
        ('settings-python', 36005, '949566ca650a69e0e96e2e3de4f9e8be9e6c624de32f3a76723d2d1b8f7c6030',
         36635, 'ab9559247364efc9af91e5d994646ddabfb62642f33b0e13eeeb39ddd5777b50')):
        if role == 'editing-python':
            new_size, new_sha = render_pair[:2]
        if role == 'settings-python' and render_pair[-2:] == (103990, '10dc54e73a15b3482780e03e9072c08ff6ab8cc47079e875298224c29e0f8c45'):
            new_size, new_sha = 37909, '9c0bb04a9cd95d1999b6032ba40a6981f9050f50f04fe2663cfe1b2392884a4c'
        if role == 'settings-python' and r4:
            new_size, new_sha = r4_settings
        need((old_rows[role]['bytes'], old_rows[role]['sha256']) == (old_size, old_sha)
             and (new_rows[role]['bytes'], new_rows[role]['sha256']) == (new_size, new_sha), UNKNOWN)
    for role, size, digest in (
        ('writer-control-python', 42478, 'e5768a9eb28a3066f9ad95604bf5c73fe83fec5bd710646f156d20a8cace6291'),
        ('ingest-python', 69311, '4d1d077f3ab18bd80eac7404a3800dae16b4bd3b8d5b6c855ab967669b3696c0')):
        need((old_rows[role]['bytes'], old_rows[role]['sha256']) == (size, digest), UNKNOWN)
    need((old_rows['dialogue-plan-python']['bytes'], old_rows['dialogue-plan-python']['sha256']) ==
         (4803, 'da2260d9d39a27441e2545da88e80d5dd02cd43ce78b3e464c93aee9e136ff2e'), UNKNOWN)
    need((new_rows['dialogue-plan-python']['bytes'], new_rows['dialogue-plan-python']['sha256']) in (
        (4803, 'da2260d9d39a27441e2545da88e80d5dd02cd43ce78b3e464c93aee9e136ff2e'),
        (6144, '00f9029f842233c615bd094c10235042e90d54dc5951360a22c874003bc76f6d'),
        (6371, 'ea6b54334c17e5856654bc0eee4e68afdea63a26b8f726396fe41bcd805a4987')) or r4, UNKNOWN)
    need(all(old_rows[k] == new_rows[k] for k in old_rows
             if k not in ('writer-control-python', 'ingest-python', 'ffmpeg', 'ffprobe',
                          'editing-python', 'settings-python', 'subtitle-python', 'dialogue-plan-python')
             and not (r4 and k in r4_old_pins)), UNKNOWN)
    need(all(old_rows[k]['path'] == new_rows[k]['path'] for k in old_rows), UNKNOWN)
    prepared = values['prepared']; launch = values['launch']; process = values['process']; outcome = values['outcome']; failure = values['stdout']
    need(prepared == {'protocolVersion': 1, 'bindingSha256': old_digest, 'binding': old, 'workerExecution': values['worker']['execution']}, UNKNOWN)
    need(launch == {'schemaVersion': 1, 'protocolVersion': 1, 'action': 'launch', 'binding': old,
                    'execution': launch['execution'], 'readySha256': None}, UNKNOWN)
    need(failure == {'protocolVersion': 1, 'status': 'WRITER_CONTROL_FAILED', 'requestSha256': files['launch']['sha256'],
                     'code': INVALID, 'retryable': False, 'scratchDisposition': 'RETAINED_NOT_PROVEN', 'failureType': 'ValueError'}, UNKNOWN)
    need(process['argv'] == [old['runtime']['bundledPython']['path'], '-I', '-B', old_rows['draw-python']['path'],
         'writer-control', '--request', files['launch']['path'], '--request-sha256', files['launch']['sha256'], '--ready-fd', '3'], UNKNOWN)
    need(process['exitCode'] == outcome['exitCode'] == 2 and process['signal'] is None and outcome['signal'] is None
         and process['error'] == outcome['error'] == INVALID and process['ready']['completed'] is False
         and outcome['readyAccepted'] is False and outcome['cleanupEligible'] is False
         and outcome['bindingSha256'] == old_digest and outcome['protocolVersion'] == 1
         and process['requestSha256'] == files['worker']['sha256'] and process['stdoutBytes'] == files['stdout']['bytes']
         and process['processControl'] == outcome['processControl']
         and process['processControl']['directChildReaped'] is True and process['processControl']['closeObserved'] is True, UNKNOWN)
    wc = process['writerControl']
    need(wc['recordId'] == previous['recordId'] and wc['bindingSha256'] == old_digest
         and wc['readySha256'] is None and wc['cleanupEligible'] is False, UNKNOWN)
    need(b['worker']['request']['path'] == str(root / 'ingest-continuation-request.json'), UNKNOWN)
    successor = ingest.strict_json(Path(b['worker']['request']['path']).read_bytes())
    need(read_leaf(ctx, 'continuation-request.json')[0] == request, UNKNOWN)
    need({k: v for k, v in values['worker'].items() if k not in ('runtime', 'implementation', 'execution')} ==
         {k: v for k, v in successor.items() if k not in ('runtime', 'implementation', 'execution')}, UNKNOWN)
    need(read_leaf(ctx, 'state.json')[0] == {'protocolVersion': 1, 'bindingSha256': old_digest, 'phase': 'PREPARED'}, UNKNOWN)
    need(set(os.listdir(ctx['control'])) == {'writer.lock', 'state.json', 'launch-request.json', 'continuation-request.json'}, UNKNOWN)
    need(set(os.listdir(record)) == {'prepared.json', 'outcome.json'}, UNKNOWN)
    recheck(ctx)
    # This first durable write consumes the only continuation, even if a later
    # write or the READY acknowledgement is lost. It is not cleanup eligibility.
    write_leaf(ctx, 'unknown.json', {'protocolVersion': 1, 'bindingSha256': old_digest,
               'reason': 'CONTINUATION_CONSUMED', 'successorBindingSha256': ctx['bindingSha256'], 'historySha256': hashlib.sha256(encode(previous)).hexdigest()})
    ctx['continuation'] = True
    write_leaf(ctx, 'state.json', {'protocolVersion': 1, 'bindingSha256': ctx['bindingSha256'], 'phase': 'PREPARED'})

def main(argv, started):
    global ACTIVE, AUDIT_INSTALLED
    parser = argparse.ArgumentParser(allow_abbrev=False)
    parser.add_argument('--request', required=True); parser.add_argument('--request-sha256', required=True)
    parser.add_argument('--ready-fd', type=int)
    args = parser.parse_args(argv); ran_worker = False; request_sha = None
    try:
        need(sys.version_info[:2] == (3, 9) and sys.flags.isolated and sys.dont_write_bytecode)
        ingest.digest(args.request_sha256)
        path = ingest.physical(args.request); need(path.stat().st_size <= ARTIFACT_LIMIT)
        ref = ingest.hash_file(path, {'deadline': started + 120}, 'writer-bootstrap')
        request_sha = ref['sha256']; need(request_sha == args.request_sha256)
        raw = path.read_bytes(); need(hashlib.sha256(raw).hexdigest() == request_sha)
        request = ingest.strict_json(raw); execution = request['execution']
        need(len(raw) <= (ARTIFACT_LIMIT if request.get('action') == 'confirm-artifacts' else 1048576))
        ingest.exact(execution, 'budgetMs remainingTimeoutMs')
        ingest.integer(execution['budgetMs'], 1, 2700000); ingest.integer(execution['remainingTimeoutMs'], 1, execution['budgetMs'])
        budget = {'started': started, 'deadline': started + execution['remainingTimeoutMs']/1000,
                  'budgetMs': execution['budgetMs'], 'receivedRemainingTimeoutMs': execution['remainingTimeoutMs']}
        b = validate(request, budget)
        with opened(b, budget) as ctx:
            if request['action'] == 'confirm-artifacts':
                need(args.ready_fd is None)
                result = confirm_artifacts(ctx, request, request_sha)
                print(encode(result).decode('utf8')); return 0
            if request['action'] == 'claim':
                need(args.ready_fd is None)
                result = claim_cleanup(ctx, request['readySha256'])
                print(encode(result).decode('utf8')); return 0
            if request['action'] == 'continue-prepared':
                need(path == Path(b['runRoot']) / '.writer-control/continuation-request.json', UNKNOWN)
                continue_prepared(ctx, request)
            marker, _ = read_leaf(ctx, 'state.json')
            need(leaf_name(ctx, 'unknown.json') not in os.listdir(ctx['control']), UNKNOWN)
            need(marker == {'protocolVersion': VERSION, 'bindingSha256': ctx['bindingSha256'], 'phase': 'PREPARED'}, UNKNOWN)
            ready(ctx, args.ready_fd)
            ACTIVE = ctx
            if not AUDIT_INSTALLED:
                sys.addaudithook(audit); AUDIT_INSTALLED = True
            primary = None; secondary = None
            try:
                ingest.checkpoint(budget, 'writer-dispatch')
                # In-process dispatch keeps the same FD through Python/Pillow writes.
                sys.argv = [str(Path(__file__).with_name('draw.py')), b['worker']['kind'], '--request', b['worker']['request']['path']]
                ran_worker = True
                runpy.run_path(sys.argv[0], run_name='__main__')
            except BaseException as error:
                if not (isinstance(error, SystemExit) and (error.code is None
                        or type(error.code) in (int, bool) and error.code == 0)):
                    primary = error
            finally:
                try:
                    phase, _ = read_leaf(ctx, 'state.json')
                    if phase.get('phase') == 'READY' and leaf_name(ctx, 'unknown.json') not in os.listdir(ctx['control']):
                        write_leaf(ctx, 'terminal.json', {'protocolVersion': VERSION, 'bindingSha256': ctx['bindingSha256'],
                            'primaryType': type(primary).__name__ if primary else None,
                            'primaryExitCode': primary.code if isinstance(primary, SystemExit) and type(primary.code) is int else None,
                            'scratchDisposition': 'REQUIRES_SEPARATE_EXCLUSIVE_CLAIM'})
                        state(ctx, 'TERMINAL')
                    else:
                        state(ctx, 'UNKNOWN', {'reason': 'SPAWN_OR_INHERITANCE_UNPROVEN'})
                except BaseException as error:
                    secondary = error
                ACTIVE = None
            if primary is not None:
                if secondary is not None:
                    primary.writerControlSecondary = type(secondary).__name__
                raise primary
            if secondary is not None:
                raise secondary
            return 0
    except BaseException as error:
        if ran_worker:
            raise
        code = str(error).split(':', 1)[0]
        if code not in (INVALID, UNKNOWN, BUSY, 'RENDER_TIMEOUT'):
            code = INVALID
        print(encode({'protocolVersion': 2 if type(locals().get('request')) is dict and request.get('action') == 'confirm-artifacts' else VERSION, 'status': 'WRITER_CONTROL_FAILED',
                      'requestSha256': request_sha, 'code': code, 'retryable': False,
                      'scratchDisposition': 'RETAINED_NOT_PROVEN', 'failureType': type(error).__name__}).decode('utf8'))
        return 2

