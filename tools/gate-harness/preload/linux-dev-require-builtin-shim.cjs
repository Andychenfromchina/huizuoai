// LINUX DEVELOPMENT ONLY. The App ships node-addon-require-builtin as a darwin-arm64 addon whose
// requireBuiltin(id) hands any id to Node's builtin require. The Host runs with --expose-internals,
// under which Node's own require loads the same internal ids, so this shim is equivalent there.
'use strict';
function requireBuiltin(moduleId) { return require(moduleId); }
function isAllowedInternalId() { return true; }
function getBindingInfo() { return { source: 'harness-linux-dev-shim' }; }
module.exports = { requireBuiltin, isAllowedInternalId, getBindingInfo, default: { requireBuiltin, isAllowedInternalId, getBindingInfo } };
