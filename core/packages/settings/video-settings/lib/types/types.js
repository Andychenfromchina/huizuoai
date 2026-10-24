export const SUBTITLE_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
/** Shared browser-safe shape; store validation adds bounded strings, exact money, identities and path semantics. */
const setupObject = (properties) => ({
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const setupText = { type: 'string' };
const setupNullableText = { oneOf: [setupText, { type: 'null' }] };
const setupDirectory = setupObject({ directory: setupNullableText, permissionRef: setupNullableText });
export const TASK_DEFAULTS_SCHEMA = setupObject({
    enabled: { type: 'boolean' }, materials: setupDirectory, output: setupDirectory,
    accounts: { type: 'array', items: setupObject({ platform: setupText, accountId: setupText }) },
    budget: setupObject({ currency: { type: 'string', const: 'CNY' }, amountScale: { type: 'integer', const: 1000000 },
        perTaskUnits: setupNullableText, perDayUnits: setupNullableText, perMonthUnits: setupNullableText, timeZone: setupNullableText }),
    publication: setupObject({ platforms: { type: 'array', items: setupText },
        visibility: { type: 'array', items: setupObject({ platform: setupText, value: { type: 'string', enum: ['PUBLIC', 'ONLY_SELF'] } }) } }),
    roleRights: { type: 'array', items: setupObject({ roleId: setupText, roleRevision: setupText, face: { type: 'boolean' }, voice: { type: 'boolean' } }) },
    aiDisclosureAcknowledged: { type: 'boolean' },
});
//# sourceMappingURL=types.js.map