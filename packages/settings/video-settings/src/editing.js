function fail(field, expected = '符合所选编辑分支的字段') { throw Object.assign(new Error(field), { code: 'INVALID_STYLE', field, expected }); }
function object(value, keys, field) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || ![Object.prototype, null].includes(Object.getPrototypeOf(value)))
        fail(field);
    for (const key of Reflect.ownKeys(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== 'string' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value'))
            fail(field);
        if (!keys.includes(key)) {
            const safeKey = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(key) && !/secret|token|password|credential|authorization|api_?key/iu.test(key);
            fail(safeKey ? field + '.' + key : field, '所选编辑分支不允许该字段');
        }
    }
    for (const key of keys)
        if (!Object.hasOwn(value, key))
            fail(field + '.' + key, '所选编辑分支的必填字段');
    return value;
}
function numeric(value, min, max, field) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
        fail(field, '有限数值，范围 ' + min + '..' + max);
    return value;
}
function text(value, max, field, empty = false) {
    if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))
        fail(field);
    return value;
}
function choice(value, values, field) {
    if (typeof value !== 'string' || !values.includes(value))
        fail(field, values.join(' | '));
    return value;
}
function bool(value, field) { if (typeof value !== 'boolean')
    fail(field, '布尔值'); return value; }
function list(value, field) {
    if (!Array.isArray(value) || value.length > 256 || Reflect.ownKeys(value).length !== value.length + 1)
        fail(field);
    for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value'))
            fail(field);
    }
    return value;
}
function mode(value) {
    if (!value || typeof value !== 'object')
        return undefined;
    return Object.getOwnPropertyDescriptor(value, 'mode')?.value;
}
export function classicEditing() {
    return { pace: 'natural', pause: 'moderate', targetDuration: { mode: 'smart' }, color: { mode: 'original' },
        audio: { originalEnabled: true, originalVolume: 1, music: { mode: 'none' },
            loudness: { enabled: true, integratedLufs: -16, truePeakDbtp: -1.5, lra: 11 } } };
}
export function validateEditing(value) {
    const v = object(value, ['pace', 'pause', 'targetDuration', 'color', 'audio', ...['outputSize','outputAspectRatio','crop','selection','outputEncoding','speed'].filter(key => Object.hasOwn(value ?? {}, key))], 'editing');
    if (Object.hasOwn(v, 'outputAspectRatio')) choice(v.outputAspectRatio, ['4:3', '9:16'], 'outputAspectRatio');
    if(v.speed!==undefined)numeric(v.speed,.25,4,'speed');
    if(v.outputEncoding!==undefined){
        const e=object(v.outputEncoding,['codec',...(Object.hasOwn(v.outputEncoding??{},'bitDepth')?['bitDepth']:[]),...(Object.hasOwn(v.outputEncoding??{},'videoBitrateBps')?['videoBitrateBps']:[]),...(Object.hasOwn(v.outputEncoding??{},'maxFileBytes')?['maxFileBytes']:[]),...(Object.hasOwn(v.outputEncoding??{},'audioCodec')?['audioCodec']:[])],'outputEncoding');
        choice(e.codec,['h264','hevc','source-copy'],'outputEncoding.codec');
        if(e.codec==='source-copy'&&(e.bitDepth!==undefined||e.videoBitrateBps!==undefined||e.maxFileBytes!==undefined||e.audioCodec!==undefined&&e.audioCodec!=='source-pcm'))fail('outputEncoding','源视频复制保留原编码，不能更改位深、码率、文件上限或使用有损音频');
        if(e.audioCodec!==undefined)choice(e.audioCodec,['aac','source-pcm'],'outputEncoding.audioCodec');
        if(e.maxFileBytes!==undefined&&(!Number.isSafeInteger(e.maxFileBytes)||e.maxFileBytes<1||e.videoBitrateBps!==undefined))fail('outputEncoding.maxFileBytes','文件字节上限须为正整数，不能同时指定视频码率');
        if(e.bitDepth!==undefined&&(![8,10].includes(e.bitDepth)||e.codec==='h264'&&e.bitDepth!==8))fail('outputEncoding.bitDepth','H264支持8位；HEVC支持8或10位');
        if(e.videoBitrateBps!==undefined){numeric(e.videoBitrateBps,100000,200000000,'outputEncoding.videoBitrateBps');if(!Number.isInteger(e.videoBitrateBps))fail('outputEncoding.videoBitrateBps');}
    }
    if(v.selection!==undefined){
        const selected=object(v.selection,['mode','ranges',...(Object.hasOwn(v.selection??{},'frameRanges')?['frameRanges']:[])],'selection');choice(selected.mode,['keep','remove','keep-words'],'selection.mode');
        if(selected.frameRanges!==undefined){
            if(!Array.isArray(selected.frameRanges)||!selected.frameRanges.length||selected.frameRanges.length>10000)fail('selection.frameRanges');
            let last=-1;for(const pair of selected.frameRanges){
                if(!Array.isArray(pair)||pair.length!==2||!pair.every(Number.isSafeInteger)||pair[0]<0||pair[1]<=pair[0]||pair[0]<=last)fail('selection.frameRanges');
                last=pair[1];
            }
        }
        if(!Array.isArray(selected.ranges)||!selected.ranges.length||selected.ranges.length>10000)fail('selection.ranges');
        let end=0;for(const entry of selected.ranges){const r=object(entry,['startSeconds','endSeconds'],'selection.range');numeric(r.startSeconds,end,Number.MAX_SAFE_INTEGER,'selection.startSeconds');numeric(r.endSeconds,r.startSeconds,Number.MAX_SAFE_INTEGER,'selection.endSeconds');if(r.endSeconds<=r.startSeconds)fail('selection.range');end=r.endSeconds;}
    }
    if (v.crop !== undefined) {
        const crop=object(v.crop,['x','y','width','height'],'crop');
        for(const key of ['x','y','width','height']) numeric(crop[key],0,1,'crop.'+key);
        if(crop.width<=0||crop.height<=0||crop.x+crop.width>1||crop.y+crop.height>1) fail('crop','区域必须位于画面内，宽高大于0');
    }
    if (v.outputSize !== undefined) {
        const size = object(v.outputSize, ['width', 'height'], 'outputSize');
        for (const key of ['width', 'height']) { numeric(size[key], key === 'width' ? 160 : 120, 4096, 'outputSize.' + key); if (!Number.isInteger(size[key]) || size[key] % 2) fail('outputSize.' + key, '偶数像素尺寸'); }
    }
    choice(v.pace, ['soothing', 'natural', 'tight'], 'pace');
    choice(v.pause, ['preserve', 'moderate', 'tight'], 'pause');
    const durationMode = mode(v.targetDuration);
    const duration = object(v.targetDuration, durationMode === 'smart' ? ['mode'] : ['mode', 'minSeconds', 'maxSeconds'], 'targetDuration');
    choice(duration.mode, ['smart', 'range'], 'targetDuration.mode');
    if (duration.mode === 'range') {
        const min = numeric(duration.minSeconds, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, 'targetDuration.minSeconds');
        numeric(duration.maxSeconds, min, Number.MAX_SAFE_INTEGER, 'targetDuration.maxSeconds');
    }
    const colorMode = mode(v.color);
    const color = object(v.color, colorMode === 'custom' ? ['mode', 'brightness', 'contrast', 'saturation'] : ['mode'], 'color');
    choice(color.mode, ['auto', 'original', 'custom'], 'color.mode');
    if (color.mode === 'custom')
        for (const key of ['brightness', 'contrast', 'saturation'])
            numeric(color[key], 0, 2, 'color.' + key);
    const hasLoudness = !!v.audio && typeof v.audio === 'object' && Object.hasOwn(v.audio, 'loudness');
    const audio = object(v.audio, ['originalEnabled', 'originalVolume', 'music', ...(hasLoudness ? ['loudness'] : [])], 'audio');
    if (hasLoudness) {
        const loudness = object(audio.loudness, ['enabled', 'integratedLufs', 'truePeakDbtp', 'lra'], 'audio.loudness');
        bool(loudness.enabled, 'audio.loudness.enabled');
        numeric(loudness.integratedLufs, -70, -5, 'audio.loudness.integratedLufs');
        numeric(loudness.truePeakDbtp, -9, 0, 'audio.loudness.truePeakDbtp');
        numeric(loudness.lra, 1, 50, 'audio.loudness.lra');
    }
    bool(audio.originalEnabled, 'audio.originalEnabled');
    numeric(audio.originalVolume, 0, 2, 'audio.originalVolume');
    const musicMode = mode(audio.music);
    const music = object(audio.music, musicMode === 'none' ? ['mode'] : ['mode', 'sourceId', 'volume'], 'audio.music');
    choice(music.mode, ['none', 'selected'], 'audio.music.mode');
    if (music.mode === 'selected') {
        text(music.sourceId, 128, 'audio.music.sourceId');
        numeric(music.volume, 0, 2, 'audio.music.volume');
    }
    return structuredClone(value);
}
export function classicGeneration() {
    return { provider: null, ratio: '9:16', resolution: '720p', duration: { mode: 'auto' },
        generateAudio: true, count: 1, format: 'mp4', presentation: {}, roles: [], references: [], shots: [] };
}
/** Field validity is independent from current capability/readiness inspection. */
export function validateGeneration(value) {
    const v = object(value, ['provider', 'ratio', 'resolution', 'duration', 'generateAudio', 'count', 'format', 'roles', 'references', 'shots', ...['presentation', 'taskType', 'watermark', 'returnLastFrame'].filter(key => Object.hasOwn(value ?? {}, key))], 'generation');
    if (v.provider !== null) {
        const p = object(v.provider, ['configId', 'revision', 'model', ...(v.provider && typeof v.provider === 'object' && Object.hasOwn(v.provider, 'endpointId') ? ['endpointId'] : [])], 'provider');
        for (const field of ['configId', 'revision', 'model'])
            text(p[field], 512, 'provider.' + field);
        if (Object.hasOwn(p, 'endpointId') && p.endpointId !== null)
            text(p.endpointId, 512, 'provider.endpointId');
    }
    if (v.presentation !== undefined) {
        const fields = ['modelSubtitles', 'titleCards', 'localSubtitles', 'localCover'];
        const p = object(v.presentation, fields.filter(key => Object.hasOwn(v.presentation ?? {}, key)), 'presentation');
        for (const key of Object.keys(p)) bool(p[key], 'presentation.' + key);
    }
    if (v.taskType !== undefined) choice(v.taskType, ['auto', 'reference', 'edit', 'extend'], 'taskType');
    text(v.ratio, 64, 'ratio');
    text(v.resolution, 64, 'resolution');
    const durationMode = mode(v.duration);
    const duration = object(v.duration, durationMode === 'auto' ? ['mode'] : ['mode', 'seconds'], 'duration');
    choice(duration.mode, ['auto', 'fixed'], 'duration.mode');
    if (duration.mode === 'fixed')
        numeric(duration.seconds, Number.MIN_VALUE, Number.MAX_SAFE_INTEGER, 'duration.seconds');
    bool(v.generateAudio, 'generateAudio');
    for (const key of ['watermark','returnLastFrame']) if (v[key] !== undefined) bool(v[key], key);
    const maxCount = v.provider?.model === 'doubao-seedance-2-5-flash-261115' ? 8 : 1;
    if (!Number.isInteger(v.count) || v.count < 1 || v.count > maxCount)
        fail('count', maxCount === 1 ? '所选模型仅支持 1 条' : '1 至 8 的整数');
    if (!['mp4', 'mov'].includes(v.format))
        fail('generation.output');
    const roleIds = new Set(), sourceIds = new Set(), shotIds = new Set();
    for (const [index, item] of list(v.roles, 'roles').entries()) {
        const field = 'roles[' + index + ']';
        const role = object(item, ['roleId', 'roleRevision'], field);
        const id = text(role.roleId, 128, field + '.roleId');
        text(role.roleRevision, 256, field + '.roleRevision');
        if (roleIds.has(id))
            fail(field + '.roleId', '不重复的角色标识');
        roleIds.add(id);
    }
    for (const [index, item] of list(v.references, 'references').entries()) {
        const field = 'references[' + index + ']';
        const reference = object(item, ['sourceId', 'kind', ...(Object.hasOwn(item ?? {}, 'role') ? ['role'] : [])], field);
        if (reference.role !== undefined) choice(reference.role, ['first_frame', 'last_frame', 'reference_image', 'reference_video', 'reference_audio'], field + '.role');
        const id = text(reference.sourceId, 128, field + '.sourceId');
        choice(reference.kind, ['image', 'video', 'audio'], field + '.kind');
        if (sourceIds.has(id))
            fail(field + '.sourceId', '不重复的素材标识');
        sourceIds.add(id);
    }
    for (const [index, item] of list(v.shots, 'shots').entries()) {
        const field = 'shots[' + index + ']';
        const shot = object(item, ['id', 'roleId', 'voice', 'text', 'durationSeconds', 'referenceSourceIds'], field);
        const id = text(shot.id, 128, field + '.id');
        if (shotIds.has(id))
            fail(field + '.id', '不重复的镜头标识');
        shotIds.add(id);
        if (shot.roleId !== null)
            text(shot.roleId, 128, field + '.roleId');
        choice(shot.voice, ['video', 'doubao', 'none'], field + '.voice');
        text(shot.text, 10000, field + '.text', true);
        if (shot.durationSeconds !== null)
            numeric(shot.durationSeconds, Number.MIN_VALUE, 600, field + '.durationSeconds');
        const refs = list(shot.referenceSourceIds, field + '.referenceSourceIds');
        for (const [refIndex, ref] of refs.entries())
            text(ref, 128, field + '.referenceSourceIds[' + refIndex + ']');
        if (new Set(refs).size !== refs.length)
            fail(field + '.referenceSourceIds', '不重复的素材标识列表');
    }
    return structuredClone(value);
}
/** Changing a discriminant starts a new branch; partial updates keep other fields. */
export function patchPreferences(before, patch, validate) {
    const merge = (base, changed) => {
        if (!changed || typeof changed !== 'object' || Array.isArray(changed))
            return changed;
        const descriptors = Object.getOwnPropertyDescriptors(changed);
        for (const key of Reflect.ownKeys(changed)) {
            const descriptor = Object.getOwnPropertyDescriptor(changed, key);
            if (typeof key !== 'string' || !descriptor.enumerable || !Object.hasOwn(descriptor, 'value')
                || ['__proto__', 'constructor', 'prototype'].includes(key))
                fail('patch');
        }
        if (![Object.prototype, null].includes(Object.getPrototypeOf(changed)))
            fail('patch');
        const old = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
        const branchChanged = Object.hasOwn(descriptors, 'mode') && descriptors.mode.value !== old.mode;
        const next = branchChanged ? {} : { ...old };
        for (const [key, descriptor] of Object.entries(descriptors))
            next[key] = merge(next[key], descriptor.value);
        return next;
    };
    const merged = merge(before, patch);
    if (validate === validateEditing && merged.outputAspectRatio === null)
        delete merged.outputAspectRatio;
    // An explicit empty presentation clears only these generation preferences.
    if (validate === validateGeneration && Object.hasOwn(patch, 'presentation')
        && patch.presentation && typeof patch.presentation === 'object'
        && !Array.isArray(patch.presentation) && Object.keys(patch.presentation).length === 0)
        merged.presentation = {};
    return validate(merged);
}
