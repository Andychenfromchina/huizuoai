"""Internal ED03 worker. Host owns authorization; all effects stay in its cache."""
import ctypes
import errno
import hashlib
import json
import os
import re
import stat
import struct
import sys
import time
import uuid
from fractions import Fraction
from pathlib import Path
from media_resource_paths import media_resource

SAFE = 2 ** 53 - 1
# RIFF32 chunk capacity minus the existing64KiB header allowance; PCM is streamed/mapped.
PCM_LIMIT = 0xffff0000
# HLG/PQ is converted in the ingest graph before any SDR editing.
HDR_FILTER = ('zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,'
              'tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p')
# The pinned MOV demuxer defaults disable external references and absolute aliases.
# MOV-only options cannot be passed to Matroska inputs.
INPUT_OPTIONS = ['-format_whitelist', 'mov,matroska,webm']
# Frozen Pillow 11.3.0 CP39 product-code closure; system libraries are OS/ABI inputs.
PILLOW_LEAVES = ('.dylibs/libXau.6.dylib', '.dylibs/libavif.16.3.0.dylib', '.dylibs/libbrotlicommon.1.1.0.dylib', '.dylibs/libbrotlidec.1.1.0.dylib', '.dylibs/libfreetype.6.dylib', '.dylibs/libharfbuzz.0.dylib', '.dylibs/libjpeg.62.4.0.dylib', '.dylibs/liblcms2.2.dylib', '.dylibs/liblzma.5.dylib', '.dylibs/libopenjp2.2.5.3.dylib', '.dylibs/libpng16.16.dylib', '.dylibs/libsharpyuv.0.dylib', '.dylibs/libtiff.6.dylib', '.dylibs/libwebp.7.dylib', '.dylibs/libwebpdemux.2.dylib', '.dylibs/libwebpmux.3.dylib', '.dylibs/libxcb.1.1.0.dylib', '.dylibs/libz.1.3.1.zlib-ng.dylib', 'AvifImagePlugin.py', 'BdfFontFile.py', 'BlpImagePlugin.py', 'BmpImagePlugin.py', 'BufrStubImagePlugin.py', 'ContainerIO.py', 'CurImagePlugin.py', 'DcxImagePlugin.py', 'DdsImagePlugin.py', 'EpsImagePlugin.py', 'ExifTags.py', 'FitsImagePlugin.py', 'FliImagePlugin.py', 'FontFile.py', 'FpxImagePlugin.py', 'FtexImagePlugin.py', 'GbrImagePlugin.py', 'GdImageFile.py', 'GifImagePlugin.py', 'GimpGradientFile.py', 'GimpPaletteFile.py', 'GribStubImagePlugin.py', 'Hdf5StubImagePlugin.py', 'IcnsImagePlugin.py', 'IcoImagePlugin.py', 'ImImagePlugin.py', 'Image.py', 'ImageChops.py', 'ImageCms.py', 'ImageColor.py', 'ImageDraw.py', 'ImageDraw2.py', 'ImageEnhance.py', 'ImageFile.py', 'ImageFilter.py', 'ImageFont.py', 'ImageGrab.py', 'ImageMath.py', 'ImageMode.py', 'ImageMorph.py', 'ImageOps.py', 'ImagePalette.py', 'ImagePath.py', 'ImageQt.py', 'ImageSequence.py', 'ImageShow.py', 'ImageStat.py', 'ImageTk.py', 'ImageTransform.py', 'ImageWin.py', 'ImtImagePlugin.py', 'IptcImagePlugin.py', 'Jpeg2KImagePlugin.py', 'JpegImagePlugin.py', 'JpegPresets.py', 'McIdasImagePlugin.py', 'MicImagePlugin.py', 'MpegImagePlugin.py', 'MpoImagePlugin.py', 'MspImagePlugin.py', 'PSDraw.py', 'PaletteFile.py', 'PalmImagePlugin.py', 'PcdImagePlugin.py', 'PcfFontFile.py', 'PcxImagePlugin.py', 'PdfImagePlugin.py', 'PdfParser.py', 'PixarImagePlugin.py', 'PngImagePlugin.py', 'PpmImagePlugin.py', 'PsdImagePlugin.py', 'QoiImagePlugin.py', 'SgiImagePlugin.py', 'SpiderImagePlugin.py', 'SunImagePlugin.py', 'TarIO.py', 'TgaImagePlugin.py', 'TiffImagePlugin.py', 'TiffTags.py', 'WalImageFile.py', 'WebPImagePlugin.py', 'WmfImagePlugin.py', 'XVThumbImagePlugin.py', 'XbmImagePlugin.py', 'XpmImagePlugin.py', '__init__.py', '__main__.py', '_avif.cpython-39-darwin.so', '_binary.py', '_deprecate.py', '_imaging.cpython-39-darwin.so', '_imagingcms.cpython-39-darwin.so', '_imagingft.cpython-39-darwin.so', '_imagingmath.cpython-39-darwin.so', '_imagingmorph.cpython-39-darwin.so', '_imagingtk.cpython-39-darwin.so', '_tkinter_finder.py', '_typing.py', '_util.py', '_version.py', '_webp.cpython-39-darwin.so', 'features.py', 'report.py')
CONTRACT = 'EDIT_INGEST_CONTRACT_INVALID'
CLOCK = 'EDIT_INGEST_CLOCK_INVALID'
CACHE = 'EDIT_INGEST_CACHE_INVALID'
COPY = 'EDIT_INGEST_AUDIO_COPY_UNSUPPORTED'
POLICY = {
    'schemaVersion': 1, 'maxSourceDurationSeconds': 9007199254740991, 'maxSourceFrames': 9007199254740991,
    'maxWorkingFrames': 9007199254740991, 'maxNativeDecodedAudioBytes': PCM_LIMIT,
    'analysisSampleRate': 16000, 'maxTargetFps': 120,
    'fpsChoice': 'vfr-measured-nominal-or-average-rational',
    'cfrPolicy': 'preserve-exact-proven-rational', 'cfrToleranceMicroseconds': 1000,
    'maxAvDurationDifferenceMicroseconds': 20100,
    'geometryPolicy': 'normalize-measured-orthogonal-rotation-and-sar',
    'originPolicy': 'common-timeline-native-pcm-preserved', 'hdrPolicy': 'hlg-pq-to-sdr-bt709',
    'colorPolicy': 'preserve-verified-tags-or-unspecified', 'videoEncoder': 'libopenh264',
    'deliveryVideoBitrate': 8000000, 'mezzanineVideoBitrate': 16000000,
    'pixelFormat': 'yuv420p', 'container': 'mp4', 'audioPolicy': 'copy',
}
CODES = {CONTRACT, CLOCK, CACHE, COPY, 'EDIT_INGEST_AUDIO_REQUIRED',
         'EDIT_INGEST_FRAME_RATE_INVALID', 'EDIT_INGEST_WORKER_FAILED',
         'EDIT_HDR_SOURCE_UNSUPPORTED', 'EDIT_SOURCE_TRACK_UNAVAILABLE', 'EDIT_DURATION_OR_FRAME_LIMIT',
         'EDIT_AUDIO_RESOURCE_LIMIT', 'EDIT_DISK_SPACE_LOW', 'RENDER_TIMEOUT'}
FORBIDDEN = {'path', 'cacheRoot', 'outputRoot', 'mtime', 'mtimeMs', 'ctime', 'ctimeMs',
             'cacheHit', 'cacheDisposition', 'pid', 'deadline', 'remainingTimeoutMs',
             'elapsedMs', 'requestId'}


def require(ok, code=CONTRACT, field=None, expected=None):
    if not ok:
        error = ValueError(code)
        error.field, error.expected = field, expected
        raise error


def clock_facts(probe, video, audio):
    def scalar(value):
        if type(value) is int and abs(value) <= SAFE:
            return value
        if type(value) is str and re.fullmatch(r'-?[0-9]{1,18}(?:\.[0-9]{1,18}|/[0-9]{1,18})?', value):
            return value
        return None
    return {key: scalar(value) for key, value in {
        'containerStartTime': probe.get('format', {}).get('start_time'),
        'videoStartTime': video.get('start_time'), 'videoStartPts': video.get('start_pts'),
        'videoTimeBase': video.get('time_base'), 'audioStartTime': audio.get('start_time'),
        'audioStartPts': audio.get('start_pts'), 'audioTimeBase': audio.get('time_base'),
    }.items()}


def exact(value, keys):
    require(type(value) is dict and set(value) == set(keys.split()))


def integer(value, minimum=0, maximum=SAFE):
    require(type(value) is int and minimum <= value <= maximum)
    return value


def digest(value):
    require(type(value) is str and re.fullmatch('[a-f0-9]{64}', value) is not None)
    return value


def canonical(value):
    def check(v):
        if v is None or type(v) is bool:
            return
        if type(v) is int:
            integer(v, -SAFE)
        elif type(v) is str:
            require(re.fullmatch(r'[\x20-\x7e]*', v) is not None)
        elif type(v) is list:
            for child in v:
                check(child)
        else:
            require(type(v) is dict)
            for key, child in v.items():
                require(type(key) is str and re.fullmatch('[A-Za-z][A-Za-z0-9]*', key)
                        and key not in FORBIDDEN)
                check(child)
    check(value)
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode('utf8')


def identity(value):
    raw = canonical(value)
    return {'utf8': raw.decode('utf8'), 'sha256': hashlib.sha256(raw).hexdigest()}


def strict_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result)
            result[key] = value
        return result
    def number(text):
        require(text != '-0')
        return int(text)
    def bad_constant(_):
        raise ValueError(CONTRACT)
    return json.loads(raw.decode('utf8'), object_pairs_hook=pairs, parse_int=number,
                      parse_constant=bad_constant)


def fraction(value):
    require(value >= 0)
    integer(value.numerator)
    integer(value.denominator, 1)
    return {'numerator': value.numerator, 'denominator': value.denominator}


def rational(text, code=CLOCK, zero=False):
    try:
        require(type(text) is str and len(text) <= 64 and
                re.fullmatch(r'[0-9]+(?:/[0-9]+|\.[0-9]+)?', text), code)
        value = Fraction(text)
        require(value >= 0 if zero else value > 0, code)
        require(value.numerator <= SAFE and value.denominator <= SAFE, code)
        return value
    except (ValueError, ZeroDivisionError):
        raise ValueError(code)


def signed_time(value, field):
    try:
        require(type(value) is str and re.fullmatch(r'-?[0-9]{1,18}(?:\.[0-9]{1,18})?', value), CLOCK)
        result = Fraction(value)
        require(abs(result.numerator) <= SAFE and result.denominator <= SAFE, CLOCK)
        return result
    except (ValueError, TypeError, ZeroDivisionError):
        require(False, CLOCK, field, 'Known finite presentation timestamp.')


def stream_origin(stream, name):
    start = signed_time(stream.get('start_time'), name + '.start_time')
    pts = stream.get('start_pts')
    require(type(pts) is int and -SAFE <= pts <= SAFE, CLOCK, name + '.start_pts',
            'Known integer presentation timestamp.')
    try:
        timebase = rational(stream.get('time_base'))
    except (ValueError, TypeError):
        require(False, CLOCK, name + '.time_base', 'Known positive rational time base.')
    require(abs(pts * timebase - start) <= Fraction(1, 1000000), CLOCK, name + '.start_pts',
            'Stream start PTS and time base agree with the reported start time.')
    return {name + 'Start': str(start), name + 'StartPts': pts, name + 'TimeBase': str(timebase)}


def ceil_fraction(value):
    return -(-value.numerator // value.denominator)


def timeline_plan(media, target, force=False):
    facts = media['origins']
    if (not force and abs(media['duration'] - Fraction(media['samples'], media['sampleRate'])) <= Fraction(201, 10000)
            and not any(Fraction(facts[k]) for k in ('containerStart', 'videoStart', 'audioStart', 'videoFirst', 'audioFirst'))):
        return None
    video = Fraction(facts['videoFirst'])
    audio = video if media['samples'] == 0 else Fraction(facts['audioFirst'])
    prefix = max(0, ceil_fraction((video - audio) * target))
    origin = video - Fraction(prefix, 1) / target
    # Quantize only the placement to the nearest native sample; never retime,
    # trim or resample the original decoded PCM. All original samples remain.
    offset = (audio - origin) * media['sampleRate']
    audio_prefix = (2 * offset.numerator + offset.denominator) // (2 * offset.denominator)
    base_frames = ceil_fraction(media['duration'] * target) + prefix
    frames = max(base_frames, ceil_fraction(Fraction(audio_prefix + media['samples'], media['sampleRate']) * target))
    samples = Fraction(frames, 1) / target * media['sampleRate']
    total_samples = (2 * samples.numerator + samples.denominator) // (2 * samples.denominator)
    require(1 <= frames <= POLICY['maxWorkingFrames'] and Fraction(frames, 1) / target <= POLICY['maxSourceDurationSeconds'], 'EDIT_DURATION_OR_FRAME_LIMIT')
    require(total_samples * media['channels'] * media.get('sampleWidth', 2) <= PCM_LIMIT, 'EDIT_AUDIO_RESOURCE_LIMIT')
    require(total_samples >= audio_prefix + media['samples'], CLOCK)
    return {'policy': 'VIDEO_TIMELINE_SYNTHETIC_SILENCE' if media['samples'] == 0 else 'COMMON_TIMELINE_NATIVE_PCM_PRESERVED', 'sourceOrigins': facts,
            'commonOrigin': str(origin), 'videoPrefixFrames': prefix, 'videoBaseFrames': base_frames,
            'sourceCfr': media['cfr'], 'videoGridToleranceSeconds': str(Fraction(1, 1000) if media['cfr'] else 1 / target),
            'audioPlacementErrorSamples': str(Fraction(audio_prefix, 1) - offset),
            'videoSuffixFrames': frames - base_frames,
            'workingFrames': frames, 'audioPrefixSamples': audio_prefix,
            'audioSuffixSamples': total_samples - audio_prefix - media['samples'],
            'sourceSampleFrames': media['samples'], 'workingSampleFrames': total_samples}


def zero_chunks(count):
    while count:
        size = min(count, 65536)
        yield bytes(size)
        count -= size


def rate(text):
    try:
        value = rational(text, 'EDIT_INGEST_FRAME_RATE_INVALID')
        require(1 <= value <= 120, 'EDIT_INGEST_FRAME_RATE_INVALID')
        return value
    except ValueError:
        return None


def physical(path, directory=False):
    """No symlinks in any component, including the final component."""
    require(type(path) is str and path.startswith('/') and os.path.normpath(path) == path)
    require('\0' not in path)
    current = Path('/')
    for part in Path(path).parts[1:]:
        current = current / part
        info = current.lstat()
        require(not stat.S_ISLNK(info.st_mode))
        if current != Path(path) or directory:
            require(stat.S_ISDIR(info.st_mode))
    info = current.lstat()
    require(stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
    return current


def checkpoint(budget, stage):
    if time.monotonic() >= budget['deadline']:
        error = ValueError('RENDER_TIMEOUT')
        error.stage = stage
        raise error


def hash_file(path, budget, stage, *, allow_empty=False):
    path = physical(str(path))
    before = path.stat()
    checkpoint(budget, stage)
    fd = os.open(str(path), os.O_RDONLY | os.O_NOFOLLOW)
    h = hashlib.sha256()
    try:
        first = os.fstat(fd)
        require((before.st_dev, before.st_ino) == (first.st_dev, first.st_ino))
        while True:
            checkpoint(budget, stage)
            chunk = os.read(fd, 1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
        last = os.fstat(fd)
        after = path.lstat()
        fields = ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns')
        require(all(getattr(first, k) == getattr(last, k) == getattr(after, k) for k in fields))
    finally:
        os.close(fd)
    require(first.st_size > 0 or allow_empty)
    return {'path': str(path), 'bytes': first.st_size, 'sha256': h.hexdigest()}


def implementation_paths(runtime):
    """Concrete closure, never a caller-selected subset. Host freezes these roles."""
    root = Path(__file__).resolve().parent
    paths = {role: root / leaf for role, leaf in (
        ('draw-python', 'draw.py'), ('ingest-python', 'render_ingest.py'),
        ('settings-python', 'render_settings.py'), ('subtitle-python', 'render_subtitle_png.py'),
        ('font-resources-python', 'font_resources.py'),
        ('media-resources-python', 'media_resource_paths.py'),
        ('dialogue-plan-python', 'dialogue_plan.py'),
        ('writer-control-python', 'writer_control.py'), ('editing-python', 'render_editing.py'))}
    paths.update({role: media_resource(relative) for role, relative in (
        ('cover-wrapper-python', 'scripts/render_default_covers.py'),
        ('cover-renderer-python', 'assets/render_covers.py'),
        ('cover-profile-json', 'references/default-cover-style.json'),
        ('dependencies-json', 'references/portable-dependencies.json'))})
    paths.update({'ffmpeg': Path(runtime['ffmpeg']['path']),
                  'ffprobe': Path(runtime['ffprobe']['path']),
                  'bundled-python': Path(sys.executable).resolve(strict=True)})
    # Pillow imports plugins lazily. Seal all its Python/native leaves and bundled
    # dylibs, not only modules already present in sys.modules during preflight.
    vendor = (root / 'vendor' / 'PIL').resolve(strict=True)
    observed = set()
    for base, dirs, files in os.walk(str(vendor), followlinks=False):
        dirs[:] = sorted(d for d in dirs if d != '__pycache__')
        for name in dirs:
            physical(str(Path(base) / name), directory=True)
        for name in sorted(files):
            p = Path(base) / name
            if p.suffix not in ('.py', '.so', '.dylib'):
                continue
            physical(str(p))
            relative = p.relative_to(vendor).as_posix()
            observed.add(relative)
            paths['pillow-' + hashlib.sha256(relative.encode('utf8')).hexdigest()] = p
    require(observed == set(PILLOW_LEAVES))
    for name, module in list(sys.modules.items()):
        if name == 'PIL' or name.startswith('PIL.'):
            origin = getattr(module, '__file__', None)
            require(origin is not None and str(Path(origin).resolve(strict=True)) in set(map(str, paths.values())))
    for module_name, role in (('render_ingest', 'ingest-python'),
                              ('render_subtitle_png', 'subtitle-python'),
                              ('font_resources', 'font-resources-python'),
                              ('media_resource_paths', 'media-resources-python'),
                              ('dialogue_plan', 'dialogue-plan-python'),
                              ('writer_control', 'writer-control-python'),
                              ('render_editing', 'editing-python')):
        module = sys.modules.get(module_name)
        if module is not None:
            origin = getattr(module, '__file__', None)
            require(origin is not None and Path(origin).resolve(strict=True) == paths[role])
    return {role: str(path) for role, path in paths.items()}


def check_pins(request, budget):
    runtime = request['runtime']
    exact(runtime, 'ffmpeg ffprobe bundledPython')
    for ref in runtime.values():
        exact(ref, 'path bytes sha256')
        integer(ref['bytes'], 1)
        digest(ref['sha256'])
        require(hash_file(ref['path'], budget, 'runtime-hash') == ref)
    require(runtime['bundledPython']['path'] == str(Path(sys.executable).resolve(strict=True)))
    impl = request['implementation']
    exact(impl, 'sha256 files')
    digest(impl['sha256'])
    require(type(impl['files']) is list and 7 <= len(impl['files']) <= 1024)
    expected = implementation_paths(runtime)
    actual = {}
    for item in impl['files']:
        exact(item, 'role path bytes sha256')
        role = item['role']
        require(type(role) is str and re.fullmatch('[a-z][a-z0-9_.-]*', role) and role not in actual)
        require(role in expected and item['path'] == expected[role])
        integer(item['bytes'], 1)
        digest(item['sha256'])
        require(hash_file(item['path'], budget, 'implementation-hash') ==
                {k: item[k] for k in ('path', 'bytes', 'sha256')})
        actual[role] = item['sha256']
    require(set(actual) == set(expected))
    result = identity({'schemaVersion': 1, 'files': [
        {'role': role, 'sha256': actual[role]} for role in sorted(actual)]})
    require(result['sha256'] == impl['sha256'])
    for key, role in [('ffmpeg', 'ffmpeg'), ('ffprobe', 'ffprobe'), ('bundledPython', 'bundled-python')]:
        require(actual[role] == runtime[key]['sha256'])
    return result


def check_source(request, budget):
    ref = request['originalSource']
    exact(ref, 'kind path sha256')
    require(ref['kind'] == 'video')
    digest(ref['sha256'])
    pin = hash_file(ref['path'], budget, 'original-source-hash')
    require(pin['sha256'] == ref['sha256'])
    # This is current filesystem access, not Host member/session authorization.
    require(os.access(ref['path'], os.R_OK))
    return pin


def run(argv, stage, budget, diagnostics, consumer=None, limit=8 * 1024 * 1024):
    from render_subtitle_png import owned_media_process
    import subprocess
    commands = diagnostics.setdefault('commands', [])
    require(not any(c['process'].get('writerState') == 'UNKNOWN' for c in commands),
            'EDIT_INGEST_WORKER_FAILED')
    facts = {}
    record = {'stage': stage, 'argv': list(map(str, argv)), 'process': facts}
    commands.append(record)
    chunks = []
    count = 0
    h = hashlib.sha256()
    def consume(chunk):
        nonlocal count
        checkpoint(budget, stage)
        count += len(chunk)
        require(count <= limit, 'EDIT_AUDIO_RESOURCE_LIMIT' if consumer else CLOCK)
        h.update(chunk)
        if consumer:
            consumer(chunk)
        else:
            chunks.append(chunk)
    complete = False
    try:
        _, stderr = owned_media_process(record['argv'], budget, stage, facts, stream_stdout=consume)
        record['stderr'] = stderr.decode('utf8', errors='replace')
        field = 'encode.exitCode' if stage == 'ingest-encode' else 'pcm.exitCode' if stage.endswith('-native-pcm') else 'probe.exitCode'
        require(facts['exitCode'] == 0, 'EDIT_INGEST_WORKER_FAILED', field, 'Media command exits with code 0.')
        complete = True
    except subprocess.TimeoutExpired as error:
        raise ValueError('RENDER_TIMEOUT') from error
    finally:
        record['stdoutBytes'] = count
        record['stdoutSha256'] = h.hexdigest()
        record['stdoutComplete'] = complete
    return b''.join(chunks)


class ProbeFrames:
    """Stream pinned compact ffprobe numeric rows with bounded partial-row memory."""
    fields = ()
    code = CLOCK
    def __init__(self):
        self.buffer, self.count = b'', 0

    def feed(self, raw):
        lines = (self.buffer + raw).split(b'\n')
        self.buffer = lines.pop()
        require(len(self.buffer) <= 1024, self.code)
        for line in lines:
            require(len(line) <= 1024, self.code)
            if not line:
                continue
            frame = {}
            for part in filter(None, line.split(b'|')):
                pair = part.split(b'=')
                require(len(pair) == 2, self.code)
                key, value = pair
                require(key in self.fields and key not in frame, self.code)
                if value == b'N/A' and key in (b'duration', b'pkt_duration'):
                    frame[key] = None
                    continue
                require(re.fullmatch(rb'-?(0|[1-9][0-9]*)', value) is not None, self.code)
                frame[key] = integer(int(value), -SAFE)
            self.frame(frame)
            self.count += 1
            require(self.count <= SAFE, self.code)

    def finish(self):
        require(not self.buffer and self.count > 0, self.code)
        return self


class VideoFrameClock(ProbeFrames):
    fields = (b'best_effort_timestamp', b'duration', b'pkt_duration')
    def __init__(self, expected, timebase, rate, zero_origin=False):
        super().__init__()
        self.expected, self.timebase, self.rate = expected, timebase, rate
        self.zero_origin, self.cfr = zero_origin, True
        self.sha = hashlib.sha256(b'{"presentationTimestampTicks":[')

    def frame(self, frame):
        tick = frame.get(b'best_effort_timestamp')
        require(type(tick) is int and (self.expected is None or self.count < self.expected), CLOCK)
        if self.expected is None:
            require(self.count < POLICY['maxSourceFrames'], 'EDIT_DURATION_OR_FRAME_LIMIT')
        require(not self.count or tick > self.last, CLOCK, 'video.timestamps', 'Strictly increasing presentation timestamps.')
        if not self.count:
            self.first = tick
        elapsed = (tick - (0 if self.zero_origin else self.first)) * self.timebase
        if abs(elapsed - Fraction(self.count, 1) / self.rate) > Fraction(1, 1000):
            self.cfr = False
        self.sha.update(((',' if self.count else '') + str(tick)).encode('ascii'))
        self.last = tick
        self.tail = frame.get(b'duration')
        if self.tail is None:
            self.tail = frame.get(b'pkt_duration')

    def finish(self):
        super().finish()
        require(self.expected is None or self.count == self.expected, CLOCK)
        self.sha.update(b'],"schemaVersion":1,"timeBase":' + canonical(fraction(self.timebase)) + b'}')
        self.timestamps_sha256 = self.sha.hexdigest()
        return self


class AudioFrameClock(ProbeFrames):
    fields = (b'best_effort_timestamp', b'nb_samples')
    code = COPY
    def __init__(self, timebase, rate, channels, recovery_rate=None):
        super().__init__()
        self.timebase, self.rate, self.channels, self.samples = timebase, rate, channels, 0
        self.recovery_rate = recovery_rate
        self.minimum = self.maximum = self.max_step = self.previous = Fraction(0)
        self.repaired = False
        self.sha = hashlib.sha256(b'{"frames":[')

    def frame(self, frame):
        tick = integer(frame.get(b'best_effort_timestamp'), -SAFE)
        samples = integer(frame.get(b'nb_samples'), 1, 1048576)
        if not self.count:
            self.first = tick
        require(not self.count or tick > self.last, COPY, 'audio.time_base')
        offset = (tick - self.first) * self.timebase - Fraction(self.samples, self.rate)
        step = offset - self.previous
        if abs(offset) > max(Fraction(1, self.rate), self.timebase):
            # Only original AAC can enter the explicit bounded recovery class.
            # The working copy still has to pass the original strict inspector.
            require(self.recovery_rate is not None and abs(offset) <= min(Fraction(1, 100), Fraction(1, 2) / self.recovery_rate), COPY,
                    'audio.time_base', 'Continuous PCM or bounded AAC clock recovery; the working clock remains strict.')
            self.repaired = True
        self.minimum, self.maximum = min(self.minimum, offset), max(self.maximum, offset)
        self.max_step = max(self.max_step, abs(step))
        self.previous, self.last = offset, tick
        self.sha.update(((',' if self.count else '') + json.dumps([tick, samples], separators=(',', ':'))).encode('ascii'))
        self.samples += samples
        require(self.samples * self.channels * 2 <= PCM_LIMIT, 'EDIT_AUDIO_RESOURCE_LIMIT')

    def finish(self):
        super().finish()
        if self.repaired:
            require(self.max_step <= Fraction(1, 1000), COPY, 'audio.time_base')
        self.sha.update(b'],"schemaVersion":1,"timeBase":' + canonical(fraction(self.timebase)) + b'}')
        self.clock_repair = ({'policy': 'BOUNDED_AAC_CLOCK_TO_NATIVE_PCM_V1',
            'frameCount': self.count, 'firstPts': self.first, 'lastPts': self.last,
            'timeBase': fraction(self.timebase), 'sampleFrames': self.samples,
            'minOffsetSeconds': str(self.minimum), 'maxOffsetSeconds': str(self.maximum),
            'maxStepSeconds': str(self.max_step), 'timestampsSha256': self.sha.hexdigest()}
            if self.repaired else None)
        return self


PCM_FORMATS = {'pcm_s16le': (2, 1), 'pcm_s24le': (3, 1),
               'pcm_s32le': (4, 1), 'pcm_f32le': (4, 3)}

def source_pcm_codec(audio):
    """Retain the decoder's native sample precision, not a16-bit analysis view."""
    fmt = audio.get('sample_fmt', '').removesuffix('p')
    bits = int(audio.get('bits_per_raw_sample') or audio.get('bits_per_sample') or 0)
    if fmt == 's16':
        return 'pcm_s16le'
    if fmt == 's32':
        return 'pcm_s24le' if 0 < bits <= 24 else 'pcm_s32le'
    if fmt == 'flt':
        return 'pcm_f32le'
    raise ValueError(COPY)

def pcm_wave_header(output, rate, channels, frames, codec):
    width, tag = PCM_FORMATS[codec]
    size = frames * channels * width
    require(0 < size <= PCM_LIMIT, 'EDIT_AUDIO_RESOURCE_LIMIT')
    output.write(struct.pack('<4sI4s4sIHHIIHH4sI', b'RIFF', 36 + size + size % 2, b'WAVE',
        b'fmt ', 16, tag, channels, rate, rate * channels * width, channels * width, width * 8, b'data', size))
    return size

class NativePCMStream:
    """Bounded RIFF framing for the pinned WAV muxer; hash only native PCM data.

    CPython3.9 wave cannot consume pushed chunks or extensible multichannel WAV.
    No resampling, 16k analysis, temporary WAV, or full PCM buffering is used.
    """
    def __init__(self, rate, channels, on_pcm=None, codec="pcm_s16le"):
        self.rate, self.channels = rate, channels
        self.width, self.tag = PCM_FORMATS[codec]
        self.block = channels * self.width
        self.buffer = bytearray()
        self.state, self.chunk, self.length = 'riff', None, 0
        self.fmt = False
        self.header_bytes = 0
        self.count = 0
        self.sha = hashlib.sha256()
        self.data_length = None
        self.on_pcm = on_pcm

    def feed(self, raw):
        self.buffer.extend(raw)
        while self.buffer:
            if self.state == 'data':
                size = len(self.buffer)
                if self.data_length != 0xffffffff:
                    size = min(size, self.data_length - self.count)
                size -= size % self.block
                require(self.count + size <= PCM_LIMIT, 'EDIT_AUDIO_RESOURCE_LIMIT')
                if size:
                    part = bytes(self.buffer[:size])
                    self.sha.update(part)
                    if self.on_pcm is not None:
                        self.on_pcm(part)
                    self.count += size
                    del self.buffer[:size]
                require(len(self.buffer) < self.block, COPY)
                return
            needed = 12 if self.state == 'riff' else (8 if self.state == 'chunk' else self.length + self.length % 2)
            if len(self.buffer) < needed:
                return
            part = bytes(self.buffer[:needed])
            del self.buffer[:needed]
            self.header_bytes += needed
            require(self.header_bytes <= 65536, COPY)
            if self.state == 'riff':
                require(part[:4] == b'RIFF' and part[8:] == b'WAVE', COPY)
                self.state = 'chunk'
            elif self.state == 'chunk':
                self.chunk, self.length = part[:4], struct.unpack('<I', part[4:])[0]
                if self.chunk == b'data':
                    require(self.fmt and (self.length == 0xffffffff or 0 < self.length <= PCM_LIMIT), COPY)
                    self.data_length = self.length
                    self.state = 'data'
                else:
                    require(self.length <= 65536 - self.header_bytes, COPY)
                    self.state = 'payload'
                    if self.length == 0:
                        self.state = 'chunk'
            else:
                if self.chunk == b'fmt ':
                    require(not self.fmt and self.length >= 16, COPY)
                    tag, channels, rate, byte_rate, block, bits = struct.unpack('<HHIIHH', part[:16])
                    require((channels, rate, byte_rate, block, bits) ==
                            (self.channels, self.rate, self.rate * self.block, self.block, self.width * 8), COPY)
                    if tag == 0xfffe:
                        require(self.length >= 40 and struct.unpack('<H', part[16:18])[0] >= 22
                                and struct.unpack('<H', part[18:20])[0] == self.width * 8
                                and part[24:40] == struct.pack('<I', self.tag) + bytes.fromhex('00001000800000aa00389b71'), COPY)
                    else:
                        require(tag == self.tag, COPY)
                    self.fmt = True
                self.state = 'chunk'

    def finish(self):
        # RIFF aligns odd PCM24 mono payloads with one zero byte; it is not a sample.
        require(self.state == 'data' and (not self.buffer or self.count % 2 == 1 and self.buffer == b'\0')
                and self.count > 0 and self.count % self.block == 0
                and (self.data_length == 0xffffffff or self.count == self.data_length), COPY)


def geometry_size(g):
    sar = Fraction(g['sampleAspectRatio']['numerator'], g['sampleAspectRatio']['denominator'])
    display_width, display_height = g['width'] * sar, Fraction(g['height'])
    factor = min(Fraction(1), Fraction(4096) / display_width, Fraction(4096) / display_height)
    scaled_width = 2 * int(display_width * factor / 2 + Fraction(1, 2))
    scaled_height = 2 * int(display_height * factor / 2 + Fraction(1, 2))
    require(2 <= scaled_width <= 4096 and 2 <= scaled_height <= 4096, CLOCK, 'video.geometry')
    return ((scaled_height, scaled_width) if g['rotationDegrees'] % 180 else (scaled_width, scaled_height)), scaled_width, scaled_height


def geometry_filter(params):
    g = params.get('sourceGeometry')
    if not g:
        return ''
    _, width, height = geometry_size(g)
    return 'scale={}:{}:reset_sar=1'.format(width, height) + {0: '', 90: ',transpose=cclock', 180: ',hflip,vflip', 270: ',transpose=clock'}[g['rotationDegrees']]


def measured_geometry(video):
    """Resolve measured geometry before selecting the ordinary working-copy path."""
    side = video.get('side_data_list', [])
    matrices = [x for x in side if type(x) is dict and x.get('side_data_type') == 'Display Matrix'] if type(side) is list else []
    def check(ok, reason):
        if ok:
            return
        facts = {'reason': reason}
        for key, value in {'width': video.get('width'), 'height': video.get('height'),
                           'matrixCount': len(matrices), 'rotation': matrices[0].get('rotation') if matrices else None}.items():
            if type(value) is int and abs(value) <= 2147483647:
                facts[key] = value
        for key, value in {'sar': video.get('sample_aspect_ratio'), 'dar': video.get('display_aspect_ratio')}.items():
            if value is None or type(value) is str and re.fullmatch(r'[0-9]{1,10}:[0-9]{1,10}', value):
                facts[key] = value
        error = ValueError(CLOCK)
        error.field = 'video.geometry'
        error.expected = 'Valid dimensions, positive SAR or matching DAR, and one consistent orthogonal geometry matrix.'
        error.geometryFacts = facts
        raise error
    width, height = video.get('width'), video.get('height')
    check(all(type(v) is int and 1 <= v <= 2147483647 for v in [width, height]), 'dimensions')
    raw = video.get('sample_aspect_ratio')
    dar = video.get('display_aspect_ratio')
    ratio_pattern = r'[1-9][0-9]{0,9}:[1-9][0-9]{0,9}'
    has_dar = 'display_aspect_ratio' in video and dar not in ('N/A', '0:1')
    check(not has_dar or isinstance(dar, str) and re.fullmatch(ratio_pattern, dar), 'display_aspect_ratio')
    display_ratio = Fraction(dar.replace(':', '/')) if has_dar else None
    canonicalize_unknown = 'sample_aspect_ratio' in video and raw in (None, '0:0')
    if isinstance(raw, str) and re.fullmatch(ratio_pattern, raw):
        sar = Fraction(raw.replace(':', '/'))
        check(not has_dar or sar * Fraction(width, height) == display_ratio, 'display_aspect_ratio')
    else:
        check('sample_aspect_ratio' not in video or raw in ('N/A', '0:1') or canonicalize_unknown and has_dar, 'sample_aspect_ratio')
        sar = Fraction(1)
        if has_dar:
            sar = display_ratio * Fraction(height, width)
            try:
                fraction(sar)
            except ValueError:
                check(False, 'display_aspect_ratio')
    check(type(side) is list and all(type(x) is dict for x in side) and len(matrices) <= 1, 'matrix_count')
    rotation = 0
    if matrices:
        m = matrices[0]
        check(type(m.get('displaymatrix')) is str and len(m['displaymatrix']) <= 512, 'matrix_format')
        rows = [re.fullmatch(r'[0-9a-fA-F]{8}:\s+(-?[0-9]{1,10})\s+(-?[0-9]{1,10})\s+(-?[0-9]{1,10})\s*', row) for row in m['displaymatrix'].strip().split('\n')]
        check(len(rows) == 3 and all(rows), 'matrix_format')
        values = [int(x) for row in rows for x in row.groups()]
        turns = [[65536,0,0,0,65536,0,0,0,1073741824], [0,-65536,0,65536,0,0,0,0,1073741824], [-65536,0,0,0,-65536,0,0,0,1073741824], [0,65536,0,-65536,0,0,0,0,1073741824]]
        # A canonical canvas translation changes its location, not its aperture.
        # Keep the exact orthogonal basis, affine denominator and angle checks.
        def same_canvas(turn):
            if any(values[i] != turn[i] for i in (0, 1, 2, 3, 4, 5, 8)):
                return False
            xs = (0, turn[0] * width, turn[3] * height, turn[0] * width + turn[3] * height)
            ys = (0, turn[1] * width, turn[4] * height, turn[1] * width + turn[4] * height)
            return values[6:8] in ([0, 0], [-min(xs), -min(ys)])
        matches = [i for i, turn in enumerate(turns) if same_canvas(turn)]
        check(len(matches) == 1 and type(m.get('rotation')) is int and abs(m['rotation']) <= 2147483647, 'matrix_rotation')
        rotation = matches[0] * 90
        check(m['rotation'] % 360 == rotation, 'matrix_rotation')
    if not matrices and not canonicalize_unknown and sar == 1 and width % 2 == 0 and height % 2 == 0 and max(width, height) <= 4096:
        return {'width': width, 'height': height}
    source = {'width': width, 'height': height, 'sampleAspectRatio': fraction(sar), 'rotationDegrees': rotation}
    try:
        size, _, _ = geometry_size(source)
    except ValueError:
        check(False, 'dimensions')
    return {'width': size[0], 'height': size[1], 'sourceGeometry': source}


def inspect_media(path, request, budget, diagnostics, label):
    from render_subtitle_png import select_video_stream, source_color
    diagnostics.pop('clockFacts', None)
    diagnostics['clockSource'] = label
    ffprobe = request['runtime']['ffprobe']['path']
    ffmpeg = request['runtime']['ffmpeg']['path']
    probe = strict_json(run([ffprobe, '-v', 'error', *INPUT_OPTIONS, '-show_streams', '-show_format',
                             '-of', 'json', str(path)], label + '-probe', budget, diagnostics))
    tracks = request.get('sourceTracks', {}) if label == 'original' else {}
    videos = sorted([s for s in probe.get('streams', []) if s.get('codec_type') == 'video' and s.get('disposition', {}).get('attached_pic') != 1],key=lambda s:s.get('index', -1))
    vi = tracks.get('video', 1) - 1
    require(0 <= vi < len(videos), 'EDIT_SOURCE_TRACK_UNAVAILABLE')
    video = videos[vi]
    hdr = video.get('color_transfer') in ('arib-std-b67', 'smpte2084')
    if hdr and label == 'original':
        require(video.get('color_primaries') == 'bt2020'
                and video.get('color_space') == 'bt2020nc'
                and video.get('color_range') in ('tv', 'pc'), 'EDIT_HDR_SOURCE_UNSUPPORTED')
        colors = {key: video[key] for key in ('color_primaries', 'color_transfer', 'color_space', 'color_range')}
    else:
        colors = source_color(video)
    geometry = measured_geometry(video)
    audio = sorted([s for s in probe['streams'] if s.get('codec_type') == 'audio'],
                   key=lambda s: s.get('index', -1))
    ai = tracks.get('audio', 1) - 1
    require(0 <= ai < len(audio) or not audio and 'audio' not in tracks, 'EDIT_SOURCE_TRACK_UNAVAILABLE')
    multiple_streams = len(videos) > 1 or len(audio) > 1
    missing_audio = not audio
    # No original samples exist. A virtual placement anchor follows the video;
    # parameters/receipt explicitly label the generated working silence.
    audio = audio[ai] if audio else {**video, 'index': None, 'channels': 1, 'sample_rate': '48000', 'codec_name': 'none'}
    if not missing_audio:
        integer(audio.get('index'), 0, 1023)
    channels = integer(audio.get('channels'), 1, 8)
    sample_rate = int(rational(audio.get('sample_rate'), COPY))
    require(8000 <= sample_rate <= 192000 and str(sample_rate) == audio['sample_rate'], COPY)
    codec = audio.get('codec_name')
    require(type(codec) is str and re.fullmatch('[a-zA-Z0-9_]+', codec), COPY)
    pcm_codec = 'pcm_s16le' if missing_audio else source_pcm_codec(audio)
    sample_width = PCM_FORMATS[pcm_codec][0]
    diagnostics['clockFacts'] = clock_facts(probe, video, {} if missing_audio else audio)
    origins = {'containerStart': str(signed_time(probe.get('format', {}).get('start_time'), 'container.start_time')),
               **stream_origin(video, 'video'), **({'audioStart': None, 'audioStartPts': None, 'audioTimeBase': None} if missing_audio else stream_origin(audio, 'audio'))}
    timebase = rational(video.get('time_base'))
    duration = (integer(video['duration_ts'], 1) * timebase if 'duration_ts' in video
                else rational(video.get('duration') or probe['format'].get('duration')))
    diagnostics['resourceFacts'] = {'durationMilliseconds': (duration.numerator * 1000 + duration.denominator - 1) // duration.denominator, 'maxDurationMilliseconds': POLICY['maxSourceDurationSeconds'] * 1000}
    require(duration <= POLICY['maxSourceDurationSeconds'], 'EDIT_DURATION_OR_FRAME_LIMIT', 'video.duration')
    count_probe = strict_json(run([ffprobe, '-v', 'error', *INPUT_OPTIONS, '-threads', '0', '-select_streams', str(video['index']),
        '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'json', str(path)],
        label + '-eof-count', budget, diagnostics))
    try:
        count = int(count_probe['streams'][0]['nb_read_frames'])
    except (KeyError, IndexError, TypeError, ValueError):
        raise ValueError(CLOCK)
    diagnostics['resourceFacts'].update(frameCount=count, maxFrames=POLICY['maxSourceFrames'])
    require(1 <= count <= POLICY['maxSourceFrames'], 'EDIT_DURATION_OR_FRAME_LIMIT', 'video.frames')
    candidate = rate(video.get('avg_frame_rate')) or rate(video.get('r_frame_rate'))
    require(candidate is not None, 'EDIT_INGEST_FRAME_RATE_INVALID')
    def probe_frames(index, clock, stage):
        # Explicit fields trigger frame decoding; -show_frames would enable nested side data.
        run([ffprobe, '-v', 'error', *INPUT_OPTIONS, '-threads', '0', '-select_streams', str(index),
             '-show_entries', 'frame=' + ','.join(k.decode('ascii') for k in clock.fields),
             '-of', 'compact=p=0', str(path)], stage, budget, diagnostics, clock.feed, SAFE)
        return clock.finish()
    frames = probe_frames(video['index'], VideoFrameClock(count, timebase, candidate), label + '-full-timestamps')
    if 'duration_ts' not in video and 'duration' not in video:
        tail = integer(frames.tail, 1)
        duration = (frames.last - frames.first + tail) * timebase
        require(duration <= POLICY['maxSourceDurationSeconds'], 'EDIT_DURATION_OR_FRAME_LIMIT', 'video.duration')
    cfr = frames.cfr and abs(duration - Fraction(count, 1) / candidate) <= Fraction(1, 1000)
    origins['videoFirst'] = str(frames.first * timebase)
    audio_clock_repair = None
    if missing_audio:
        frame_samples = 0
        origins.update(audioFirst=None, priming=[])
    else:
        audio_base = rational(audio.get('time_base'), COPY)
        recovery_rate = (candidate if cfr else rate(video.get('r_frame_rate')) or candidate) if label == 'original' and codec == 'aac' else None
        audio_frames = probe_frames(audio['index'], AudioFrameClock(audio_base, sample_rate, channels, recovery_rate), label + '-audio-timestamps')
        frame_samples = audio_frames.samples
        audio_clock_repair = audio_frames.clock_repair
        origins['audioFirst'] = str(audio_frames.first * audio_base)
        packets = strict_json(run([ffprobe, '-v', 'error', *INPUT_OPTIONS, '-select_streams', str(audio['index']),
            '-read_intervals', '%+#8', '-show_packets', '-show_entries', 'packet=pts:packet_side_data=side_data_type,skip_samples,discard_padding',
            '-of', 'json', str(path)], label + '-audio-priming', budget, diagnostics)).get('packets', [])
        origins['priming'] = [{'pts': integer(p.get('pts'), -SAFE), 'skipSamples': integer(d.get('skip_samples', 0)),
                              'discardPadding': integer(d.get('discard_padding', 0))}
                             for p in packets for d in p.get('side_data_list', []) if d.get('side_data_type') == 'Skip Samples']
    target = candidate if cfr else (rate(video.get('r_frame_rate')) or candidate)
    alignment = timeline_plan({'origins': origins, 'duration': duration, 'sampleRate': sample_rate, 'cfr': cfr,
                               'channels': channels, 'samples': frame_samples, 'sampleWidth': sample_width}, target, bool(audio_clock_repair) or missing_audio or multiple_streams or probe['format'].get('format_name', '').split(',')[0] != 'mov' or bool(geometry.get('sourceGeometry')) or pcm_codec != 'pcm_s16le' and (hdr or not cfr))
    padded_sha = hashlib.sha256()
    if alignment:
        for chunk in zero_chunks(alignment['audioPrefixSamples'] * channels * sample_width):
            padded_sha.update(chunk)
    native = None
    decoded = 0
    if not missing_audio:
        native = NativePCMStream(sample_rate, channels, padded_sha.update, codec=pcm_codec)
        run([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', *INPUT_OPTIONS, '-i', str(path),
             '-map', '0:' + str(audio['index']), '-vn', '-c:a', pcm_codec, '-f', 'wav', '-'],
            label + '-native-pcm', budget, diagnostics, native.feed, PCM_LIMIT + 65536)
        native.finish()
        decoded = native.count
        require(decoded == frame_samples * channels * sample_width, COPY)
    if alignment:
        for chunk in zero_chunks(alignment['audioSuffixSamples'] * channels * sample_width):
            padded_sha.update(chunk)
    require(Fraction(decoded // (sample_width * channels), sample_rate) <= POLICY['maxSourceDurationSeconds'], 'EDIT_DURATION_OR_FRAME_LIMIT', 'audio.decoded_bytes')
    audio_duration = Fraction(0) if missing_audio else (integer(audio['duration_ts'], 1) * rational(audio.get('time_base'), COPY)
                      if 'duration_ts' in audio else rational(audio['duration'], COPY) if audio.get('duration') else Fraction(frame_samples, sample_rate))
    require(audio_duration <= POLICY['maxSourceDurationSeconds'], 'EDIT_DURATION_OR_FRAME_LIMIT', 'audio.decoded_bytes')
    tags = {name: (None if colors[key] in (None, 'unknown', 'unspecified') else colors[key])
            for name, key in [('primaries', 'color_primaries'), ('transfer', 'color_transfer'),
                              ('matrix', 'color_space'), ('range', 'color_range')]}
    canonical(tags)
    pixel = video.get('pix_fmt')
    container = probe['format'].get('format_name', '').split(',')[0]
    require(type(pixel) is str and re.fullmatch('[a-zA-Z0-9_]+', pixel), CLOCK)
    require(re.fullmatch('[a-zA-Z0-9_]+', container), CLOCK)
    evidence = {'frameCount': count, 'timeBase': fraction(timebase), 'firstPts': frames.first,
                'lastPts': frames.last, 'timestampsSha256': frames.timestamps_sha256, 'duration': fraction(duration)}
    return {'video': video['index'], 'audio': audio['index'], 'rate': candidate, 'cfr': cfr, 'hdr': hdr,
            'nominalRate': rate(video.get('r_frame_rate')), 'duration': duration,
            'audioDuration': audio_duration, 'multipleStreams': multiple_streams,
            **({'audioClockRepair': audio_clock_repair} if audio_clock_repair else {}), **geometry,
            'colors': tags, 'pixel': pixel, 'container': container, 'codec': None if missing_audio else codec,
            'sampleRate': sample_rate, 'channels': channels, 'evidence': evidence,
            'pcmSha256': None if missing_audio else native.sha.hexdigest(), 'decodedBytes': decoded,
            'samples': decoded // (sample_width * channels), 'origins': origins, 'sampleWidth': sample_width, 'nativePcmCodec': pcm_codec,
            'alignedPcmSha256': padded_sha.hexdigest()}


def parameters(media):
    target = media['rate']
    if not media['cfr']:
        target = media['nominalRate'] or media['rate']
    timeline = timeline_plan(media, target, bool(media.get('audioClockRepair')) or media['audio'] is None or media.get('multipleStreams') or media['container'] != 'mov' or bool(media.get('sourceGeometry')) or media.get('nativePcmCodec', 'pcm_s16le') != 'pcm_s16le' and (media.get('hdr') or not media['cfr']))
    normalized = not media['cfr'] or media.get('hdr', False) or timeline is not None
    return {
        'schemaVersion': 1, 'videoStreamIndex': media['video'], 'audioStreamIndex': media['audio'],
        'targetFrameRate': fraction(target), 'width': media['width'], 'height': media['height'],
        'sampleAspectRatio': {'numerator': 1, 'denominator': 1}, 'appliedRotationDegrees': media.get('sourceGeometry', {}).get('rotationDegrees', 0),
        **({'sourceGeometry': media['sourceGeometry']} if media.get('sourceGeometry') else {}),
        **({'audioClockRepair': media['audioClockRepair']} if media.get('audioClockRepair') else {}),
        'colorTags': ({'primaries': 'bt709', 'transfer': 'bt709', 'matrix': 'bt709', 'range': 'tv'}
                      if media.get('hdr') else media['colors']),
        **({'hdrConversion': HDR_FILTER, 'sourceColorTags': media['colors']} if media.get('hdr') else {}),
        'videoEncoder': 'libopenh264' if normalized else 'copy',
        'videoBitrate': 16000000 if normalized else None,
        'pixelFormat': 'yuv420p' if normalized else media['pixel'],
        'container': 'mov' if timeline else 'mp4' if normalized else media['container'],
        'audioPolicy': 'synthesized-silence' if media['audio'] is None else ('pcm16-common-timeline' if media['nativePcmCodec'] == 'pcm_s16le' else 'pcm-source-common-timeline') if timeline else 'copy', 'audioCodec': media['codec'],
        **({'nativePcmCodec': media['nativePcmCodec']} if media['nativePcmCodec'] != 'pcm_s16le' else {}),
        'nativeAudioRate': media['sampleRate'], 'nativeAudioChannels': media['channels'],
        'originPolicy': POLICY['originPolicy'], **({'timeline': timeline} if timeline else {}),
    }


def command_template(params):
    from render_subtitle_png import color_options
    tags = {key: params['colorTags'][name] for key, name in
            [('color_primaries', 'primaries'), ('color_transfer', 'transfer'),
             ('color_space', 'matrix'), ('color_range', 'range')]}
    fps = params['targetFrameRate']
    if params.get('timeline'):
        t = params['timeline']
        rate_text = '{}/{}'.format(fps['numerator'], fps['denominator'])
        graph = ('[0:{video}]{color}setpts=PTS-STARTPTS+{prefix}*{d}/{n}/TB,fps={rate}:start_time=0').format(
            video=params['videoStreamIndex'], color=''.join(x + ',' for x in [params.get('hdrConversion'), geometry_filter(params)] if x),
            prefix=t['videoPrefixFrames'], d=fps['denominator'], n=fps['numerator'], rate=rate_text)
        if t['videoSuffixFrames']:
            # Concat uses microsecond timestamps and does not carry the target frame rate.
            # Rebuild PTS from frame order, then propagate the exact rational rate and final duration.
            graph += ('[v];[1:v:0]trim=end_frame={tail},setpts=PTS-STARTPTS[tail];'
                      '[v][tail]concat=n=2:v=1:a=0,setpts=N*{d}/({n}*TB),'
                      'fps={rate}:start_time=0:eof_action=pass').format(
                tail=max(1, t['workingFrames'] - t['videoBaseFrames']),
                d=fps['denominator'], n=fps['numerator'], rate=rate_text)
        graph += ',trim=end_frame={}[out]'.format(t['workingFrames'])
        tail_inputs = ['-loop', '1', '-framerate', rate_text, '-i', '$LAST_FRAME'] if t['videoSuffixFrames'] else []
        return ['<ffmpeg>', '-hide_banner', '-nostdin', '-v', 'error', '-n', '-noautorotate',
                *(['-display_rotation:' + str(params['videoStreamIndex']), '0'] if params.get('sourceGeometry') else []), *INPUT_OPTIONS, '-i', '$ORIGINAL', *tail_inputs,
                '-i', '$ALIGNED_AUDIO', '-filter_complex', graph, '-map', '[out]', '-map', '2:a:0' if tail_inputs else '1:a:0',
                '-c:v', 'libopenh264', '-b:v', '16000000',
                '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-map_metadata', '-1', '-map_chapters', '-1',
                *color_options(tags), '-movflags', '+faststart', '-f', 'mov', '$WORKING']
    return ['<ffmpeg>', '-hide_banner', '-nostdin', '-v', 'error', '-n', '-noautorotate',
            *INPUT_OPTIONS, '-i', '$ORIGINAL', '-map', '0:' + str(params['videoStreamIndex']),
            '-map', '0:' + str(params['audioStreamIndex']), '-fps_mode', 'cfr', '-r',
            '{}/{}'.format(fps['numerator'], fps['denominator']),
            *(['-vf', params['hdrConversion']] if params.get('hdrConversion') else []),
            '-c:v', 'libopenh264', '-b:v', '16000000', '-pix_fmt', 'yuv420p', '-c:a', 'copy',
            '-map_metadata', '-1', '-map_chapters', '-1', *color_options(tags),
            '-movflags', '+faststart', '-f', 'mp4', '$WORKING']


def receipt(source_pin, working_pin, source, working, params, impl_sha, cache_key):
    normalized = cache_key is not None
    timeline = params.get('timeline')
    require(not working.get('sourceGeometry') and working['cfr'] and fraction(working['rate']) == params['targetFrameRate'], CLOCK)
    require(all(Fraction(working['origins'][k]) == 0 for k in
                ('containerStart', 'videoStart', 'audioStart', 'videoFirst', 'audioFirst')), CLOCK)
    require(abs(working['duration'] - working['audioDuration']) <= Fraction(201, 10000), COPY)
    require(abs(working['duration'] - Fraction(working['samples'], working['sampleRate'])) <= Fraction(201, 10000), COPY)
    require(working['colors'] == params['colorTags'], CLOCK)
    for key in ('width', 'height', 'sampleRate', 'channels', 'nativePcmCodec', *(() if timeline else
                ('codec', 'pcmSha256', 'decodedBytes', 'samples'))):
        require(source[key] == working[key], COPY if key in
                ('codec', 'sampleRate', 'channels', 'nativePcmCodec', 'pcmSha256', 'decodedBytes', 'samples') else CLOCK)
    if timeline:
        require(working['codec'] == source['nativePcmCodec'] and working['samples'] == timeline['workingSampleFrames']
                and working['pcmSha256'] == source['alignedPcmSha256'], COPY)
        require(working['evidence']['frameCount'] == timeline['workingFrames'], CLOCK)
    require(not normalized or working['pixel'] == 'yuv420p', CLOCK)
    clock = {'videoStreamIndex': working['video'], 'audioStreamIndex': working['audio'],
             'frameRate': params['targetFrameRate'], 'videoOriginSeconds': 0,
             'audioOriginSamples': 0, 'nativeAudioRate': working['sampleRate'], 'analysisSampleRate': 16000}
    clock_id = identity({'workingSourceSha256': working_pin['sha256'], **clock})
    return {'schemaVersion': 1, 'mode': 'timeline-cfr' if timeline else 'hdr-sdr-cfr' if source.get('hdr') else 'vfr-cfr' if normalized else 'none',
            'sourceSha256': source_pin['sha256'], 'sourceBytes': source_pin['bytes'],
            'workingSha256': working_pin['sha256'], 'workingBytes': working_pin['bytes'],
            'parameters': params, 'implementationSha256': impl_sha, 'cacheKey': cache_key,
            'clockId': clock_id['sha256'], 'workingClock': clock,
            'sourceClockEvidence': source['evidence'], 'workingClockEvidence': working['evidence'],
            'audioEvidence': {'sourcePcmSha256': source['pcmSha256'], 'workingPcmSha256': working['pcmSha256'],
                              'sampleFrames': working['samples'], 'nativeAudioRate': working['sampleRate'],
                              'nativeAudioChannels': working['channels'], 'decodedBytes': working['decodedBytes'],
                              **({'pcmCodec': working['nativePcmCodec']} if working['nativePcmCodec'] != 'pcm_s16le' else {}),
                              'copyVerified': not bool(timeline), **({'sourceAbsent': True} if source['audio'] is None else {}), **({'sourceSampleFrames': source['samples'], 'originalSamplesPreserved': True,
                                  'expectedPaddedPcmSha256': source['alignedPcmSha256'],
                                  'paddingVerified': True} if timeline else {})},
            'commandTemplate': command_template(params) if normalized else [],
            'result': {'status': 'VERIFIED', 'ingestEncodeCount': int(normalized)}}


def prepare_timeline_inputs(folder, source_pin, source, params, request, budget, diagnostics, owned_auxiliaries):
    t = params['timeline']
    wav, last = folder / 'aligned-audio.wav', folder / 'last-frame.png'
    ffmpeg = request['runtime']['ffmpeg']['path']
    codec = source['nativePcmCodec']
    width = PCM_FORMATS[codec][0]
    with wav.open('xb') as output:
        info = os.fstat(output.fileno())
        owned_auxiliaries[wav.name] = (info.st_dev, info.st_ino)
        size = pcm_wave_header(output, source['sampleRate'], source['channels'], t['workingSampleFrames'], codec)
        for chunk in zero_chunks(t['audioPrefixSamples'] * source['channels'] * width):
            checkpoint(budget, 'timeline-audio-prefix')
            output.write(chunk)
        if source['audio'] is not None:
            native = NativePCMStream(source['sampleRate'], source['channels'], output.write, codec=codec)
            run([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', *INPUT_OPTIONS, '-i', source_pin['path'],
                 '-map', '0:' + str(source['audio']), '-vn', '-c:a', codec, '-f', 'wav', '-'],
                'timeline-native-pcm', budget, diagnostics, native.feed, PCM_LIMIT + 65536)
            native.finish()
            require(native.count == source['decodedBytes'] and native.sha.hexdigest() == source['pcmSha256'], COPY)
        for chunk in zero_chunks(t['audioSuffixSamples'] * source['channels'] * width):
            checkpoint(budget, 'timeline-audio-suffix')
            output.write(chunk)
        if size % 2:
            output.write(b'\0')
    if not t['videoSuffixFrames']:
        return {'$ALIGNED_AUDIO': str(wav)}
    with last.open('xb') as output:
        info = os.fstat(output.fileno())
        owned_auxiliaries[last.name] = (info.st_dev, info.st_ino)
        run([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', '-noautorotate', *INPUT_OPTIONS,
             '-i', source_pin['path'], '-map', '0:' + str(source['video']), '-vf',
             'select=eq(n\\,{})'.format(source['evidence']['frameCount'] - 1) + ''.join(',' + x for x in [params.get('hdrConversion'), geometry_filter(params)] if x), '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', '-'],
            'timeline-last-frame', budget, diagnostics, output.write, source['width'] * source['height'] * 4 + 65536)
    return {'$ALIGNED_AUDIO': str(wav), '$LAST_FRAME': str(last)}


def owned_directory(path, create=False):
    if create:
        try:
            path.mkdir(mode=0o700)
        except FileExistsError:
            pass
    physical(str(path), directory=True)
    info = path.stat()
    require(info.st_uid == os.getuid() and stat.S_IMODE(info.st_mode) == 0o700, CACHE)
    return os.open(str(path), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)


def publish_no_replace(staging_fd, name, entries_fd, key):
    require(os.fstat(staging_fd).st_dev == os.fstat(entries_fd).st_dev, CACHE)
    # macOS SDK sys/stdio.h: RENAME_EXCL=4. ENOTSUP/EXDEV do not get a rename fallback.
    require(sys.platform == 'darwin', CACHE)
    libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
    rename = libc.renameatx_np
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(staging_fd, name.encode('ascii'), entries_fd, key.encode('ascii'), 4) == 0:
        os.fsync(entries_fd)
        return True
    code = ctypes.get_errno()
    if code == errno.EEXIST:
        return False
    raise OSError(code, 'atomic exclusive cache publication failed')


def read_receipt(path, budget):
    pin = hash_file(path, budget, 'receipt-hash')
    require(pin['bytes'] <= 1048576, CACHE)
    with path.open('rb') as stream:
        raw = stream.read(1048577)
    value = strict_json(raw)
    require(canonical(value) == raw and hashlib.sha256(raw).hexdigest() == pin['sha256'], CACHE)
    return value, raw


def verify_entry(path, request, budget, diagnostics, source_pin, source, params, impl, key):
    checkpoint(budget, 'cache-verify')
    try:
        fd = owned_directory(path)
        try:
            working_name = 'working.mov' if params.get('timeline') else 'working.mp4'
            require(set(os.listdir(fd)) == {working_name, 'receipt.json'}, CACHE)
            for name in (working_name, 'receipt.json'):
                st = os.stat(name, dir_fd=fd, follow_symlinks=False)
                require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == os.getuid(), CACHE)
            saved, raw = read_receipt(path / 'receipt.json', budget)
            working_pin = hash_file(path / working_name, budget, 'working-hash')
            working = inspect_media(path / working_name, request, budget, diagnostics, 'cache-working')
            rebuilt = receipt(source_pin, working_pin, source, working, params, impl['sha256'], key)
            require(canonical(rebuilt) == raw, CACHE)
            require(check_source(request, budget) == source_pin, CACHE)
            require(check_pins(request, budget) == impl, CACHE)
            return saved, working_pin
        finally:
            os.close(fd)
    except (OSError, ValueError, KeyError, TypeError) as error:
        if str(error).startswith('RENDER_TIMEOUT'):
            raise
        raise ValueError(CACHE) from error


def ingest(request, budget, diagnostics):
    import writer_control
    exact(request, 'schemaVersion action originalSource runtime implementation cacheRoot policy execution' + (' sourceTracks' if 'sourceTracks' in request else ''))
    if 'sourceTracks' in request:
        tracks = request['sourceTracks']
        require(type(tracks) is dict and 1 <= len(tracks) <= 2 and all(k in ('video', 'audio') for k in tracks))
        for value in tracks.values():
            integer(value, 1, 1024)
    require(type(request['schemaVersion']) is int and request['schemaVersion'] == 1 and request['action'] == 'ingest')
    require(canonical(request['policy']) == canonical(POLICY))
    source_pin = check_source(request, budget)
    impl = check_pins(request, budget)
    cache_root = physical(request['cacheRoot'], directory=True)
    require(cache_root.name == 'media-ingest', CONTRACT)
    root_fd = owned_directory(cache_root)
    os.close(root_fd)
    source = inspect_media(source_pin['path'], request, budget, diagnostics, 'original')
    params = parameters(source)
    passthrough = source['cfr'] and not source.get('hdr', False) and not params.get('timeline')
    working_name = 'working.mov' if params.get('timeline') else 'working.mp4'
    cache_id = None if passthrough else identity({
        'sourceSha256': source_pin['sha256'], 'parameters': params, 'implementationSha256': impl['sha256']})
    diagnostics['identities'] = {'implementation': impl, 'cache': cache_id}
    diagnostics['cacheDisposition'] = 'none'
    diagnostics['inputFormatScope'] = 'MOV_MP4_MATROSKA_WEBM_EXTERNAL_TRACKS_DISABLED'
    diagnostics['hostSourceAuthorization'] = 'HOST_REQUIRED_NOT_PROVEN_BY_WORKER'
    if passthrough:
        stable = receipt(source_pin, source_pin, source, source, params, impl['sha256'], None)
        working_pin = source_pin
    else:
        entries = cache_root / 'entries'
        staging = cache_root / '.staging'
        entries_fd = owned_directory(entries, create=True)
        staging_fd = None
        own_fd = None
        own_name = None
        owned_auxiliaries = {}
        published = False
        try:
            staging_fd = owned_directory(staging, create=True)
            key = cache_id['sha256']
            destination = entries / key
            if os.path.lexists(str(destination)):
                stable, working_pin = verify_entry(destination, request, budget, diagnostics,
                                                    source_pin, source, params, impl, key)
                diagnostics['cacheDisposition'] = 'hit'
            else:
                from render_subtitle_png import disk_budget
                # Reserve encoded video, measured native PCM and a faststart copy.
                # This is a space estimate, not a raw-frame allocation or duration cap.
                nominal = int(source['duration'] * 16000000 / 8)
                pcm_bytes = params.get('timeline', {}).get('workingSampleFrames', source['samples']) * source['channels'] * source['sampleWidth']
                output_estimate = nominal * 2 + max(source_pin['bytes'], pcm_bytes) + 16 * 1024 * 1024
                diagnostics['disk'] = disk_budget([(str(cache_root), 2 * output_estimate + pcm_bytes)])
                diagnostics['diskEstimateBasis'] = {'nominalVideoBytes': nominal,
                    'nativePcmBytes': pcm_bytes, 'copiedAudioUpperBoundBytes': source_pin['bytes'],
                    'muxAllowanceBytes': 16 * 1024 * 1024, 'outputEstimateBytes': output_estimate,
                    'faststartFullOutputAllowanceBytes': output_estimate}
                checkpoint(budget, 'staging-create')
                own_name = uuid.uuid4().hex
                os.mkdir(own_name, mode=0o700, dir_fd=staging_fd)
                own_fd = os.open(own_name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=staging_fd)
                working_path = staging / own_name / working_name
                substitutions = {'<ffmpeg>': request['runtime']['ffmpeg']['path'],
                                 '$ORIGINAL': source_pin['path'], '$WORKING': str(working_path)}
                if params.get('timeline'):
                    substitutions.update(prepare_timeline_inputs(working_path.parent, source_pin, source, params, request, budget, diagnostics, owned_auxiliaries))
                argv = [substitutions.get(arg, arg) for arg in command_template(params)]
                run(argv, 'ingest-encode', budget, diagnostics)
                working_pin = hash_file(working_path, budget, 'working-hash')
                diagnostics['actualWorkingBytes'] = working_pin['bytes']
                working = inspect_media(working_path, request, budget, diagnostics, 'working')
                stable = receipt(source_pin, working_pin, source, working, params, impl['sha256'], key)
                require(check_source(request, budget) == source_pin)
                require(check_pins(request, budget) == impl)
                if params.get('timeline'):
                    for auxiliary, auxiliary_identity in owned_auxiliaries.items():
                        info = os.stat(auxiliary, dir_fd=own_fd, follow_symlinks=False)
                        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1
                                and (info.st_dev, info.st_ino) == auxiliary_identity, CACHE)
                        os.unlink(auxiliary, dir_fd=own_fd)
                raw = canonical(stable)
                receipt_fd = os.open('receipt.json', os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                     0o600, dir_fd=own_fd)
                try:
                    with os.fdopen(receipt_fd, 'wb', closefd=False) as stream:
                        stream.write(raw)
                        stream.flush()
                    os.fsync(receipt_fd)
                finally:
                    os.close(receipt_fd)
                artifact_fd = os.open(working_name, os.O_RDONLY | os.O_NOFOLLOW, dir_fd=own_fd)
                try:
                    os.fsync(artifact_fd)
                finally:
                    os.close(artifact_fd)
                os.fsync(own_fd)
                checkpoint(budget, 'cache-publish')
                published = publish_no_replace(staging_fd, own_name, entries_fd, key)
                if published:
                    diagnostics['cacheDisposition'] = 'miss'
                    working_pin['path'] = str(destination / working_name)
                else:
                    stable, working_pin = verify_entry(destination, request, budget, diagnostics,
                                                        source_pin, source, params, impl, key)
                    diagnostics['cacheDisposition'] = 'concurrent-winner'
        finally:
            diagnostics['cleanup'] = {'status': 'NO_OWN_STAGING'}
            if own_fd is not None:
                diagnostics['cleanup'] = {'status': 'PERSISTENT_CACHE' if published else 'RETAINED',
                                          'stagingName': own_name}
                reaped = all(c['process'].get('writerState') in ('REAPED', 'NOT_SPAWNED')
                             for c in diagnostics.get('commands', []))
                if not published and writer_control.active():
                    diagnostics['cleanup'].update(status='RETAINED', writerProof='NOT_PROVEN',
                        reason='CONTROLLED_STAGING_CLAIM_NOT_IMPLEMENTED')
                elif not published and reaped:
                    try:
                        entry_info = os.stat(own_name, dir_fd=staging_fd, follow_symlinks=False)
                        held = os.fstat(own_fd)
                        require((entry_info.st_dev, entry_info.st_ino) == (held.st_dev, held.st_ino), CACHE)
                        names = os.listdir(own_fd)
                        require(set(names) <= {working_name, 'receipt.json'} | set(owned_auxiliaries), CACHE)
                        for name in names:
                            info = os.stat(name, dir_fd=own_fd, follow_symlinks=False)
                            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1, CACHE)
                            if name in owned_auxiliaries:
                                require((info.st_dev, info.st_ino) == owned_auxiliaries[name], CACHE)
                        for name in names:
                            os.unlink(name, dir_fd=own_fd)
                        os.rmdir(own_name, dir_fd=staging_fd)
                        diagnostics['cleanup']['status'] = 'OWN_REAPED_STAGING_REMOVED'
                    except BaseException:
                        diagnostics['cleanup']['status'] = 'UNKNOWN_RETAINED'
                elif not published:
                    diagnostics['cleanup']['status'] = 'UNKNOWN_WRITER_RETAINED'
                os.close(own_fd)
            if staging_fd is not None:
                os.close(staging_fd)
            os.close(entries_fd)
    require(check_source(request, budget) == source_pin)
    require(check_pins(request, budget) == impl)
    require(hash_file(working_pin['path'], budget, 'adopt-working-hash') == working_pin)
    diagnostics['identities']['clock'] = identity({
        'workingSourceSha256': stable['workingSha256'], **stable['workingClock']})
    diagnostics['cacheBytesRetained'] = (stable['workingBytes'] + len(canonical(stable))) if cache_id else 0
    duration = stable['workingClockEvidence']['duration']
    return {'schemaVersion': 1, 'originalSource': request['originalSource'],
            'workingSource': {'kind': 'video', 'path': working_pin['path'], 'sha256': working_pin['sha256']},
            'clock': {'id': stable['clockId'], **stable['workingClock'],
                      'frameCount': stable['workingClockEvidence']['frameCount'],
                      'durationSeconds': duration['numerator'] / duration['denominator']},
            'normalization': {'mode': stable['mode'], 'parameters': stable['parameters'],
                              'implementationSha256': impl['sha256'],
                              'cacheKey': None if cache_id is None else cache_id['sha256'], 'receipt': stable}}


def main(argv, preflight, started):
    request_sha = None
    diagnostics = {}
    budget = None
    try:
        require(len(argv) == 2 and argv[0] == '--request')
        path = physical(argv[1])
        request_pin = hash_file(path, {'deadline': started + 120}, 'request-read', allow_empty=True)
        request_sha = request_pin['sha256']
        require(request_pin['bytes'] <= 1048576)
        with path.open('rb') as stream:
            raw = stream.read(1048577)
        require(len(raw) == request_pin['bytes'] and hashlib.sha256(raw).hexdigest() == request_sha)
        import writer_control
        writer_control.check_request(path, raw, 'ingest')
        request = strict_json(raw)
        execution = request['execution']
        exact(execution, 'schemaVersion budgetMs remainingTimeoutMs stage')
        require(type(execution['schemaVersion']) is int and execution['schemaVersion'] == 1
                and execution['stage'] == 'ingest')
        integer(execution['budgetMs'], 1, 2700000)
        integer(execution['remainingTimeoutMs'], 1, execution['budgetMs'])
        budget = {'budgetMs': execution['budgetMs'], 'receivedRemainingTimeoutMs': execution['remainingTimeoutMs'],
                  'started': started, 'deadline': started + execution['remainingTimeoutMs'] / 1000}
        budget = writer_control.clamp_budget(budget)
        checkpoint(budget, 'preflight')
        preflight()
        result = ingest(request, budget, diagnostics)
        checkpoint(budget, 'response')
        response = {'schemaVersion': 1, 'status': 'INGEST_READY', 'requestSha256': request_sha,
                    'ingest': result, 'diagnostics': diagnostics}
        code = 0
    except BaseException as error:
        name = str(error).split(':')[0]
        known = name in CODES
        expected = isinstance(error, (ValueError, KeyError, TypeError, json.JSONDecodeError, KeyboardInterrupt))
        response = {'schemaVersion': 1, 'status': 'INGEST_FAILED', 'requestSha256': request_sha,
                    'error': {'code': name if known else (CONTRACT if expected else 'EDIT_INGEST_WORKER_FAILED'),
                              'message': 'Ingest did not complete verification.', 'field': getattr(error, 'field', None),
                              'expected': getattr(error, 'expected', None) or 'Verified ED03 input, media, runtime and immutable cache.',
                              'hint': 'Preserve the original media and operation. Inspect the saved Host diagnostics; do not ask the user to install FFmpeg or repeatedly re-encode.', 'retryable': False},
                    'diagnostics': diagnostics}
        diagnostics['failureType'] = type(error).__name__
        diagnostics['failureField'] = getattr(error, 'field', None)
        if hasattr(error, 'geometryFacts'):
            diagnostics['geometryFacts'] = error.geometryFacts
        diagnostics['stage'] = getattr(error, 'stage', diagnostics.get('commands', [{}])[-1].get('stage', 'validation'))
        code = 2 if known or expected else 3
    diagnostics['elapsedMs'] = (time.monotonic() - started) * 1000
    if budget:
        diagnostics['budgetMs'] = budget['budgetMs']
        diagnostics['receivedRemainingTimeoutMs'] = budget['receivedRemainingTimeoutMs']
    raw_response = json.dumps(response, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf8')
    if len(raw_response) > 1048576:
        response = {'schemaVersion': 1, 'status': 'INGEST_FAILED', 'requestSha256': request_sha,
                    'error': {'code': 'EDIT_INGEST_WORKER_FAILED', 'message': 'Response exceeds protocol bound.',
                              'field': None, 'expected': '<=1048576 bytes', 'hint': 'Inspect worker input.',
                              'retryable': False}, 'diagnostics': {'stage': 'response'}}
        raw_response = json.dumps(response, separators=(',', ':')).encode('utf8')
        code = 3
    sys.stdout.buffer.write(raw_response)
    sys.stdout.buffer.flush()
    return code

