const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const PROVENANCE = 'ARK_PUBLIC_STATIC_STYLE_EXAMPLE';
const SUBTITLE_VARIANTS = ['21:9', '16:9', '4:3', '1:1', '3:4'];
const unavailable = code => ({ status: 'UNAVAILABLE', code, samples: [] });
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => record(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));
const localPath = value => typeof value === 'string' && value.length <= 240
  && /^[A-Za-z0-9_./-]+$/.test(value) && !value.startsWith('/')
  && value.split('/').every(part => part && part !== '.' && part !== '..');
const pin = value => exact(value, ['path', 'sha256', 'bytes']) && localPath(value.path)
  && HASH.test(value.sha256) && Number.isSafeInteger(value.bytes) && value.bytes > 0;
const samePin = (left, right) => pin(left) && pin(right)
  && ['path', 'sha256', 'bytes'].every(key => left[key] === right[key]);
function officialPage(value) {
  try {
    const url = new URL(value);
    return typeof value === 'string' && value.length <= 2048 && url.protocol === 'https:'
      && ['docs.volcengine.com', 'www.volcengine.com', 'console.volcengine.com'].includes(url.hostname)
      && !url.port && !url.username && !url.password && !url.hash
      && [...url.searchParams.keys()].every(key => key === 'lang');
  } catch { return false; }
}

/**
 * Pure projection, not a downloader or permission verifier. ROOT must review the
 * actual source and distribution evidence before marking either VERIFIED.
 * The Host uses its existing file/decoder checks, then supplies matching relative
 * pins here. Resolve returned paths inside that same package root and verify them
 * again through the existing render path; never pass this result straight to UI.
 * Schema 2 may carry exactly five subtitleVariants; media.video then denotes
 * the legacy 9:16 sample. The Host must probe actual dimensions and select the
 * matching sampleId for its target ratio. Manifest declarations do not prove
 * aspect ratio, silence, authorization, or successful renderer integration.
 */
export function validateDefaultMediaManifest(manifest, verifiedResources = []) {
  if (!exact(manifest, ['schemaVersion', 'source', 'distribution', 'media']) || ![1, 2].includes(manifest.schemaVersion)
    || !exact(manifest.source, ['status', 'material', 'evidence'])
    || !exact(manifest.distribution, ['status', 'scope', 'evidence'])
    || !['UNVERIFIED', 'VERIFIED'].includes(manifest.source.status)
    || !['UNVERIFIED', 'VERIFIED'].includes(manifest.distribution.status))
    return unavailable('ARK_SAMPLE_MANIFEST_INVALID');
  if (manifest.source.status !== 'VERIFIED') return unavailable('ARK_SAMPLE_SOURCE_UNVERIFIED');
  const material = manifest.source.material;
  const userProvided = manifest.schemaVersion === 2;
  if (userProvided ? !exact(material, ['origin', 'assetId'])
      || material.origin !== 'USER_PROVIDED' || typeof material.assetId !== 'string' || !ID.test(material.assetId)
    : !exact(material, ['groupId', 'assetId', 'sourcePage', 'retrievedAt'])
    || typeof material.groupId !== 'string' || !ID.test(material.groupId)
    || typeof material.assetId !== 'string' || !ID.test(material.assetId) || !officialPage(material.sourcePage)
    || typeof material.retrievedAt !== 'string' || material.retrievedAt.length > 40
    || !Number.isFinite(Date.parse(material.retrievedAt)))
    return unavailable('ARK_SAMPLE_MANIFEST_INVALID');
  if (!pin(manifest.source.evidence))
    return unavailable('ARK_SAMPLE_MANIFEST_INVALID');
  if (manifest.distribution.status !== 'VERIFIED'
    || manifest.distribution.scope !== 'BUNDLED_CLIENT_STYLE_PREVIEW')
    return unavailable('ARK_SAMPLE_DISTRIBUTION_UNVERIFIED');
  const hasVariants = userProvided && record(manifest.media) && Object.hasOwn(manifest.media, 'subtitleVariants');
  const validVideo = video => exact(video, ['file', 'derivedFromSha256', 'presentation'])
    && pin(video.file) && video.derivedFromSha256 === manifest.media.image.sha256
    && video.presentation === 'STATIC_STILL_WITH_SILENCE';
  if (!pin(manifest.distribution.evidence)
    || !exact(manifest.media, hasVariants ? ['image', 'video', 'subtitleVariants'] : ['image', 'video'])
    || !pin(manifest.media.image)
    || !validVideo(manifest.media.video)
    || (hasVariants && (!exact(manifest.media.subtitleVariants, SUBTITLE_VARIANTS)
      || SUBTITLE_VARIANTS.some(ratio => !validVideo(manifest.media.subtitleVariants[ratio])))))
    return unavailable('ARK_SAMPLE_MANIFEST_INVALID');
  const variants = hasVariants ? SUBTITLE_VARIANTS.map(ratio => [ratio, manifest.media.subtitleVariants[ratio]]) : [];
  const resources = [manifest.source.evidence, manifest.distribution.evidence,
    manifest.media.image, manifest.media.video.file, ...variants.map(([, video]) => video.file)];
  if (new Set(resources.map(item => item.path)).size !== resources.length
    || !Array.isArray(verifiedResources) || verifiedResources.length > 16
    || verifiedResources.some(item => !pin(item))
    || new Set(verifiedResources.map(item => item.path)).size !== verifiedResources.length)
    return unavailable('ARK_SAMPLE_MANIFEST_INVALID');
  if (resources.some(expected => !verifiedResources.some(actual => samePin(expected, actual))))
    return unavailable('ARK_SAMPLE_RESOURCE_UNAVAILABLE');
  return {
    status: 'AVAILABLE', code: null,
    samples: [
      { sampleId: 'classic-cover-sample', label: userProvided ? '内置人像样式示例（用户供图）' : '方舟人像样式示例（尚未选择角色）',
        provenance: userProvided ? 'USER_PROVIDED_STATIC_STYLE_EXAMPLE' : PROVENANCE,
        source: { ...manifest.media.image, kind: 'image' } },
      { sampleId: 'classic-subtitle-sample', label: userProvided ? '内置人像静态样式示例（非口播或识别结果）' : '方舟人像静态样式示例（非口播或识别结果）',
        provenance: userProvided ? 'USER_PROVIDED_STATIC_STYLE_EXAMPLE' : PROVENANCE,
        source: { ...manifest.media.video.file, kind: 'video' } },
      ...variants.map(([ratio, video]) => ({
        sampleId: `classic-subtitle-sample-${ratio.replace(':', 'x')}`,
        label: `内置人像 ${ratio} 静态样式示例（非口播或识别结果）`,
        provenance: 'USER_PROVIDED_STATIC_STYLE_EXAMPLE',
        source: { ...video.file, kind: 'video' },
      })),
    ],
  };
}
