function fail() { throw Object.assign(new Error('INVALID_RENDER_FACTS'), { code: 'INVALID_RENDER_FACTS' }); }
function need(value) { if (!value)
    fail(); }
function required(value) { return value === undefined ? fail() : value; }
function row(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        fail();
    return value;
}
function exact(value, keys) {
    const result = row(value);
    need(Object.keys(result).length === keys.length && keys.every(key => Object.hasOwn(result, key)));
    return result;
}
function int(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || Object.is(value, -0) || value < min || value > max)
        fail();
    return value;
}
function finite(value, min, max) {
    if (typeof value !== 'number' || !Number.isFinite(value) || Object.is(value, -0) || value < min || value > max)
        fail();
    return value;
}
function hash(value) {
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value))
        fail();
    return value;
}
function list(value) { if (!Array.isArray(value))
    fail(); return value; }
function sameSource(left, right) {
    const a = row(left), b = row(right);
    need(a.kind === 'video' && b.kind === 'video' && typeof a.path === 'string' && a.path === b.path);
    need(hash(a.sha256) === hash(b.sha256));
}
function roundEven(n, d) {
    need(n >= 0n && d > 0n);
    const q = n / d, twice = 2n * (n % d);
    return q + (twice > d || twice === d && q % 2n === 1n ? 1n : 0n);
}
function decimal(value) {
    // Match Fraction(str(duration)) without binary floating-point half-sample rounding.
    const [mantissa = '', power = '0'] = String(value).toLowerCase().split('e');
    const [whole = '', part = ''] = mantissa.split('.'), exponent = Number(power) - part.length;
    const digits = BigInt(whole + part);
    return exponent >= 0 ? [digits * 10n ** BigInt(exponent), 1n] : [digits, 10n ** BigInt(-exponent)];
}
function derived(value, expected) {
    const actual = finite(value, 0, 601);
    // Only serialized derived seconds allow floating-point rounding; admission uses integers below.
    need(Math.abs(actual - expected) <= Number.EPSILON * Math.max(1, Math.abs(expected)) * 4);
}
/** Pinned consumer contracts, not producer adoption or a runtime allowlist. */
export function audioTailClockPolicy(identity) {
    const value = row(identity);
    need(value.schemaVersion === 1);
    const files = list(value.files).map(row);
    const producer = (path) => {
        const matches = files.filter(file => file.path === path);
        if (matches.length !== 1 || !matches[0])
            return fail();
        return matches[0];
    };
    const file = producer('render_editing.py');
    if (value.receiptPolicy !== undefined) {
        // Identity is frozen by the Host and every file pin is checked by the existing render/commit path.
        // Receipt semantics should survive unrelated producer changes such as source geometry handling.
        need(value.receiptPolicy === 'codec-peak-v1');
        const subtitle = producer('render_subtitle_png.py');
        for (const pin of [file, subtitle]) {
            int(pin.bytes, 1);
            hash(pin.sha256);
        }
        return 'codec-peak-v1';
    }
    if (file.bytes === 48402 && file.sha256 === 'c4b76d0d06d2ea25977b9e2a459ec75bf039f8e93c0a8dfc435be268ead3436c')
        return 'legacy';
    if (file.bytes === 51536 && file.sha256 === '1286dc6f48655da6942c3e01817b82503044cb45b1878e402fad7861fca98911')
        return 'eof-clock-v1';
    if (file.bytes === 51596 && file.sha256 === 'dbcacadda6325ff2d0ba1a149a4e748b9b3317eab51131d38386da1f1008c935') {
        const subtitle = producer('render_subtitle_png.py');
        need(subtitle.bytes === 74538
            && subtitle.sha256 === '7df0a03a6e1b2de1cf4dbf2ac06d8d3b7e847330417e32527048b2fb7f472939');
        return 'dynamic-loudness-v1';
    }
    if (file.bytes === 52086 && file.sha256 === 'bf4ce5df528da2b04bf317978b6a6217bd3743f01730a75aabc2abc4cebb519b'
        || file.bytes === 53057 && file.sha256 === 'c52214f34d9d34f81f893caec5eb72eb56d20c985dd287e6af0881ba36b9833c') {
        const subtitle = producer('render_subtitle_png.py');
        need(subtitle.bytes === 79564
            && subtitle.sha256 === 'df24a3187876232cba5e23f5befb9c177e2f0394db6f8fd89cfebf0d3238dd3c');
        return 'codec-peak-v1';
    }
    if (file.bytes === 51956 && file.sha256 === '8b26a8af8601c388ba981c34839f3615d86612f634ea1a4a61522c42ad2f566f') {
        const subtitle = producer('render_subtitle_png.py');
        need((subtitle.bytes === 79105 && subtitle.sha256 === '13d213ade99779fca6ab2b0237f7124a2cbe8662704ab94af8bfb119c72ae32e'
            || subtitle.bytes === 79410 && subtitle.sha256 === 'd5a7471e954a66e98168e8c1eb5f64ba4c247d1ec9ed7c4fae30e657688fb71b'));
        return 'codec-peak-v1';
    }
    return fail();
}
function canonical(value) {
    const sorted = (item) => Array.isArray(item) ? item.map(sorted)
        : item && typeof item === 'object' ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sorted(item[key])])) : item;
    return JSON.stringify(sorted(value));
}
function measurement(value) {
    // FFmpeg loudnorm JSON uses decimal strings. Do not coerce arbitrary JSON values.
    if (typeof value !== 'string' || value.length > 64 || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value))
        fail();
    const result = Number(value);
    if (!Number.isFinite(result))
        fail();
    return result;
}
function applyMeasurement(value, baseOffset, targetI, initial) {
    const calibration = exact(value, [...(initial ? ['status'] : []), 'observed', 'offsetCorrected', 'appliedOffsetDb', 'correctionPasses']);
    const observed = row(calibration.observed), mode = observed.normalization_type;
    need((!initial || calibration.status === 'MEASURED_APPLY_GRAPH') && (mode === 'linear' || mode === 'dynamic'));
    const outputI = measurement(observed.output_i), residual = measurement(observed.target_offset);
    measurement(observed.output_tp);
    need(Math.abs(targetI - outputI - residual) <= .02);
    const corrected = mode === 'dynamic' && Math.abs(residual) > 1, offset = corrected ? baseOffset + residual : baseOffset;
    need(Number.isFinite(offset) && offset >= -99 && offset <= 99
        && calibration.offsetCorrected === corrected && calibration.correctionPasses === Number(corrected)
        && typeof calibration.appliedOffsetDb === 'number' && calibration.appliedOffsetDb === offset);
    return { offset, corrected };
}
function sixDecimals(text, value) {
    // Python's six-decimal half-even formatting can differ from JS toFixed on exact half steps.
    return /^-?(?:0|[1-9][0-9]*)\.[0-9]{6}$/.test(text)
        && Math.abs(Number(text) - value) <= .5e-6 + 2 * Number.EPSILON * Math.max(1, Math.abs(value));
}
export function editingOutputAudio(requestValue) {
    const request = row(requestValue), output = row(row(request.editing ?? {}).outputEncoding ?? {}), pcm = output.audioCodec === 'source-pcm' || output.codec === 'source-copy';
    need(output.audioCodec === undefined || output.audioCodec === 'aac' || pcm);
    if (!pcm)
        return { pcm: false, codec: 'aac', rate: 48000, width: 2, label: 'AAC_48000_192K' };
    const parameters = row(row(row(row(request.snapshot).ingest).normalization).parameters), codec = parameters.nativePcmCodec ?? 'pcm_s16le';
    need(typeof codec === 'string' && ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le'].includes(codec));
    return { pcm: true, codec, rate: int(parameters.nativeAudioRate, 8000, 192000), channels: int(parameters.nativeAudioChannels, 1, 8), width: codec === 'pcm_s16le' ? 2 : codec === 'pcm_s24le' ? 3 : 4, label: 'SOURCE_PCM' };
}
function verifyNormalization(data, policy, request) {
    const encoding = row(data.encoding), sound = row(row(data.settings).audio), audio = row(data.audio);
    const targets = row(sound.loudness), enabled = targets.enabled;
    need(typeof enabled === 'boolean');
    const codecPolicy = policy === 'codec-peak-v1';
    if (policy !== 'dynamic-loudness-v1' && !codecPolicy) {
        need(encoding.measurementPassCount === Number(enabled)
            && !(audio.loudness && (Object.hasOwn(row(audio.loudness), 'dynamicCalibration')
                || Object.hasOwn(row(audio.loudness), 'codecPeakCalibration'))));
        return;
    }
    exact(targets, ['enabled', 'integratedLufs', 'truePeakDbtp', 'lra']);
    const targetI = finite(targets.integratedLufs, -70, -5);
    const targetTP = finite(targets.truePeakDbtp, -9, 0);
    const targetLRA = finite(targets.lra, 1, 50);
    const loudness = row(audio.loudness), technical = row(row(data.qc).technical), music = row(sound.music);
    need(canonical(loudness) === canonical(technical.normalization) && canonical(targets) === canonical(technical.targets));
    // These final-AAC values are projected from its separate loudnorm input_i/input_tp, not apply output_tp.
    const finalSilent = technical.loudnessMeasurementStatus === 'DIGITAL_SILENCE';
    const finalI = technical.integratedLufs, finalTP = technical.truePeakDbtp;
    const unrequested = !enabled && technical.loudnessMeasurementStatus === 'NOT_REQUESTED';
    need(finalSilent || unrequested ? finalI === null && finalTP === null
        : technical.loudnessMeasurementStatus === 'FINITE' && typeof finalI === 'number' && Number.isFinite(finalI)
            && typeof finalTP === 'number' && Number.isFinite(finalTP));
    const missed = enabled && (finalSilent || Math.abs(finalI - targetI) > 1
        || finalTP >= -1 || finalTP > targetTP);
    const warnings = list(technical.warnings);
    need(warnings.every(code => typeof code === 'string')
        && warnings.filter(code => code === 'LOUDNESS_TARGET_MISSED').length === Number(missed));
    // Correctly reported quality FAIL remains readable; callers bind warnings to the content-QC status.
    need(typeof sound.originalEnabled === 'boolean' && audio.originalGain === (sound.originalEnabled ? sound.originalVolume : 0)
        && audio.musicGain === (music.mode === 'selected' ? music.volume : 0)
        && canonical(audio.music) === canonical(music.mode === 'selected' ? music.resource : null));
    if (!enabled) {
        exact(loudness, ['status', 'enabled', 'integratedLufs', 'truePeakDbtp', 'lra']);
        need(canonical(loudness) === canonical({ status: 'DISABLED_BY_SETTING', ...targets })
            && encoding.measurementPassCount === 0 && (!codecPolicy || encoding.loudnessProbeEncodeCount === 0));
        return;
    }
    need(canonical(loudness.targets) === canonical(targets));
    const measured = row(loudness.measured), hasCalibration = Object.hasOwn(loudness, 'dynamicCalibration');
    const silent = measured.input_i === '-inf' && measured.input_tp === '-inf';
    if (silent) {
        exact(loudness, ['status', 'targets', 'measured']);
        measurement(measured.input_lra);
        measurement(measured.input_thresh);
        need(loudness.status === 'SILENT_AUDIO_NOT_NORMALIZED' && encoding.measurementPassCount === 1
            && (!codecPolicy || encoding.loudnessProbeEncodeCount === 0));
        return;
    }
    exact(loudness, ['status', 'targets', 'measured', 'applyFilter', ...(hasCalibration ? ['dynamicCalibration'] : []),
        ...(codecPolicy ? ['codecPeakCalibration'] : [])]);
    need(loudness.status === 'MEASURED_FIRST_PASS');
    const inputI = measurement(measured.input_i), inputTP = measurement(measured.input_tp);
    const inputLRA = measurement(measured.input_lra), inputThreshold = measurement(measured.input_thresh);
    const initialOffset = measurement(measured.target_offset);
    need(initialOffset >= -99 && initialOffset <= 99);
    const linear = inputTP !== 99 && inputThreshold !== -70 && inputLRA !== 0 && inputI !== 0
        && inputLRA <= targetLRA && inputTP + (targetI - inputI) <= targetTP;
    need(hasCalibration === !linear);
    let offset = initialOffset, corrected = false;
    if (hasCalibration) {
        const applied = applyMeasurement(loudness.dynamicCalibration, offset, targetI, true);
        offset = applied.offset;
        corrected = applied.corrected;
    }
    let internalTP = targetTP, adjusted = false, hasHeadroomMeasurement = false;
    if (codecPolicy) {
        const value = row(loudness.codecPeakCalibration);
        hasHeadroomMeasurement = Object.hasOwn(value, 'applyMeasurement');
        const codec = exact(value, ['status', 'observed', 'probePath', 'probeSha256', 'requestedTruePeakDbtp',
            'hardCeilingDbtp', 'roundingGuardDb', 'ceilingAdjusted', 'probeEncodeCount', 'internalTruePeakDbtp',
            ...(hasHeadroomMeasurement ? ['applyMeasurement'] : [])]);
        const observed = row(codec.observed);
        measurement(observed.input_i);
        const peak = measurement(observed.input_tp); // The encoded AAC input, never the analysis filter output_tp.
        need(codec.status === (editingOutputAudio(request).pcm ? 'MEASURED_PCM_PRECHECK' : 'MEASURED_AAC_PRECHECK') && codec.requestedTruePeakDbtp === targetTP
            && codec.hardCeilingDbtp === -1 && codec.roundingGuardDb === .02 && codec.probeEncodeCount === 1);
        need(typeof request.outputRoot === 'string' && request.outputRoot.startsWith('/') && !request.outputRoot.endsWith('/')
            && codec.probePath === `${request.outputRoot}/editing/loudness-codec-probe.${editingOutputAudio(request).pcm ? 'mov' : 'mp4'}`);
        hash(codec.probeSha256); // The caller independently reads and pins this retained, non-delivery probe.
        adjusted = peak > targetTP || peak >= -1;
        need(codec.ceilingAdjusted === adjusted && hasHeadroomMeasurement === adjusted);
        // Preserve the producer's binary64 grouping. No clamping or epsilon on the ceiling decision.
        if (adjusted)
            internalTP = targetTP - (Math.max(0, peak - Math.min(targetTP, -1)) + .02);
        need(internalTP >= -9 && internalTP <= 0 && finite(codec.internalTruePeakDbtp, -9, 0) === internalTP);
        if (hasHeadroomMeasurement)
            offset = applyMeasurement(codec.applyMeasurement, offset, targetI, false).offset;
        need(encoding.loudnessProbeEncodeCount === 1);
    }
    need(encoding.measurementPassCount === 1 + Number(hasCalibration) + Number(codecPolicy) + Number(hasHeadroomMeasurement));
    // Only the paired codec policy may change the internal TP; user targets and measured gains stay fixed.
    const filter = loudness.applyFilter;
    if (typeof filter !== 'string' || filter.length > 2048)
        fail();
    const fields = filter.split(':');
    need(fields.length === 10 && fields[8] === 'linear=true' && fields[9] === 'print_format=json');
    const field = (index, prefix) => {
        const text = required(fields[index]);
        need(text.startsWith(prefix));
        return text.slice(prefix.length);
    };
    const serializedOffset = field(7, 'offset=');
    const offsetMatches = corrected || adjusted ? sixDecimals(serializedOffset, offset) : serializedOffset === measured.target_offset;
    const serializedTP = field(1, 'TP=');
    const peakMatches = adjusted ? sixDecimals(serializedTP, internalTP) : measurement(serializedTP) === targetTP;
    need(measurement(field(0, 'loudnorm=I=')) === targetI && peakMatches
        && measurement(field(2, 'LRA=')) === targetLRA
        && field(3, 'measured_I=') === measured.input_i && field(4, 'measured_TP=') === measured.input_tp
        && field(5, 'measured_LRA=') === measured.input_lra && field(6, 'measured_thresh=') === measured.input_thresh
        && offsetMatches);
}
function sourcePcmInput(audio, request, codec) {
    if (audio.sourceTailPadding === null)
        return row(request.source);
    const completion = exact(row(audio.sourceTailPadding).nativeCompletion, ['pcmCodec', 'inputWav', 'outputWav', 'completedPcmSha256']);
    need(completion.pcmCodec === codec);
    hash(completion.completedPcmSha256);
    for (const key of ['inputWav', 'outputWav']) {
        const ref = exact(completion[key], ['path', 'sha256']);
        need(typeof ref.path === 'string' && ref.path.startsWith('/') && !ref.path.includes('\0'));
        hash(ref.sha256);
    }
    return row(completion.outputWav);
}
/** Source-copy is a distinct validated delivery operation, never an encoder fallback. */
export function verifySourceCopy(dataValue, requestValue) {
    const data = row(dataValue), request = row(requestValue), settings = row(data.settings), output = row(settings.outputEncoding ?? {});
    if (output.codec !== 'source-copy') {
        need(row(data.encoding).sourceCopy === undefined);
        return undefined;
    }
    need(canonical(output) === canonical(row(request.editing).outputEncoding));
    need(output.bitDepth === undefined && output.videoBitrateBps === undefined && output.maxFileBytes === undefined
        && (output.audioCodec === undefined || output.audioCodec === 'source-pcm'));
    const sound = row(settings.audio), encoding = row(data.encoding), copy = row(encoding.sourceCopy);
    need(settings.pause === 'preserve' && (settings.speed ?? 1) === 1 && row(settings.color).mode === 'original'
        && settings.crop === undefined && settings.outputSize === undefined && sound.originalEnabled === true && sound.originalVolume === 1
        && row(sound.music).mode === 'none' && row(sound.loudness).enabled === false && list(data.cuts).length === 0
        && data.integratedSubtitle === null && row(data.audio).sourceTailPadding === null);
    const snapshot = row(request.snapshot), ingest = row(snapshot.ingest), params = row(row(ingest.normalization).parameters);
    need(list(snapshot.targets).every(t => row(t).kind !== 'subtitle') && copy.policy === 'ORIGINAL_VIDEO_PACKETS_NATIVE_PCM');
    sameSource(copy.originalSource, ingest.originalSource);
    need(copy.videoStreamIndex === params.videoStreamIndex && params.appliedRotationDegrees === 0);
    const segments = list(data.segments).map(row);
    need(segments.length === 1);
    const segment = required(segments[0]);
    need(copy.sourceStartFrame === segment.sourceStartFrame && copy.sourceEndFrame === segment.sourceEndFrame
        && copy.startSeconds === segment.sourceStartSeconds && copy.endSeconds === segment.sourceEndSeconds);
    hash(copy.originalClockSha256);
    const packets = exact(copy.originalPackets, ['sha256', 'packets', 'payloadBytes']);
    hash(packets.sha256);
    int(packets.payloadBytes, 1);
    need(int(packets.packets, 1) === int(segment.outputEndFrame, 1)
        && canonical(copy.outputPackets) === canonical(packets));
    const original = row(copy.originalVideo), final = row(copy.outputVideo);
    const video = row(row(data.singleFinal).video), technical = row(row(data.qc).technical);
    need(['h264', 'hevc'].includes(String(original.codec_name)) && original.index === copy.videoStreamIndex
        && typeof original.profile === 'string' && typeof original.pix_fmt === 'string'
        && typeof original.extradata_hash === 'string' && /^SHA256:[a-f0-9]{64}$/.test(original.extradata_hash));
    for (const key of ['codec_name', 'profile', 'pix_fmt', 'width', 'height', 'extradata_hash'])
        need(original[key] === final[key]);
    need(original.width === video.width && original.height === video.height
        && original.width === params.width && original.height === params.height
        && Number(original.start_time) === 0 && Number(final.start_time) === 0
        && ['1:1', undefined].includes(original.sample_aspect_ratio) && final.sample_aspect_ratio === original.sample_aspect_ratio
        && Number(final.nb_frames) === packets.packets
        && technical.videoCodec === original.codec_name && technical.videoProfile === original.profile && technical.pixelFormat === original.pix_fmt);
    const pixels = exact(copy.originalPixels, ['sha256', 'bytes', 'pixelFormat']);
    hash(pixels.sha256);
    need(['yuv420p', 'yuv420p10le'].includes(original.pix_fmt) && pixels.pixelFormat === original.pix_fmt
        && int(pixels.bytes, 1) === Number(original.width) * Number(original.height) * packets.packets * (original.pix_fmt === 'yuv420p10le' ? 3 : 1.5)
        && canonical(copy.outputPixels) === canonical(pixels));
    const tags = (v) => Object.fromEntries(['color_primaries', 'color_transfer', 'color_space', 'color_range'].map(k => [k, v[k] ?? 'unknown']));
    need(canonical(tags(original)) === canonical(tags(final)) && canonical(row(data.color).output) === canonical(tags(original))
        && row(data.color).rangePolicy === 'ORIGINAL_PACKETS_PRESERVED');
    need(encoding.finalEncodeCount === 0 && encoding.finalRemuxCount === 1 && encoding.encoder === 'copy'
        && encoding.audio === 'SOURCE_PCM' && encoding.ingestEncodeCount === null
        && canonical(encoding.attempts) === canonical([{ encoder: 'copy', status: 'SUCCEEDED' }]));
    return copy;
}
/** Fixed r4 graph/command templates only; callers supply authenticated text and command records. */
function selectionAudioGraph(item, selection, rate, source, target) {
    const start = int(item.sourceStartSample), end = int(item.sourceEndSample, start + 1);
    const cut = (a, b, label, silent = false) => `[${source}]atrim=start_sample=${a}:end_sample=${b}`
        + ',asetpts=PTS-STARTPTS' + (silent ? ',volume=0:precision=double' : '') + '[' + label + ']';
    if (selection === undefined || row(selection).mode !== 'keep-words') {
        need(!Object.hasOwn(item, 'selectionRanges'));
        return [cut(start, end, target)];
    }
    const sample = (value) => {
        const [n, d] = decimal(finite(value, 0, Number.MAX_SAFE_INTEGER));
        return int(Number(roundEven(n * BigInt(rate), d)));
    };
    const expected = list(row(selection).ranges).map((value) => {
        const range = row(value);
        return [Math.max(start, sample(range.startSeconds)), Math.min(end, sample(range.endSeconds))];
    }).filter(([a, b]) => a < b);
    need(canonical(item.selectionRanges) === canonical(expected));
    const pieces = [];
    let cursor = start;
    for (const [left, right] of expected) {
        if (cursor < left)
            pieces.push([cursor, left, true]);
        pieces.push([left, right, false]);
        cursor = right;
    }
    if (cursor < end)
        pieces.push([cursor, end, true]);
    const [first] = pieces;
    if (pieces.length === 1 && first)
        return [cut(first[0], first[1], target, first[2])];
    const graph = pieces.map(([a, b, silent], i) => cut(a, b, `${target}w${i}`, silent));
    graph.push(pieces.map((_, i) => `[${target}w${i}]`).join('') + `concat=n=${pieces.length}:v=0:a=1[${target}]`);
    return graph;
}
export function verifyAudioTailGraph(dataValue, requestValue, graphText, commands, boundPauseWords) {
    const data = row(dataValue), request = row(requestValue);
    if (audioTailClockPolicy(row(request.snapshot).rendererIdentity) !== 'codec-peak-v1')
        return;
    verifyNormalization(data, 'codec-peak-v1', request);
    verifyAutoEditorPlan(data, request, commands, boundPauseWords);
    const audio = row(data.audio), loudness = row(audio.loudness), sound = row(row(data.settings).audio);
    const targets = row(sound.loudness), music = row(sound.music), encoding = row(data.encoding);
    const parts = (text) => {
        if (typeof text !== 'string')
            fail();
        const result = text.trim().split(';').map(item => item.trim());
        need(result.every(item => item.length > 0));
        return result;
    };
    const graph = parts(graphText), normalized = loudness.status === 'MEASURED_FIRST_PASS';
    const { outputSize: requestedSize, crop: requestedCrop, outputAspectRatio: aspect } = row(data.settings);
    need(aspect === row(request.editing ?? {}).outputAspectRatio);
    if (requestedSize !== undefined || requestedCrop !== undefined || aspect !== undefined) {
        const source = row(row(row(row(request.snapshot).ingest).normalization).parameters);
        let sw = int(source.width, 1, 4096), sh = int(source.height, 1, 4096), suffix = '';
        if (requestedCrop !== undefined) {
            const r = exact(requestedCrop, ['x', 'y', 'width', 'height']);
            for (const key of ['x', 'y', 'width', 'height'])
                need(typeof r[key] === 'number' && Number.isFinite(r[key]) && r[key] >= 0 && r[key] <= 1);
            const x = r.x, y = r.y, w = r.width, h = r.height;
            need(w > 0 && h > 0 && x + w <= 1 && y + h <= 1);
            const left = 2 * Math.floor(sw * x / 2), top = 2 * Math.floor(sh * y / 2);
            sw = 2 * Math.floor(sw * w / 2);
            sh = 2 * Math.floor(sh * h / 2);
            need(sw >= 2 && sh >= 2);
            suffix += `,crop=${sw}:${sh}:${left}:${top}`;
        }
        let fitted = [sw, sh], width = Math.max(sw, sh), height = width;
        if (requestedSize !== undefined) {
            const size = exact(requestedSize, ['width', 'height']);
            width = int(size.width, 160, 4096);
            height = int(size.height, 120, 4096);
            need(width % 2 === 0 && height % 2 === 0);
        }
        if (aspect !== undefined) {
            need(aspect === '4:3' || aspect === '9:16');
            const [rw, rh] = aspect === '4:3' ? [4, 3] : [9, 16];
            let unit = 2 * Math.floor(Math.min(width / (2 * rw), height / (2 * rh)));
            if (requestedSize === undefined)
                unit = Math.max(unit, 2 * Math.ceil(Math.max(160 / (2 * rw), 120 / (2 * rh))));
            fitted = [rw * unit, rh * unit];
            suffix += `,scale=${fitted[0]}:${fitted[1]}:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad=${fitted[0]}:${fitted[1]}:(ow-iw)/2:(oh-ih)/2:black`;
        }
        else if (requestedSize !== undefined) {
            const w = BigInt(width), h = BigInt(height), bw = BigInt(sw), bh = BigInt(sh);
            fitted = w * bh <= h * bw ? [width, 2 * Number(bh * w / (2n * bw))] : [2 * Number(bw * h / (2n * bh)), height];
            suffix += `,scale=${fitted[0]}:${fitted[1]}:reset_sar=1`;
        }
        need(fitted[0] >= 160 && fitted[1] >= 120);
        const video = row(row(data.singleFinal).video), visual = graph.filter(line => line.startsWith('[vcut]'));
        need(video.width === fitted[0] && video.height === fitted[1] && visual.length === 1 && visual[0]?.endsWith(suffix + '[visual]'));
    }
    const spec = editingOutputAudio(request), pcmInput = spec.pcm ? sourcePcmInput(audio, request, spec.codec) : undefined;
    const apply = normalized ? loudness.applyFilter : 'anull';
    need(typeof apply === 'string' && graph.at(-1) === `[mixed]${apply},aresample=${spec.rate},asetpts=N/SR/TB[aout]`);
    need(graph.join(';').split('[mixed]').length === 3 && graph.join(';').split('[aout]').length === 2);
    const speed = finite(row(data.settings).speed ?? 1, .25, 4), stretched = speed !== 1;
    const mapping = list(audio.sampleMapping).map(row), selection = row(request.editing ?? {}).selection;
    const cut = stretched ? ['[1:a:0]anull[acut]'] : mapping.flatMap((item, i) => selectionAudioGraph(item, selection, int(audio.sampleRate, 8000, 192000), '1:a:0', `a${i}`));
    if (!stretched)
        cut.push(mapping.map((_, i) => `[a${i}]`).join('') + `concat=n=${mapping.length}:v=0:a=1[acut]`);
    const mixLength = cut.length + (music.mode === 'selected' ? 3 : 2);
    need(graph.length > mixLength);
    const mix = graph.slice(-mixLength - 1, -1);
    need((stretched ? mix[0] === '[1:a:0]anull[acut]' : mix[0]?.startsWith('[1:a:0]atrim=start_sample=')) && mix.at(-1) === (music.mode === 'selected'
        ? '[original][music]amix=inputs=2:normalize=0:duration=first:dropout_transition=0[mixed]' : '[original]anull[mixed]'));
    if (spec.pcm) {
        const gain = (line, prefix, suffix, value) => {
            need(line.startsWith(prefix) && line.endsWith(suffix));
            const measured = Number(line.slice(prefix.length, -suffix.length));
            need(Number.isFinite(measured) && measured === value);
        };
        const offset = cut.length;
        gain(required(mix[offset]), '[acut]volume=', ':precision=double[original]', audio.originalGain);
        if (music.mode === 'selected')
            gain(required(mix[offset + 1]), '[2:a:0]volume=', ':precision=double[music]', audio.musicGain);
    }
    if ((spec.pcm || row(row(request.editing ?? {}).selection ?? {}).mode === 'keep-words') && !stretched) {
        need(canonical(mix.slice(0, cut.length)) === canonical(cut));
    }
    if (commands === undefined)
        return; // Internal receipt views have no result; public consumers pass its actual commands.
    const records = list(commands).map(row), ffmpeg = row(row(data.runtime).ffmpeg).path;
    need(typeof ffmpeg === 'string' && ffmpeg.startsWith('/'));
    function stage(name, mandatory) {
        const found = records.filter(item => item.stage === `editing-${name}`);
        need(found.length === Number(mandatory));
        if (!mandatory)
            return undefined;
        const record = required(found[0]);
        let argv = list(record.argv);
        if (row(request.execution ?? {}).progressTimeoutMs !== undefined) {
            need(canonical(argv.slice(1, 4)) === canonical(['-progress', 'pipe:2', '-nostats']));
            argv = [argv[0], ...argv.slice(4)];
        }
        need(record.exitCode === 0 && record.timedOut === false && argv[0] === ffmpeg);
        if (!argv.every(value => typeof value === 'string' && !value.includes('\0')))
            fail();
        return argv;
    }
    const values = (argv, flag) => argv.flatMap((value, index) => value === flag ? [required(argv[index + 1])] : []);
    const one = (argv, flag, expected) => { need(canonical(values(argv, flag)) === canonical([expected])); };
    const outputEncoding = row(data.settings).outputEncoding === undefined ? undefined : row(row(data.settings).outputEncoding);
    const videoCodec = outputEncoding?.codec ?? 'h264', depth = outputEncoding?.bitDepth ?? 8, copy = verifySourceCopy(data, request);
    need(copy ? encoding.encoder === 'copy' : videoCodec === 'hevc' ? encoding.encoder === 'hevc_videotoolbox' : encoding.encoder === 'h264_videotoolbox' || encoding.encoder === 'libopenh264');
    const encoder = encoding.encoder;
    need(typeof encoder === 'string');
    const videoIndex = copy ? int(copy.videoStreamIndex) : undefined;
    const final = stage(copy ? 'final-copy' : `final-encode-${encoder}`, true);
    need(records.filter(item => typeof item.stage === 'string' && item.stage.startsWith('editing-final-encode-') && item.exitCode === 0).length === (copy ? 0 : 1));
    one(final, '-filter_complex_script', row(row(data.singleFinal).graph).path);
    need(!['-filter_complex', '-af', '-filter:a', '-an', '-vn'].some(flag => final.includes(flag)));
    need(canonical(values(final, '-map')) === canonical([copy ? `2:${videoIndex}` : '[vout]', '[aout]']));
    one(final, '-c:a', spec.codec);
    one(final, '-ar', String(spec.rate));
    if (spec.pcm) {
        one(final, '-ac', String(spec.channels));
        need(values(final, '-b:a').length === 0 && String(encoding.outputPath).endsWith('.mov'));
    }
    else
        one(final, '-b:a', '192k');
    one(final, '-c:v', encoding.encoder);
    if (outputEncoding && !copy) {
        one(final, '-profile:v', videoCodec === 'hevc' ? (depth === 10 ? 'main10' : 'main') : 'high');
        one(final, '-pix_fmt', depth === 10 ? 'yuv420p10le' : 'yuv420p');
        if (videoCodec === 'hevc')
            one(final, '-tag:v', 'hvc1');
        if (outputEncoding.maxFileBytes !== undefined) {
            need(outputEncoding.videoBitrateBps === undefined);
            const maximum = int(outputEncoding.maxFileBytes, 1), duration = finite(row(list(data.segments).at(-1)).outputEndSeconds, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER);
            const audioBps = spec.pcm ? spec.rate * required(spec.channels) * spec.width * 8 : 192000;
            const bps = Math.min(200000000, Math.floor((maximum - 16384) * 8 * .9 / duration - audioBps));
            need(bps >= 100000);
            const budget = exact(encoding.fileSizeBudget, ['policy', 'maxFileBytes', 'durationSeconds', 'containerReserveBytes', 'headroomFraction', 'audioBitrateBps', 'videoBitrateBps', 'actualFileBytes']);
            need(budget.policy === 'MAX_BYTES_SINGLE_FINAL_ENCODE' && budget.maxFileBytes === maximum && budget.durationSeconds === duration && budget.containerReserveBytes === 16384 && budget.headroomFraction === .1 && budget.audioBitrateBps === audioBps && budget.videoBitrateBps === bps);
            const artifact = row(list(data.artifacts).find(x => row(x).role === 'final-video'));
            need(int(budget.actualFileBytes, 1, maximum) === int(artifact.bytes, 1, maximum));
            one(final, '-b:v', String(bps));
            one(final, '-maxrate', String(Math.round(bps * 4 / 3)));
            one(final, '-bufsize', String(bps * 2));
        }
        else
            need(encoding.fileSizeBudget === undefined);
        if (outputEncoding.videoBitrateBps !== undefined) {
            const bps = int(outputEncoding.videoBitrateBps, 100000, 200000000);
            one(final, '-b:v', String(bps));
            one(final, '-maxrate', String(Math.round(bps * 4 / 3)));
            one(final, '-bufsize', String(bps * 2));
        }
    }
    need(final.at(-1) === encoding.outputPath);
    const finalInputs = values(final, '-i'), inputCount = copy || music.mode === 'selected' ? 3 : 2;
    const subtitleInput = data.integratedSubtitle && list(row(data.integratedSubtitle).cues).length > 0 ? 1 : 0;
    need(finalInputs.length === inputCount + subtitleInput && finalInputs[0] === row(request.source).path
        && finalInputs.every(path => typeof path === 'string' && path.startsWith('/')));
    if (copy) {
        need(graph.length === mixLength + 1 && finalInputs[2] === row(copy.originalSource).path);
        need(values(final, '-ss').length === 1 && Number(values(final, '-ss')[0]) === copy.startSeconds && values(final, '-t').length === 1 && Number(values(final, '-t')[0]) === row(data.after).durationSeconds);
        one(final, '-avoid_negative_ts', 'disabled');
        one(final, '-movflags', '+faststart');
        need(canonical(final) === canonical([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', '-n', '-filter_complex_threads', '1',
            '-i', row(request.source).path, '-i', required(pcmInput).path, '-ss', values(final, '-ss')[0], '-i', row(copy.originalSource).path,
            '-filter_complex_script', row(row(data.singleFinal).graph).path, '-map', `2:${videoIndex}`, '-map', '[aout]',
            '-c:v', 'copy', '-c:a', spec.codec, '-ar', String(spec.rate), '-ac', String(spec.channels), '-t', values(final, '-t')[0],
            '-avoid_negative_ts', 'disabled', '-movflags', '+faststart', encoding.outputPath]));
        need(!['-r', '-fps_mode', '-frames:v', '-pix_fmt', '-profile:v', '-b:v', '-bsf:v'].some(flag => final.includes(flag)));
        const ffprobe = row(row(data.runtime).ffprobe).path;
        for (const [name, path] of [['copy-original-probe', row(copy.originalSource).path], ['copy-original-clock', row(copy.originalSource).path], ['copy-original-packets', row(copy.originalSource).path], ['copy-output-packets', encoding.outputPath]]) {
            const matches = records.filter(item => item.stage === 'editing-' + name);
            need(matches.length === 1);
            const item = required(matches[0]), args = list(item.argv);
            need(item.exitCode === 0 && item.timedOut === false && args[0] === ffprobe && args.at(-1) === path);
            if (name.endsWith('packets'))
                need(args.includes('-show_packets') && args.includes('-show_data_hash') && args.includes('sha256'));
        }
        for (const [name, path, map] of [['copy-original-pixels', row(copy.originalSource).path, `0:${videoIndex}`], ['copy-output-pixels', encoding.outputPath, '0:v:0']]) {
            const args = stage(name, true);
            one(args, '-i', path);
            one(args, '-map', map);
            one(args, '-pix_fmt', row(copy.originalPixels).pixelFormat);
            one(args, '-f', 'rawvideo');
            one(args, '-fps_mode', 'passthrough');
            need(args.at(-1) === '-' && args.includes('-xerror'));
            if (name === 'copy-original-pixels')
                one(args, '-vf', `trim=start_frame=${int(copy.sourceStartFrame)}:end_frame=${int(copy.sourceEndFrame)},setpts=PTS-STARTPTS`);
            else
                need(values(args, '-vf').length === 0);
        }
    }
    const speedCommand = stage('speed-audio', stretched);
    if (stretched) {
        const stretch = row(audio.timeStretch), input = row(spec.pcm ? stretch.inputSource : stretch.inputWav), flush = row(stretch.flushWav), output = row(stretch.outputWav);
        need(finalInputs[1] === output.path);
        one(final, '-frames:v', String(row(row(data.qc).technical).frameCount));
        one(final, '-r', row(row(data.qc).technical).frameRate);
        one(final, '-fps_mode', 'cfr');
        const [n, d = '1'] = String(row(row(data.qc).technical).frameRate).split('/');
        const visual = graph.filter(line => line.startsWith('[vcut]'));
        const framePts = `N*${d}/${n}/TB`;
        // Retained revisions use the original expression.
        need(visual.length === 1 && [`ceil(${framePts})`, framePts].some(pts => visual[0]?.startsWith(`[vcut]setpts=${pts},`)));
        const native = stage('native-audio', true);
        one(native, '-i', row(request.source).path);
        one(native, '-c:a', 'pcm_s16le');
        const expectedInput = spec.pcm ? required(pcmInput).path : audio.sourceTailPadding === null ? native.at(-1) : String(native.at(-1)).replace(/source-audio\.wav$/u, 'source-audio-completed.wav');
        need(input.path === expectedInput);
        if (spec.pcm)
            need(input.sha256 === required(pcmInput).sha256);
        else if (audio.sourceTailPadding !== null)
            need(input.sha256 === row(audio.sourceTailPadding).completedWavSha256);
        need(canonical(speedCommand) === canonical([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', '-n', '-filter_complex_threads', '1',
            '-i', input.path, '-i', flush.path, '-filter_complex', stretch.filter, '-map', '[speed]', '-vn',
            '-ar', String(audio.sampleRate), '-ac', String(audio.channels), '-c:a', spec.pcm ? spec.codec : 'pcm_s16le', output.path]));
    }
    if (spec.pcm) {
        if (!stretched)
            need(finalInputs[1] === required(pcmInput).path);
        const completionCommand = stage('native-source-audio', audio.sourceTailPadding !== null);
        if (completionCommand) {
            const completion = row(row(audio.sourceTailPadding).nativeCompletion), native = stage('native-audio', true), base = String(native.at(-1));
            need(base.endsWith('/source-audio.wav') && row(completion.inputWav).path === base.replace(/source-audio\.wav$/u, 'source-audio-native.wav')
                && required(pcmInput).path === base.replace(/source-audio\.wav$/u, 'source-audio-native-completed.wav'));
            need(canonical(completionCommand) === canonical([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', '-n', '-i', row(request.source).path,
                '-map', '0:a:0', '-vn', '-c:a', spec.codec, row(completion.inputWav).path]));
        }
        const musicCommand = stage('selected-music-native', music.mode === 'selected');
        if (musicCommand) {
            one(musicCommand, '-i', row(audio.music).path);
            one(musicCommand, '-c:a', spec.codec);
            one(musicCommand, '-ar', String(spec.rate));
            one(musicCommand, '-ac', String(spec.channels));
            need(musicCommand.at(-1) === finalInputs[2]);
        }
        if (stretched) {
            const analysis = stage('speed-analysis', true), stretch = row(audio.timeStretch);
            one(analysis, '-i', row(stretch.outputWav).path);
            one(analysis, '-c:a', 'pcm_s16le');
            need(analysis.at(-1) === row(stretch.analysisWav).path);
        }
    }
    // The formal codec is bound to the requested encoding, or the verified
    // source-copy packet/pixel proof. Only its browser derivative is transcoded.
    const previewCodec = copy ? row(copy.originalVideo).codec_name : videoCodec, hevc = previewCodec === 'hevc';
    if (outputEncoding)
        need(row(row(data.qc).technical).videoCodec === previewCodec);
    const preview = stage('after-browser-preview', true), previews = list(data.artifacts).map(row);
    const afters = previews.filter(item => item.role === 'after-editing-video'), befores = previews.filter(item => item.role === 'before-editing-video');
    need(afters.length === 1 && befores.length === 1);
    const after = required(afters[0]), before = required(befores[0]), finalVideo = row(row(data.singleFinal).video);
    need(after.parentSha256 === finalVideo.sha256 && before.parentSha256 === row(request.source).sha256);
    function previewPath(item) {
        const path = item.path;
        need(typeof path === 'string' && !path.startsWith('/') && !path.split('/').some(part => !part || part === '.' || part === '..'));
        need(typeof request.outputRoot === 'string');
        return request.outputRoot + '/' + path;
    }
    const color = row(row(data.color).output), colorFlags = [];
    if (hevc) {
        for (const [key, flag] of [['color_primaries', '-color_primaries'], ['color_transfer', '-color_trc'], ['color_space', '-colorspace'], ['color_range', '-color_range']]) {
            const value = color[key];
            if (!['unknown', 'unspecified', null].includes(value)) {
                need(typeof value === 'string');
                colorFlags.push(flag, value);
            }
        }
        if (color.color_range === 'tv' && ['color_primaries', 'color_transfer', 'color_space'].every(key => ['unknown', 'unspecified', null].includes(color[key])))
            colorFlags.push('-bsf:v', 'h264_metadata=colour_primaries=2:transfer_characteristics=2:matrix_coefficients=2:video_full_range_flag=0');
    }
    need(canonical(preview) === canonical([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', '-n', '-i', encoding.outputPath,
        '-map', '0:v:0', '-map', '0:a:0', ...(hevc ? ['-c:v', 'libopenh264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-b:v', '8M', ...colorFlags] : ['-c:v', 'copy']),
        ...(spec.pcm ? ['-c:a', 'aac', '-ar', '48000', '-b:a', '192k'] : ['-c:a', 'copy']), '-movflags', '+faststart', previewPath(after)]));
    for (const [name, item] of [['before', before], ['after', after]])
        need(canonical(stage(name + '-preview-full-decode', true)) === canonical([ffmpeg, '-hide_banner', '-nostdin', '-v', 'error', '-xerror', '-err_detect', 'explode',
            '-i', previewPath(item), '-map', '0:v:0', '-map', '0:a:0', '-f', 'null', '-']));
    const inputs = finalInputs.slice(0, inputCount).flatMap(path => ['-i', path]);
    const base = [ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', ...inputs];
    const inline = (argv) => {
        const text = values(argv, '-filter_complex');
        need(text.length === 1);
        return required(text[0]);
    };
    const sameMix = (text, suffix) => {
        const segments = parts(text), last = required(segments.at(-1));
        need(canonical(segments.slice(0, -1)) === canonical(mix) && last.startsWith('[mixed]') && last.endsWith(suffix));
        return last.slice('[mixed]'.length, -suffix.length);
    };
    if (row(row(data.qc).technical).loudnessMeasurementStatus === 'NOT_REQUESTED') {
        need(targets.enabled === false);
        stage('final-loudness-measure', false);
    }
    const measure = stage('loudness-measure', targets.enabled === true);
    const initial = stage('loudness-apply-measure', Object.hasOwn(loudness, 'dynamicCalibration'));
    const probe = stage('loudness-codec-probe', normalized), codecMeasure = stage('loudness-codec-measure', normalized);
    const codec = normalized ? row(loudness.codecPeakCalibration) : undefined;
    const headroom = stage('loudness-headroom-apply-measure', codec?.ceilingAdjusted === true);
    const analysis = (argv) => {
        const text = inline(argv);
        need(canonical(argv) === canonical([...base, '-filter_complex', text, '-map', '[measure]', '-vn', '-f', 'null', '-']));
        return sameMix(text, '[measure]');
    };
    const userOptions = (text) => {
        const fields = text.split(':');
        need(fields.length === 4 && fields[3] === 'print_format=json');
        for (const [index, prefix, target] of [[0, 'loudnorm=I=', targets.integratedLufs], [1, 'TP=', targets.truePeakDbtp], [2, 'LRA=', targets.lra]]) {
            const field = required(fields[index]);
            need(field.startsWith(prefix) && measurement(field.slice(prefix.length)) === target);
        }
    };
    if (measure)
        userOptions(analysis(measure));
    if (!normalized)
        return;
    need(probe && codecMeasure && codec);
    const measured = row(loudness.measured), finalFields = apply.split(':');
    const firstOffset = measurement(measured.target_offset);
    const calibration = loudness.dynamicCalibration ? row(loudness.dynamicCalibration) : undefined;
    const initialOffset = calibration ? calibration.appliedOffsetDb : firstOffset;
    const matchesApply = (text, tp, fixedTP, offset, fixedOffset) => {
        const fields = text.split(':'), peak = required(fields[1]), adjustment = required(fields[7]);
        need(fields.length === finalFields.length && fields.every((value, index) => index === 1 || index === 7 || value === finalFields[index])
            && peak.startsWith('TP=') && adjustment.startsWith('offset='));
        const peakText = peak.slice(3), offsetText = adjustment.slice('offset='.length);
        need(fixedTP ? sixDecimals(peakText, tp) : measurement(peakText) === tp);
        need(fixedOffset ? sixDecimals(offsetText, offset) : offsetText === measured.target_offset);
    };
    if (initial)
        matchesApply(analysis(initial), targets.truePeakDbtp, false, firstOffset, false);
    const probeGraph = inline(probe);
    need(canonical(probe) === canonical([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', '-n', '-filter_complex_threads', '1',
        ...inputs, '-filter_complex', probeGraph, '-map', '[codecprobe]', '-vn', '-c:a', spec.codec, '-ar', String(spec.rate), ...(spec.pcm ? ['-ac', String(spec.channels)] : ['-b:a', '192k']),
        '-f', spec.pcm ? 'mov' : 'mp4', codec.probePath]));
    matchesApply(sameMix(probeGraph, `,aresample=${spec.rate},asetpts=N/SR/TB[codecprobe]`), targets.truePeakDbtp, false, initialOffset, calibration?.offsetCorrected === true);
    const options = values(codecMeasure, '-af');
    need(options.length === 1);
    userOptions(required(options[0]));
    need(canonical(codecMeasure) === canonical([ffmpeg, '-hide_banner', '-nostdin', '-v', 'info', '-i', codec.probePath,
        '-map', '0:a:0', '-af', options[0], '-f', 'null', '-']));
    if (headroom)
        matchesApply(analysis(headroom), codec.internalTruePeakDbtp, true, initialOffset, true);
}
export function editingSelectionFrames(value, fps, first, last) {
    if (value === undefined)
        return [[first, last]];
    const selection = exact(value, Object.hasOwn(row(value), 'frameRanges') ? ['frameRanges', 'mode', 'ranges'] : ['mode', 'ranges']);
    need(selection.mode === 'keep' || selection.mode === 'remove' || selection.mode === 'keep-words');
    if (selection.frameRanges !== undefined) {
        // A revision of a delivered version inherits that version's sealed integer half-open source frames;
        // re-deriving them from seconds would drift with the rounding rule. Same admission as the renderer.
        const sealed = list(selection.frameRanges), inherited = [];
        need(sealed.length > 0 && sealed.length <= 10000);
        for (const pair of sealed) {
            need(Array.isArray(pair) && pair.length === 2);
            const left = int(pair[0]), right = int(pair[1]), previous = inherited.at(-1);
            need(left >= first && right <= last && left < right && (previous === undefined || left > previous[1]));
            inherited.push([left, right]);
        }
        return inherited;
    }
    const ranges = list(selection.ranges);
    need(ranges.length > 0 && ranges.length <= 10000);
    let previous = first / fps;
    let selected = [];
    for (const value of ranges) {
        const range = exact(value, ['startSeconds', 'endSeconds']), a = finite(range.startSeconds, previous, last / fps), b = finite(range.endSeconds, a, last / fps);
        need(b > a);
        previous = b;
        const left = Math.max(first, selection.mode === 'keep' ? Math.ceil(a * fps - 1e-8) : Math.floor(a * fps + 1e-8));
        const right = Math.min(last, selection.mode === 'keep' ? Math.floor(b * fps + 1e-8) : Math.ceil(b * fps - 1e-8));
        need(left < right);
        const prior = selected.at(-1);
        if (prior && left <= prior[1])
            prior[1] = Math.max(prior[1], right);
        else
            selected.push([left, right]);
    }
    if (selection.mode === 'remove') {
        const kept = [];
        let end = first;
        for (const [from, to] of selected) {
            if (from > end)
                kept.push([end, from]);
            end = to;
        }
        if (last > end)
            kept.push([end, last]);
        selected = kept;
    }
    need(selected.length > 0);
    return selected;
}
export function verifyAudioTailClock(dataValue, requestValue, boundAnalysisSamples) {
    const data = row(dataValue), request = row(requestValue), snapshot = row(request.snapshot);
    if (request.pauseAsr !== undefined)
        need(row(row(data.autoEditor).wordBinding).samples === int(boundAnalysisSamples, 1, 19200001));
    const policy = audioTailClockPolicy(snapshot.rendererIdentity);
    if (row(data.settings).outputEncoding !== undefined) {
        const output = row(row(data.settings).outputEncoding), technical = row(row(data.qc).technical), encoding = row(data.encoding);
        const copy = verifySourceCopy(data, request);
        if (!copy) {
            need((output.codec === 'h264' || output.codec === 'hevc') && (output.bitDepth === undefined || output.bitDepth === 8 || output.bitDepth === 10) && !(output.codec === 'h264' && output.bitDepth === 10));
            need(technical.videoCodec === output.codec && technical.pixelFormat === (output.bitDepth === 10 ? 'yuv420p10le' : 'yuv420p') && technical.videoProfile === (output.codec === 'h264' ? 'High' : output.bitDepth === 10 ? 'Main 10' : 'Main'));
            need(output.codec === 'hevc' ? encoding.encoder === 'hevc_videotoolbox' : encoding.encoder === 'h264_videotoolbox' || encoding.encoder === 'libopenh264');
        }
        const color = row(data.color), inputColor = row(color.input), outputColor = row(color.output);
        const parameters = row(row(row(snapshot.ingest).normalization).parameters), tags = row(parameters.colorTags);
        const expectedColor = { color_primaries: tags.primaries ?? 'unknown', color_transfer: tags.transfer ?? 'unknown', color_space: tags.matrix ?? 'unknown', color_range: tags.range ?? 'unknown' };
        need(canonical(inputColor) === canonical(expectedColor) && color.inputPixelFormat === parameters.pixelFormat);
        const limitedDefault = output.codec === 'hevc' && ['unknown', 'unspecified', null].includes(inputColor.color_range);
        if (limitedDefault)
            need(['yuv420p', 'yuv420p10le'].includes(String(parameters.pixelFormat)));
        if (!copy) {
            need(color.rangePolicy === (limitedDefault ? 'HEVC_LIMITED_RANGE_DEFAULT' : 'PRESERVE'));
            need(canonical(outputColor) === canonical(limitedDefault ? { ...expectedColor, color_range: 'tv' } : expectedColor));
        }
    }
    verifyNormalization(data, policy, request);
    const audio = row(data.audio), comparison = row(data.comparison), technical = row(row(data.qc).technical);
    const rate = int(audio.sampleRate, 8000, 192000), channels = int(audio.channels, 1, 8);
    const spec = editingOutputAudio(request);
    need(row(row(data.settings).outputEncoding ?? {}).audioCodec === row(row(request.editing ?? {}).outputEncoding ?? {}).audioCodec);
    need(audio.sampleCutRounding === 'nearest native sample ties to even' && audio.encoding === spec.label);
    if (spec.pcm)
        need(rate === spec.rate && channels === spec.channels && technical.audioCodec === spec.codec
            && technical.audioSampleRate === spec.rate && row(data.encoding).audio === spec.label);
    const rateText = comparison.frameRate;
    if (typeof rateText !== 'string' || rateText.length > 64 || !/^[1-9]\d*(?:\/[1-9]\d*)?$/u.test(rateText))
        fail();
    const [n, d = '1'] = rateText.split('/'), numerator = BigInt(required(n)), denominator = BigInt(d);
    need(numerator >= denominator && numerator <= 120n * denominator);
    const fps = Number(numerator) / Number(denominator);
    finite(fps, 1, 120);
    const speed = finite(row(data.settings).speed ?? 1, .25, 4), outputText = technical.frameRate;
    need(speed === (row(request.editing ?? {}).speed ?? 1));
    if (typeof outputText !== 'string' || outputText.length > 64 || !/^[1-9]\d*(?:\/[1-9]\d*)?$/u.test(outputText))
        fail();
    const [on, od = '1'] = outputText.split('/'), outputN = BigInt(required(on)), outputD = BigInt(od), [speedN, speedD] = decimal(speed);
    need(outputN * denominator * speedD === numerator * outputD * speedN);
    const outputFps = Number(outputN) / Number(outputD);
    const at = (frame) => int(Number(roundEven(BigInt(frame) * BigInt(rate) * denominator, numerator)));
    const segments = list(data.segments).map(row), mapping = list(audio.sampleMapping).map(row);
    if (row(data.settings).selection !== undefined) {
        const frames = int(row(row(row(row(snapshot.ingest).normalization).receipt).workingClockEvidence).frameCount, 1, Number.MAX_SAFE_INTEGER);
        const clip = request.clip === undefined ? undefined : row(request.clip);
        const first = clip ? Math.ceil(finite(clip.startSeconds, 0, frames / fps) * fps - 1e-8) : 0, last = clip ? Math.floor(finite(clip.endSeconds, first / fps, frames / fps) * fps + 1e-8) : frames;
        const kept = editingSelectionFrames(row(data.settings).selection, fps, first, last);
        const spans = [
            ...segments.map((s) => [int(s.sourceStartFrame), int(s.sourceEndFrame)]),
            ...list(data.cuts).map((value) => {
                const c = row(value);
                return [
                    Math.round(finite(c.sourceStartSeconds, 0, frames / fps) * fps),
                    Math.round(finite(c.sourceEndSeconds, 0, frames / fps) * fps),
                ];
            }),
        ].sort(([left], [right]) => left - right);
        let index = 0;
        for (const [from, to] of kept) {
            let end = from;
            let span = spans[index];
            while (span && span[0] < to) {
                need(span[0] === end && span[1] > span[0] && span[1] <= to);
                end = span[1];
                span = spans[++index];
            }
            need(end === to);
        }
        need(index === spans.length);
        if (row(data.settings).pause === 'preserve')
            need(list(data.cuts).length === 0);
    }
    need(segments.length > 0 && segments.length <= Number.MAX_SAFE_INTEGER && mapping.length === segments.length);
    let sourceFrame = 0, outputFrame = 0, outputSample = 0;
    const ranges = [];
    for (const [index, segment] of segments.entries()) {
        const a = int(segment.sourceStartFrame, 0, Number.MAX_SAFE_INTEGER), b = int(segment.sourceEndFrame, 0, Number.MAX_SAFE_INTEGER);
        const c = int(segment.outputStartFrame, 0, Number.MAX_SAFE_INTEGER), e = int(segment.outputEndFrame, 0, Number.MAX_SAFE_INTEGER);
        need(a >= sourceFrame && a < b && c === outputFrame && e - c === b - a);
        for (const [key, frame] of [['sourceStartSeconds', a], ['sourceEndSeconds', b], ['outputStartSeconds', c], ['outputEndSeconds', e]])
            need(Math.abs(finite(segment[key], 0, Number.MAX_SAFE_INTEGER) - frame / (key.startsWith('output') ? outputFps : fps)) <= 1e-8);
        const start = at(a), end = at(b), next = outputSample + end - start, item = required(mapping[index]);
        need(start < end && item.sourceStartSample === start && item.sourceEndSample === end
            && item.outputStartSample === outputSample && item.outputEndSample === next
            && item.expectedOutputStartSample === at(c) && item.expectedOutputEndSample === at(e));
        selectionAudioGraph(item, row(request.editing ?? {}).selection, rate, '0:a:0', `s${index}`);
        const startNumerator = BigInt(outputSample) * numerator - BigInt(c) * denominator * BigInt(rate);
        const endNumerator = BigInt(next) * numerator - BigInt(e) * denominator * BigInt(rate);
        const abs = (v) => v < 0n ? -v : v;
        need(abs(startNumerator) <= BigInt(rate) * denominator && abs(endNumerator) <= BigInt(rate) * denominator);
        need(Math.abs(finite(item.startDriftSeconds, -1 / fps, 1 / fps) - (outputSample / rate - c / fps)) <= 1e-8
            && Math.abs(finite(item.endDriftSeconds, -1 / fps, 1 / fps) - (next / rate - e / fps)) <= 1e-8);
        ranges.push({ start, end, sourceEnd: b });
        sourceFrame = b;
        outputFrame = e;
        outputSample = next;
    }
    const drift = BigInt(outputSample) * numerator - BigInt(outputFrame) * denominator * BigInt(rate);
    need((drift < 0n ? -drift : drift) * 50n <= BigInt(rate) * numerator);
    need((drift < 0n ? -drift : drift) * 50n * speedD <= BigInt(rate) * numerator * speedN);
    need(technical.frameCount === outputFrame
        && Math.abs(finite(row(data.after).durationSeconds, .001, Number.MAX_SAFE_INTEGER) - outputFrame / outputFps) <= .0201);
    if (speed === 1)
        need(audio.timeStretch === undefined);
    else {
        need(policy === 'codec-peak-v1');
        const stretch = exact(audio.timeStretch, ['policy', 'speed', 'factors', 'sourceSampleFrames', 'outputSampleFrames', 'flushSampleFrames', ...(spec.pcm ? ['inputSource', 'pcmCodec', 'analysisWav'] : ['inputWav']), 'flushWav', 'outputWav', 'filter', 'backgroundMusic']);
        need(stretch.policy === 'ATEMPO_FLUSH_THEN_EXACT_SAMPLES' && stretch.speed === speed && stretch.backgroundMusic === 'ORIGINAL_SPEED'
            && stretch.sourceSampleFrames === outputSample && stretch.flushSampleFrames === Number(roundEven(BigInt(rate), 2n)));
        const expectedSamples = Number(roundEven(BigInt(outputFrame) * BigInt(rate) * outputD, outputN));
        need(int(stretch.outputSampleFrames, 1) === expectedSamples);
        for (const key of [...(spec.pcm ? ['inputSource', 'analysisWav'] : ['inputWav']), 'flushWav', 'outputWav']) {
            const ref = exact(stretch[key], ['path', 'sha256']);
            need(typeof ref.path === 'string' && ref.path.startsWith('/') && !ref.path.includes('\0'));
            hash(ref.sha256);
        }
        if (spec.pcm) {
            const input = sourcePcmInput(audio, request, spec.codec);
            need(stretch.pcmCodec === spec.codec && row(stretch.inputSource).path === input.path && row(stretch.inputSource).sha256 === input.sha256);
        }
        const factors = [];
        let remaining = speed;
        while (remaining < .5) {
            factors.push(.5);
            remaining /= .5;
        }
        while (remaining > 2) {
            factors.push(2);
            remaining /= 2;
        }
        factors.push(remaining);
        need(canonical(stretch.factors) === canonical(factors));
        const text = stretch.filter;
        need(typeof text === 'string');
        const prefix = mapping.flatMap((item, i) => selectionAudioGraph(item, row(request.editing ?? {}).selection, rate, '0:a:0', `s${i}`));
        prefix.push(mapping.map((_, i) => `[s${i}]`).join('') + `[1:a:0]concat=n=${mapping.length + 1}:v=0:a=1[flush]`);
        const parts = text.split(';');
        need(parts.length === prefix.length + 1 && canonical(parts.slice(0, -1)) === canonical(prefix));
        const tail = required(parts.at(-1)), suffix = `,atrim=end_sample=${expectedSamples},asetpts=N/SR/TB[speed]`;
        need(tail.startsWith('[flush]') && tail.endsWith(suffix));
        const tempo = tail.slice('[flush]'.length, -suffix.length).split(',');
        need(tempo.length === factors.length);
        tempo.forEach((part, i) => { need(part.startsWith('atempo=')); need(Math.abs(measurement(part.slice(7)) - required(factors[i])) <= Number.EPSILON * 8); });
    }
    const fields = ['sampleAdjustment', 'sourceTailPadding', 'outputSampleClock'];
    if (policy === 'legacy') {
        need(fields.every(key => !Object.hasOwn(audio, key)));
        // Supported historical snapshots without ingest retain their original mapping checks.
        if (snapshot.ingest === undefined)
            return fps;
    }
    else {
        need(fields.every(key => Object.hasOwn(audio, key)));
        const clock = exact(audio.outputSampleClock, ['policy', 'sampleRate', 'originSamples']);
        need(clock.policy === 'POST_NORMALIZATION_SAMPLE_COUNT' && int(clock.sampleRate, 8000, 192000) === spec.rate && int(clock.originSamples, 0, 0) === 0);
        need(audio.sampleAdjustment === 'NONE' || audio.sampleAdjustment === 'SOURCE_EOF_SILENCE');
    }
    const ingest = row(snapshot.ingest), normalization = row(ingest.normalization), receipt = row(normalization.receipt);
    need(ingest.schemaVersion === 1 && receipt.schemaVersion === 1 && ['none', 'vfr-cfr', 'hdr-sdr-cfr', 'timeline-cfr'].includes(String(normalization.mode))
        && receipt.mode === normalization.mode && hash(receipt.sourceSha256) === hash(row(ingest.originalSource).sha256));
    const clock = row(ingest.clock), working = row(receipt.workingClock), evidence = row(receipt.workingClockEvidence);
    const pcm = row(receipt.audioEvidence), parameters = row(row(ingest.normalization).parameters), frameRate = row(clock.frameRate);
    const pcmCodec = parameters.nativePcmCodec ?? 'pcm_s16le';
    need(typeof pcmCodec === 'string' && ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le'].includes(pcmCodec) && pcm.pcmCodec === parameters.nativePcmCodec);
    need(parameters.nativePcmCodec !== 'pcm_s16le' && (!['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le'].includes(String(parameters.audioCodec)) || pcmCodec === parameters.audioCodec));
    const sampleWidth = pcmCodec === 'pcm_s16le' ? 2 : pcmCodec === 'pcm_s24le' ? 3 : 4;
    const absent = parameters.audioStreamIndex === null;
    if (absent)
        need(normalization.mode === 'timeline-cfr' && parameters.audioPolicy === 'synthesized-silence'
            && parameters.audioCodec === null && pcm.sourceAbsent === true && pcm.sourcePcmSha256 === null
            && pcm.sourceSampleFrames === 0 && rate === 48000 && channels === 1);
    else
        need(pcm.sourceAbsent === undefined);
    sameSource(request.source, ingest.workingSource);
    sameSource(data.source, request.source);
    sameSource(row(data.singleFinal).source, request.source);
    const sourceFrames = int(clock.frameCount, 1, Number.MAX_SAFE_INTEGER), original = int(pcm.sampleFrames, 1);
    const clockN = int(frameRate.numerator, 1), clockD = int(frameRate.denominator, 1);
    need(BigInt(clockN) * denominator === numerator * BigInt(clockD) && sourceFrames / fps <= Number.MAX_SAFE_INTEGER
        && evidence.frameCount === sourceFrames && clock.nativeAudioRate === rate && working.nativeAudioRate === rate
        && working.analysisSampleRate === 16000 && clock.analysisSampleRate === 16000
        && clock.videoOriginSeconds === 0 && clock.audioOriginSamples === 0
        && working.videoOriginSeconds === 0 && working.audioOriginSamples === 0
        && clock.videoStreamIndex === working.videoStreamIndex && clock.audioStreamIndex === working.audioStreamIndex
        && int(clock.videoStreamIndex, 0, 1023) !== int(clock.audioStreamIndex, 0, 1023)
        && hash(clock.id) === hash(receipt.clockId));
    const workingRate = row(working.frameRate), parameterRate = row(parameters.targetFrameRate);
    need(workingRate.numerator === clockN && workingRate.denominator === clockD
        && parameterRate.numerator === clockN && parameterRate.denominator === clockD);
    need(pcm.nativeAudioRate === rate && pcm.nativeAudioChannels === channels && parameters.nativeAudioRate === rate
        && parameters.nativeAudioChannels === channels && pcm.copyVerified === (normalization.mode !== 'timeline-cfr')
        && (normalization.mode === 'timeline-cfr'
            ? pcm.paddingVerified === true && pcm.originalSamplesPreserved === true && (absent || hash(pcm.sourcePcmSha256).length === 64)
                && hash(pcm.expectedPaddedPcmSha256) === hash(pcm.workingPcmSha256)
            : hash(pcm.sourcePcmSha256) === hash(pcm.workingPcmSha256))
        && BigInt(original) * BigInt(channels) * BigInt(sampleWidth) === BigInt(int(pcm.decodedBytes, 1, 0xffff0000))
        && hash(receipt.workingSha256) === hash(row(ingest.workingSource).sha256));
    if (normalization.mode === 'timeline-cfr') {
        const timeline = row(parameters.timeline);
        need(parameters.audioPolicy === (absent ? 'synthesized-silence' : sampleWidth === 2 ? 'pcm16-common-timeline' : 'pcm-source-common-timeline') && parameters.container === 'mov'
            && timeline.policy === (absent ? 'VIDEO_TIMELINE_SYNTHETIC_SILENCE' : 'COMMON_TIMELINE_NATIVE_PCM_PRESERVED')
            && int(timeline.workingFrames, 1, Number.MAX_SAFE_INTEGER) === sourceFrames
            && int(timeline.workingSampleFrames, 1) === original
            && int(timeline.sourceSampleFrames, absent ? 0 : 1) === int(pcm.sourceSampleFrames, absent ? 0 : 1)
            && int(timeline.audioPrefixSamples) + int(pcm.sourceSampleFrames, absent ? 0 : 1) + int(timeline.audioSuffixSamples) === original);
    }
    need(ranges.every(range => range.sourceEnd <= sourceFrames));
    if (policy === 'legacy' || audio.sampleAdjustment === 'NONE') {
        if (policy !== 'legacy')
            need(audio.sourceTailPadding === null);
        need(ranges.every(range => range.start >= 0 && range.start < range.end && range.end <= original));
        return fps;
    }
    const padding = exact(audio.sourceTailPadding, ['policy', 'sourceFrames', 'frameRate', 'sampleRate', 'channels',
        'declaredAudioDurationSeconds', 'analysisSamples', 'sourceTailGapSeconds', 'originalNativePcmSha256',
        'originalSamplesPerChannel', 'declaredSamplesPerChannel', 'paddedSamplesPerChannel', 'completedSamplesPerChannel',
        'paddingSeconds', 'maxPaddingSeconds', 'originalSamplesPreserved', 'placement', 'sourceSha256', 'originalWavSha256', 'completedWavSha256', ...(spec.pcm ? ['nativeCompletion'] : [])]);
    if (spec.pcm)
        sourcePcmInput(audio, request, spec.codec);
    need(padding.policy === 'DECLARED_SOURCE_EOF_SILENCE_NO_RETIME' && padding.placement === 'SOURCE_EOF_ONLY'
        && padding.originalSamplesPreserved === true && padding.sourceFrames === sourceFrames && padding.frameRate === rateText
        && padding.sampleRate === rate && padding.channels === channels && padding.originalSamplesPerChannel === original
        && hash(padding.sourceSha256) === hash(row(request.source).sha256)
        && hash(padding.originalNativePcmSha256) === hash(pcm.workingPcmSha256));
    hash(padding.originalWavSha256);
    hash(padding.completedWavSha256); // Audit references only; never reopen scratch.
    const completed = at(sourceFrames), missing = completed - original;
    need(missing > 0 && padding.completedSamplesPerChannel === completed && padding.paddedSamplesPerChannel === missing);
    int(padding.sourceFrames, 1, Number.MAX_SAFE_INTEGER);
    int(padding.sampleRate, 8000, 192000);
    int(padding.channels, 1, 8);
    int(padding.originalSamplesPerChannel, 1);
    int(padding.completedSamplesPerChannel, 1);
    int(padding.paddedSamplesPerChannel, 1);
    const gapNumerator = BigInt(sourceFrames) * denominator * BigInt(rate) - BigInt(original) * numerator;
    // Exact physical gap AND rounded native count must each fit 20ms and one frame.
    need(gapNumerator > 0n && gapNumerator * 50n <= BigInt(rate) * numerator
        && gapNumerator <= BigInt(rate) * denominator
        && BigInt(missing) * 50n <= BigInt(rate) && BigInt(missing) * numerator <= BigInt(rate) * denominator);
    const declaredDuration = finite(padding.declaredAudioDurationSeconds, 0, Number.MAX_SAFE_INTEGER);
    const [declaredN, declaredD] = decimal(declaredDuration), declared = int(padding.declaredSamplesPerChannel, 1);
    need(BigInt(declared) === roundEven(declaredN * BigInt(rate), declaredD) && Math.abs(original - declared) <= 1);
    const analysis = int(padding.analysisSamples, 1, 19200001), analysisDelta = BigInt(original) * 16000n - BigInt(analysis) * BigInt(rate);
    need((analysisDelta < 0n ? -analysisDelta : analysisDelta) <= BigInt(rate));
    if (boundAnalysisSamples !== undefined)
        need(analysis === int(boundAnalysisSamples, 1, 19200001));
    derived(padding.sourceTailGapSeconds, Number(gapNumerator) / Number(BigInt(rate) * numerator));
    derived(padding.paddingSeconds, missing / rate);
    derived(padding.maxPaddingSeconds, Math.min(.02, 1 / fps));
    const last = required(ranges.at(-1));
    need(last.sourceEnd === sourceFrames && last.end === completed && last.start < original
        && ranges.slice(0, -1).every(range => range.end <= original));
    return fps;
}
/** Verify the new planner evidence; old producer identities retain their original contract. */
export function verifyAutoEditorPlan(dataValue, requestValue, commandsValue, boundPauseWords) {
    const data = row(dataValue), request = row(requestValue), identity = row(row(request.snapshot).rendererIdentity);
    if (!list(identity.files).some(file => row(file).path === 'auto_editor_planner.py')) {
        need(request.pauseAsr === undefined);
        return;
    }
    if (row(data.settings).pause === 'preserve') {
        need(data.autoEditor === null && request.pauseAsr === undefined);
        return;
    }
    const plan = row(data.autoEditor), source = row(request.source), bound = row(plan.sourceIdentity);
    need(bound.path === source.path && hash(bound.sha256) === source.sha256);
    int(bound.bytes, 1);
    const binding = row(plan.wordBinding), content = row(request.content);
    const pauseInput = request.pauseAsr === undefined ? content : exact(request.pauseAsr, ['transcripts', 'wav']);
    need(binding.pcmMatched === true && canonical(binding.wav) === canonical(pauseInput.wav)
        && canonical(binding.transcripts) === canonical(pauseInput.transcripts) && list(binding.transcripts).length > 0);
    int(binding.samples, 1, 19200001);
    const runtime = row(plan.runtime);
    need(typeof runtime.path === 'string' && runtime.path.endsWith('/dsh-auto-editor-runtime-darwin-arm64/bin/auto-editor')
        && (runtime.bytes === 27241808 && runtime.sha256 === '21f3d9369e80c21189375f8cd49442c71e9c0e4f518430cc6ee898cdde913f99'
            || runtime.bytes === 27241968 && runtime.sha256 === '667ea08110b23726abe51e232440f542af19a49dd135151dd647a8ddcb1edeb3'));
    const commands = list(commandsValue).map(row).filter(command => command.stage === 'editing-auto-editor-plan');
    need(commands.length === 1);
    const command = required(commands[0]), process = row(command.process);
    const planTail = ['--edit', 'audio:threshold=-35dB,stream=all', '--margin', '0.2s', '--smooth', '0.3s,0.2s', '--export', 'v1', '--output', '-', '--no-cache', '--progress', 'none'];
    need(command.exitCode === 0 && command.timedOut === false && process.writerState === 'REAPED' && process.exitCode === 0 && process.signal === null
        && typeof command.stdout === 'string' && command.stdout.length <= 16 * 1024 * 1024);
    // The planner may declare its own clock. Exactly one legal position exists, directly after the source
    // path, and a declared rate must be the very clock this render already proves everywhere else. The
    // historical command without the flag keeps its original contract.
    const argv = list(command.argv).map(item => typeof item === 'string' ? item : fail());
    need(argv[0] === runtime.path && argv[1] === source.path);
    let declaredRate = null;
    if (argv[2] === '--frame-rate') {
        need(argv.length === planTail.length + 4 && typeof argv[3] === 'string' && /^[1-9]\d*(?:\/[1-9]\d*)?$/.test(argv[3]));
        declaredRate = argv[3];
        need(canonical(argv.slice(4)) === canonical(planTail));
    }
    else
        need(argv.length === planTail.length + 2 && canonical(argv.slice(2)) === canonical(planTail));
    let original;
    try {
        original = row(JSON.parse(command.stdout));
    }
    catch {
        fail();
    }
    const timeline = row(plan.timeline), summary = row(plan.summary), rateText = row(data.comparison).frameRate;
    if (typeof rateText !== 'string' || !/^[1-9]\d*(?:\/[1-9]\d*)?$/.test(rateText))
        fail();
    const [n, d = '1'] = rateText.split('/'), fps = Number(n) / Number(d);
    finite(fps, 1, 120);
    if (declaredRate !== null) {
        // The declared clock must equal the ingest clock and the measured final video track clock.
        const [dn, dd = '1'] = declaredRate.split('/');
        const clock = row(row(row(request.snapshot).ingest).clock).frameRate;
        need(BigInt(required(dn)) * BigInt(int(row(clock).denominator, 1)) === BigInt(int(row(clock).numerator, 1)) * BigInt(dd));
        const trackRate = row(row(data.qc).technical).frameRate;
        if (typeof trackRate !== 'string' || !/^[1-9]\d*(?:\/[1-9]\d*)?$/.test(trackRate))
            fail();
        const [tn, td = '1'] = trackRate.split('/');
        need(BigInt(required(dn)) * BigInt(td) === BigInt(required(tn)) * BigInt(dd));
    }
    need(original.version === '1' && original.source === source.path && timeline.version === '1' && timeline.source === source.path);
    // Auto-editor preserves n/1 while the renderer's Fraction serialization reduces it.
    for (const value of [original.timebase, timeline.timebase, ...(declaredRate === null ? [] : [declaredRate])]) {
        if (typeof value !== 'string' || !/^[1-9]\d*(?:\/[1-9]\d*)?$/.test(value))
            fail();
        const [vn, vd = '1'] = value.split('/');
        need(BigInt(required(vn)) * BigInt(d) === BigInt(required(n)) * BigInt(vd));
    }
    const frames = int(summary.sourceFrames, 1), cuts = list(plan.cuts).map(row), chunks = list(original.chunks);
    let terminalFrames = frames;
    if (plan.terminalBoundary !== undefined) {
        const boundary = exact(plan.terminalBoundary, ['policy', 'originalEndFrame', 'videoEndFrame', 'analysisSamples', 'analysisSampleRate']);
        need(boundary.policy === 'CLIP_AUDIO_ROUNDING_TO_VIDEO_EOF_V1' && boundary.videoEndFrame === frames
            && boundary.originalEndFrame === frames + 1 && boundary.analysisSampleRate === 16000 && boundary.analysisSamples === binding.samples);
        const samples = BigInt(int(boundary.analysisSamples, 1, 19200001)), rn = BigInt(required(n)), rd = BigInt(d);
        const excess = samples * rn - BigInt(frames) * 16000n * rd;
        // Same existing 20.1 ms A/V bound, plus proof of exactly one audio-rounded frame.
        need(excess > 0n && excess * 10000n <= 201n * 16000n * rn
            && (samples * rn + 16000n * rd - 1n) / (16000n * rd) === BigInt(frames) + 1n);
        terminalFrames = frames + 1;
    }
    let cursor = 0;
    for (const [index, value] of chunks.entries()) {
        const chunk = list(value);
        need(chunk.length === 3 && chunk[0] === cursor);
        cursor = int(chunk[1], cursor + 1, index === chunks.length - 1 ? terminalFrames : frames);
        need(chunk[2] === 1 || chunk[2] === 99999);
    }
    need(cursor === terminalFrames && cuts.length <= 10000 && summary.wordMarginSeconds === .1 && summary.minimumCutSeconds === .3);
    const words = list(row(data.subtitleMap).before).map(row);
    if (request.pauseAsr !== undefined) {
        need(list(content.subtitleCues).length > 0 && content.wav === undefined && content.transcripts === undefined && boundPauseWords?.length);
        // The displayed cue can span a quiet stretch between real words. Both tracks
        // must survive a trim, while only the transcript is evidence of actual speech.
        words.push(...list(boundPauseWords).map(row));
    }
    need(words.length > 0);
    let removed = 0;
    cursor = 0;
    const expectedChunks = [];
    for (const cut of cuts) {
        const a = int(cut.sourceStartFrame, cursor, frames), b = int(cut.sourceEndFrame, a + 1, frames);
        const originalChunk = list(chunks[int(cut.originalChunkIndex, 0, chunks.length - 1)]);
        need(originalChunk[2] === 99999 && a >= Number(originalChunk[0]) && b <= Number(originalChunk[1]) && (b - a) / fps >= .3 - 1e-10);
        for (const word of words) {
            const left = finite(word.start, 0, frames / fps), right = finite(word.end, left, frames / fps);
            need(b / fps <= Math.max(0, left - .1) + 1e-10 || a / fps >= Math.min(frames / fps, right + .1) - 1e-10);
        }
        if (a > cursor)
            expectedChunks.push([cursor, a, 1]);
        expectedChunks.push([a, b, 99999]);
        cursor = b;
        removed += b - a;
    }
    if (cursor < frames)
        expectedChunks.push([cursor, frames, 1]);
    need(canonical(timeline.chunks) === canonical(expectedChunks) && summary.removedFrames === removed && summary.outputFrames === frames - removed
        && summary.status === (cuts.length ? 'SAFE_CUTS_PLANNED' : 'NO_SAFE_CUTS'));
    // Explicit selections and duration limits may consume only part of a safe cut.
    let end = 0;
    for (const value of list(data.cuts)) {
        const cut = row(value), a = finite(cut.sourceStartSeconds, end, frames / fps), b = finite(cut.sourceEndSeconds, a, frames / fps);
        need(b > a && cuts.some(c => a >= Number(c.sourceStartFrame) / fps - 1e-10 && b <= Number(c.sourceEndFrame) / fps + 1e-10));
        end = b;
    }
}
/** Exact decoder process facts for a bound manually edited cover. */
export function verifyEditedCoverDecode(editedValue, measurementValue, commandsValue) {
    const edited = row(editedValue), canvas = row(row(edited.binding).canvas);
    const facts = row(row(measurementValue).imageMagick), runtime = row(facts.runtime);
    const width = int(canvas.width, 1, 4096), height = int(canvas.height, 1, 4096), expected = `PNG ${width} ${height}`;
    const imagePath = row(edited.image).path;
    need(typeof imagePath === 'string');
    need(typeof runtime.path === 'string' && runtime.path.endsWith('/dsh-imagemagick-runtime-darwin-arm64/bin/magick')
        && (runtime.bytes === 5860480 && runtime.sha256 === '95eeb56074ef7ecc41ab24c5e8f4f9dbf28d5585649816db750b547c191b42fe'
            || runtime.bytes === 5860656 && runtime.sha256 === 'ab6d454823c853cd76485a91578a9992a0a76b48a8306b7d35655a1c028ca224') && facts.decoded === expected);
    const commands = list(commandsValue).map(row).filter(c => c.stage === 'edited-cover-imagemagick');
    need(commands.length === 1);
    const c = required(commands[0]), p = row(c.process);
    need(c.exitCode === 0 && c.timedOut === false && p.writerState === 'REAPED' && p.exitCode === 0 && p.signal === null
        && typeof c.stdout === 'string' && c.stdout.trim() === expected
        && canonical(c.argv) === canonical([runtime.path, '-regard-warnings', '-limit', 'memory', '256MiB', '-limit', 'map', '0', '-limit', 'disk', '0', 'PNG:' + imagePath, '-format', '%m %w %h', 'info:']));
}
//# sourceMappingURL=audio-tail-clock.js.map