/** R71 delivery-check wire, appended after the reviewed cumulative B84/R69 delta. */
const MARKER = '// R71 member-scoped delivery checks (appended after the reviewed cumulative wire delta).';
const ADDITION = `
${MARKER}
const deliveryCheckModeWire=z.enum(['off','observe','auto']);
const deliveryCheckReasonWire=z.strictObject({reasonId:originalText,text:originalText,nextAction:originalText,nextActionKind:originalText.optional()});
const deliveryCheckItemWire=z.strictObject({
 schema_version:z.literal('huizuo-needs-action.v1'),itemId:originalText,
 kind:z.enum(['NEEDS_REVIEW','PARTIAL','OUTSIDE_PENDING','CHOOSE_ONE']),
 taskId:originalText.nullable(),workId:originalText.nullable(),version:originalVersion.nullable(),title:originalText,
 reason:deliveryCheckReasonWire,
 action:z.strictObject({kind:z.enum(['OPEN_CARD','RECHECK_ORDER','CHOOSE_TASK','SHOW_FILE']),label:originalText,args:z.lazy(()=>JsonValueRemoteCodec$schema())}),
 createdAt:originalText,updatedAt:originalText
});
const deliveryCheckLogWire=z.strictObject({
 at:originalText,taskId:originalText,stage:z.enum(['render','generate','subtitle','cover','card']),version:originalVersion.nullable(),
 trigger:z.enum(['RENDER_WRITTEN','RENDER_ENDED','ORDER_RECEIPT','CARD_WRITE_FAILED','SWEEP']),
 evidence:z.array(z.lazy(()=>JsonValueRemoteCodec$schema())),result:originalText,reasonId:originalText.nullable(),mode:deliveryCheckModeWire
});
const deliveryCheckRequestWire=z.union([
 z.strictObject({action:z.enum(['deliveryCheck.getMode','deliveryCheck.list','deliveryCheck.sweep']),ownerEpoch:originalText}),
 z.strictObject({action:z.literal('deliveryCheck.setMode'),ownerEpoch:originalText,mode:deliveryCheckModeWire}),
 z.strictObject({action:z.literal('deliveryCheck.logs'),ownerEpoch:originalText,taskId:originalText.optional()})
]);
const deliveryCheckResultWire=z.union([
 z.strictObject({ok:z.literal(true),ownerKey:originalHash,ownerEpoch:originalText,action:z.enum(['deliveryCheck.getMode','deliveryCheck.setMode']),mode:deliveryCheckModeWire}),
 z.strictObject({ok:z.literal(true),ownerKey:originalHash,ownerEpoch:originalText,action:z.enum(['deliveryCheck.list','deliveryCheck.sweep']),mode:deliveryCheckModeWire,items:z.array(deliveryCheckItemWire)}),
 z.strictObject({ok:z.literal(true),ownerKey:originalHash,ownerEpoch:originalText,action:z.literal('deliveryCheck.logs'),items:z.array(deliveryCheckLogWire)})
]);
const originalR71WorksRequest=originalR71WorksRequestSchema;
const originalR71WorksResult=originalR71WorksResultSchema;
const _deepseek_ai_dsh_video_settings_videoSettings_works_parameter_0$schema=()=>z.union([originalR71WorksRequest(),deliveryCheckRequestWire]);
const _deepseek_ai_dsh_video_settings_videoSettings_works_result$schema=()=>z.union([
 z.intersection(originalR71WorksResult(),z.strictObject({needsAction:z.array(deliveryCheckItemWire).optional(),deliveryMode:deliveryCheckModeWire.optional()})),
 deliveryCheckResultWire
]);
`;

/** Keep the original generated declarations and codecs; only add the R71 request/result union members. */
export function appendR71VideoWire(contents) {
  if (contents.includes(MARKER)) return contents;
  for (const [original, alias] of [
    ['_deepseek_ai_dsh_video_settings_videoSettings_works_parameter_0$schema','originalR71WorksRequestSchema'],
    ['_deepseek_ai_dsh_video_settings_videoSettings_works_result$schema','originalR71WorksResultSchema'],
  ]) {
    const declaration = `const ${original} = () =>`;
    if (!contents.includes(declaration)) throw new Error(`R71 wire schema declaration missing: ${original}`);
    contents = contents.replace(declaration, `const ${alias} = () =>`).replaceAll(`${original}$value`, `${alias}$value`);
  }
  const end = /^export /m.exec(contents)?.index ?? contents.length;
  return contents.slice(0, end) + ADDITION + contents.slice(end);
}

/** Test-only proof that the additive delta did not rewrite the historical body. */
export function stripR71VideoWire(body) {
  const end = body.indexOf(MARKER);
  if (end < 0) throw new Error('R71 video wire addition missing');
  return body.slice(0, end).replace(/\n$/u, '')
    .replace('const originalR71WorksRequestSchema = () =>', 'const _deepseek_ai_dsh_video_settings_videoSettings_works_parameter_0$schema = () =>')
    .replaceAll('originalR71WorksRequestSchema$value', '_deepseek_ai_dsh_video_settings_videoSettings_works_parameter_0$schema$value')
    .replace('const originalR71WorksResultSchema = () =>', 'const _deepseek_ai_dsh_video_settings_videoSettings_works_result$schema = () =>')
    .replaceAll('originalR71WorksResultSchema$value', '_deepseek_ai_dsh_video_settings_videoSettings_works_result$schema$value');
}
