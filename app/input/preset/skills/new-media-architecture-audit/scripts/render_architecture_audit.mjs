#!/usr/bin/env node

import { access, mkdir, open, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

const DETERMINISTIC_WRAPPER_REGISTRY = new Map([
  ["@baishang-ai/dsh-reference-media-analysis", ["baishang_reference_media_wrapper"]]
]);
const DENIED_SUBAGENT_CAPABILITIES = [
  "ACCOUNT_ACCESS",
  "DELIVERY",
  "FILESYSTEM_WRITE",
  "GENERIC_SKILL_TOOL",
  "PAID_GENERATION",
  "PLATFORM_WRITE",
  "PRODUCTION_DATABASE",
  "SHELL_BROWSER_OR_DELEGATION"
];
const FIXED_SCOPE_CONTRACT_SHA256 = "fa5f19510c16f088223052fc6461bd63d3d361c2275f69ff685182c5f1228e96";
const FIXED_SCOPE_CONTRACT_PATH = "/Users/andy/Documents/AI新媒体员工-DSH/config/employee-architecture/fixed-subagent-skill-scope.v1.json";
const CAPABILITY_EVIDENCE = new Map([
  ["86724da67db76c325ff529a4ec594fbfbc463529e9465f47e7c54257ab722f9c", {
    package: "@deepseek-ai/dsh-tool-subagent",
    path: "/Users/andy/.local/share/deepseek-harness/0.1.1-rc.2/node_modules/.pnpm/@deepseek-ai+dsh-tool-subagent@0.1.1-rc.2_fff99afb66eb5f78f92e1168a4be0359/node_modules/@deepseek-ai/dsh-tool-subagent/lib/types/index.d.ts"
  }],
  ["926c0656efa687d22a8651fdd67c20a11b721f94826f2f2d02e03a07cce1b697", {
    package: "@deepseek-ai/dsh-tool-subagent",
    path: "/Users/andy/.local/share/deepseek-harness/0.1.1-rc.2/node_modules/.pnpm/@deepseek-ai+dsh-tool-subagent@0.1.1-rc.2_fff99afb66eb5f78f92e1168a4be0359/node_modules/@deepseek-ai/dsh-tool-subagent/lib/index.js"
  }],
  ["9b4b3a62c17cdd5aaa4d72400c8d63e594bb5965c7435d113750853ca419bab1", {
    package: "@deepseek-ai/dsh-subagent",
    path: "/Users/andy/.local/share/deepseek-harness/0.1.1-rc.2/node_modules/.pnpm/@deepseek-ai+dsh-subagent@0.1.1-rc.2_41d5ff529e06289e51a68d84fe32d51b/node_modules/@deepseek-ai/dsh-subagent/lib/types/types.d.ts"
  }],
  ["fcc7921f541538029f3d2d1a3eff87a005c6730341ae29e96f0c87f3ecb1f64e", {
    package: "@deepseek-ai/dsh-subagent",
    path: "/Users/andy/.local/share/deepseek-harness/0.1.1-rc.2/node_modules/.pnpm/@deepseek-ai+dsh-subagent@0.1.1-rc.2_41d5ff529e06289e51a68d84fe32d51b/node_modules/@deepseek-ai/dsh-subagent/lib/types/child-agent.d.ts"
  }],
  ["555ab9189cc4baa7cd2b527099b932497310a6a609798a4d5cff30fa89349c5a", {
    package: "@deepseek-ai/dsh-subagent",
    path: "/Users/andy/.local/share/deepseek-harness/0.1.1-rc.2/node_modules/.pnpm/@deepseek-ai+dsh-subagent@0.1.1-rc.2_41d5ff529e06289e51a68d84fe32d51b/node_modules/@deepseek-ai/dsh-subagent/lib/index.js"
  }]
]);
const EXACT_SUBAGENT_POLICIES = new Map([
  ["research_agent", { allowed_tools: ["web_search"], decision_mode: "EXPLICIT_NO_SKILL", basis: "ROLE_DOES_NOT_REQUIRE_SKILL", capability_status: "INTENTIONALLY_UNAVAILABLE" }],
  ["fact_check_agent", { allowed_tools: ["web_search"], decision_mode: "EXPLICIT_NO_SKILL", basis: "ROLE_DOES_NOT_REQUIRE_SKILL", capability_status: "INTENTIONALLY_UNAVAILABLE" }],
  ["platform_copy_agent", { allowed_tools: [], decision_mode: "EXPLICIT_NO_SKILL", basis: "ROLE_DOES_NOT_REQUIRE_SKILL", capability_status: "INTENTIONALLY_UNAVAILABLE" }]
]);
const EXPECTED_BUNDLES = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"];
const EXPECTED_WORKSPACE_ROOT = "/Users/andy/Documents/AI新媒体员工-DSH";
const EXPECTED_PROFILE_ROOT = "/Users/andy/.dsh/profiles/web";
const EXPECTED_SOURCE_PRESET_ROOT = "/Users/andy/Documents/AI新媒体员工-DSH/config/agent-presets/new-media";
const EXPECTED_SYSTEM_PRESET_ROOT = "/Users/andy/.local/share/deepseek-harness/0.1.1-rc.2/node_modules/.pnpm/@deepseek-ai+dsh@file+..+..+..+..+.dsh+downloads+deepseek-harness+0.1.1-rc.2+deepseek-a_df3fb4676e9b6c694408dd235d036130/node_modules/@deepseek-ai/dsh/config/agent-presets/new-media";
const EXPECTED_HOST_VERSION = "0.1.1-rc.2";
const EXPECTED_HOST_PACKAGE_PATH = "/Users/andy/.local/share/deepseek-harness/0.1.1-rc.2/node_modules/@deepseek-ai/dsh/package.json";
const EXPECTED_PACKAGE_VERSIONS = new Map([
  ["@baishang-ai/dsh-ark-generation", "0.1.8"],
  ["@baishang-ai/dsh-brand", "0.2.0"],
  ["@baishang-ai/dsh-character-settings", "0.5.0"],
  ["@baishang-ai/dsh-delivery-results", "0.2.1"],
  ["@baishang-ai/dsh-platform-publish", "0.6.1"],
  ["@baishang-ai/dsh-ui-copy", "0.2.1"]
]);
const EXPECTED_PLUGIN_SOURCE_VERSIONS = new Map([
  ["@baishang-ai/dsh-architecture-audit", "0.1.9"],
  ...EXPECTED_PACKAGE_VERSIONS
]);
const EXPECTED_PACKS = new Map([
  ["@baishang-ai/dsh-architecture-audit", { tree_sha256: "1edf6cfb5dff162a62bf191c2f73e8cc094f81051015b62c662e3d02f133f102", file_count: 10 }],
  ["@baishang-ai/dsh-ark-generation", { tree_sha256: "4bf78fd3de23bbfff6806b20e287dd2a4dbed420dbb68e0fbbf12335bf03c097", file_count: 6 }],
  ["@baishang-ai/dsh-brand", { tree_sha256: "4e1da12e7497e4ca1dba99473deb98732be4b078af202a2c8976b6864add2b72", file_count: 4 }],
  ["@baishang-ai/dsh-character-settings", { tree_sha256: "601cddd87accdc84bcfaab7b485309a8331da9f362c3dc4353409acb7bac56c7", file_count: 5 }],
  ["@baishang-ai/dsh-delivery-results", { tree_sha256: "fd3107ca1172401c8b8163f655618c9f5cf3ab416b243beacc5bb36e017bc226", file_count: 9 }],
  ["@baishang-ai/dsh-platform-publish", { tree_sha256: "f63da2175efcbb5664d9a3e4142ad2d3f857d75b2e0db0ab18830f457f39429f", file_count: 14 }],
  ["@baishang-ai/dsh-ui-copy", { tree_sha256: "ccbe767f54980367e45d024c7d9c3fe4f6e085d96e5993605fb1d021db6aee04", file_count: 4 }]
]);
const EXPECTED_ARTIFACTS = new Map([
  ["@baishang-ai/dsh-architecture-audit", {
    version: "0.1.9",
    path: "/Users/andy/Documents/AI新媒体员工-DSH/reports/architecture-automation/runs/20260830T114722Z-P0_TRUSTED_BASELINE/audit-release/baishang-ai-dsh-architecture-audit-0.1.9.tgz",
    sha256: "fe2be561327f0f7c20ce2ee308dd7d9fc984fd83708020bd3c8170275fbc2a1f",
    size: 22547
  }],
  ["@baishang-ai/dsh-ark-generation", {
    version: "0.1.8",
    path: "/Users/andy/Documents/AI新媒体员工-DSH/reports/architecture-automation/runs/20260829T083219Z-P0_TRUSTED_BASELINE/release/baishang-ai-dsh-ark-generation-0.1.8.tgz",
    sha256: "85ba5ad8609a0b7df453a949f3510cb79adfa8fc438678147365c090183559e4"
  }],
  ["@baishang-ai/dsh-brand", {
    version: "0.2.0",
    path: "/Users/andy/Documents/AI新媒体员工-DSH/reports/architecture-automation/runs/20260829T083219Z-P0_TRUSTED_BASELINE/release/baishang-ai-dsh-brand-0.2.0.tgz",
    sha256: "13bd7df7ee416a6e29a200bab39d33ec56a68b90b28b052d5018bb03e6db9ffe"
  }],
  ["@baishang-ai/dsh-character-settings", {
    version: "0.5.0",
    path: "/Users/andy/Documents/AI新媒体员工-DSH/reports/architecture-automation/runs/20260829T083219Z-P0_TRUSTED_BASELINE/release/baishang-ai-dsh-character-settings-0.5.0.tgz",
    sha256: "db7c956932ee9c59fef3a8ef938f4d3fccd4f8f2d102ffc817e2705cf44252a7"
  }],
  ["@baishang-ai/dsh-delivery-results", {
    version: "0.2.1",
    path: "/Users/andy/Documents/AI新媒体员工-DSH/reports/architecture-automation/runs/20260829T083219Z-P0_TRUSTED_BASELINE/release/baishang-ai-dsh-delivery-results-0.2.1.tgz",
    sha256: "5f5fc89b9de16f5524d822ab99f90c15fbc51c98859c58b0c8682e11f6fafec1"
  }],
  ["@baishang-ai/dsh-platform-publish", {
    version: "0.6.1",
    path: "/Users/andy/Documents/AI新媒体员工-DSH/reports/architecture-automation/runs/20260830T114722Z-P0_TRUSTED_BASELINE/release/baishang-ai-dsh-platform-publish-0.6.1.tgz",
    sha256: "8ca43e431729e82c14f91822c50f0b10beb033851c7824695aac29572a7675fe"
  }],
  ["@baishang-ai/dsh-ui-copy", {
    version: "0.2.1",
    path: "/Users/andy/Documents/AI新媒体员工-DSH/reports/architecture-automation/runs/20260829T171032Z-P0_TRUSTED_BASELINE/release/baishang-ai-dsh-ui-copy-0.2.1.tgz",
    sha256: "16f8e10babb893bfff93505b40942523d1017ef6804f8e901aef7f4492c57d18"
  }]
]);
const ROOT_KEYS = new Set([
  "schema_version", "review_scope", "authority", "mode", "observed_at", "overall_status", "summary",
  "workspace", "host", "profile", "presets", "plugins", "findings", "guarantees"
]);
const SUMMARY_KEYS = new Set(["findings", "P0", "P1", "P2"]);
const WORKSPACE_KEYS = new Set(["root"]);
const HOST_KEYS = new Set(["package_path", "version", "expected_version"]);
const PROFILE_KEYS = new Set(["root", "bundles", "dependencies", "cordis"]);
const PRESETS_KEYS = new Set(["source", "system"]);
const SOURCE_PRESET_KEYS = new Set(["root", "tree", "cordis", "skills", "subagent_skill_scope"]);
const SYSTEM_PRESET_KEYS = new Set(["root", "tree", "cordis", "skills", "matches_source"]);
const CORDIS_KEYS = new Set(["enabled_row_count", "disabled_row_count", "mounted_packages", "subagents", "skill_scope"]);
const SKILLS_KEYS = new Set(["names", "tree"]);
const TREE_KEYS = new Set(["root", "file_count", "total_size_bytes", "tree_sha256", "skipped"]);
const SKIPPED_KEYS = new Set(["sensitive", "symlink", "oversized", "special"]);
const PLUGIN_KEYS = new Set([
  "name", "required", "source_version", "installed_version", "expected_version", "source_pack_tree_sha256",
  "installed_pack_tree_sha256", "source_pack_file_count", "installed_pack_file_count", "content_matches", "artifact", "status"
]);
const ARTIFACT_KEYS = new Set(["version", "path", "expected_sha256", "actual_sha256", "size", "status"]);
const FINDING_KEYS = new Set(["priority", "id", "title", "evidence", "remediation"]);
const GUARANTEE_KEYS = new Set([
  "external_network_calls", "process_control_calls", "database_reads", "credential_reads", "production_writes"
]);
const SCOPE_KEYS = new Set([
  "schema_version", "authority", "evidence_origin", "static_control_status", "runtime_status", "host_version",
  "catalog_isolation", "denied_capabilities", "agents", "issues", "contract", "capability_evidence"
]);
const SOURCE_AGENT_KEYS = new Set([
  "tool_name", "provider", "max_depth", "allowed_tools", "tool_filter_state", "skill_visibility", "skill_visible"
]);
const SCOPE_AGENT_KEYS = new Set([
  "tool_name", "decision_mode", "basis", "tool_filter_state", "allowed_tools", "skill_visibility",
  "capability_status", "wrapper_tools", "wrapper_package", "wrapper_evidence", "issues"
]);
const CONTRACT_KEYS = new Set(["path", "expected_sha256", "actual_sha256", "status"]);
const CAPABILITY_EVIDENCE_KEYS = new Set(["status", "files", "issues"]);
const CAPABILITY_FILE_KEYS = new Set([
  "package", "path", "expected_sha256", "actual_sha256", "missing_markers", "present_forbidden_markers", "status"
]);
const CATALOG_ISOLATION_KEYS = new Set(["per_child_isolated_skill_catalog_supported", "fallback"]);
const WRAPPER_EVIDENCE_KEYS = new Set(["name", "status", "artifact_status"]);

function rejectUnknownKeys(value, allowed, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} is invalid`);
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length) throw new Error(`${label} contains unknown fields: ${unknown.join(",")}`);
}

function deriveToolFilter(agent) {
  if (agent.allowed_tools === null || agent.tool_filter_state === "MISSING") {
    if (agent.allowed_tools !== null || agent.tool_filter_state !== "MISSING") {
      throw new Error("subagent Skill missing allowlist evidence is inconsistent");
    }
    return { tool_filter_state: "MISSING", skill_visibility: "UNKNOWN" };
  }
  if (!Array.isArray(agent.allowed_tools)
      || agent.allowed_tools.some((tool) => typeof tool !== "string" || !tool)
      || new Set(agent.allowed_tools).size !== agent.allowed_tools.length) {
    throw new Error("subagent Skill allowlist is invalid");
  }
  return {
    tool_filter_state: agent.allowed_tools.length === 0 ? "EXPLICIT_EMPTY" : "EXPLICIT_ALLOWLIST",
    skill_visibility: agent.allowed_tools.includes("skill") ? "VISIBLE" : "EXPLICITLY_NOT_ALLOWED"
  };
}

function sameStrings(left, right) {
  return Array.isArray(left)
    && Array.isArray(right)
    && JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

function sameNullableStrings(left, right) {
  return left === null && right === null ? true : sameStrings(left, right);
}

function validateTree(tree, label) {
  rejectUnknownKeys(tree, TREE_KEYS, label);
  rejectUnknownKeys(tree.skipped, SKIPPED_KEYS, `${label} skipped counters`);
  if (typeof tree.root !== "string" || !tree.root
      || !Number.isInteger(tree.file_count) || tree.file_count < 0
      || !Number.isInteger(tree.total_size_bytes) || tree.total_size_bytes < 0
      || Object.values(tree.skipped).some((value) => !Number.isInteger(value) || value < 0)
      || typeof tree.tree_sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(tree.tree_sha256)) {
    throw new Error(`${label} SHA-256 is invalid`);
  }
}

function validSha256(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

function packageStatus(plugin) {
  if (!plugin.required && !plugin.installed_version) return "SOURCE_ONLY";
  if (!plugin.installed_version) return "MISSING";
  if (plugin.expected_version && plugin.installed_version !== plugin.expected_version) return "EXPECTED_VERSION_DRIFT";
  if (plugin.source_version && plugin.installed_version !== plugin.source_version) return "SOURCE_VERSION_DRIFT";
  if (plugin.content_matches === false) return "CONTENT_DRIFT";
  return "MATCH";
}

function expectedFindingPriorities(report) {
  const expected = new Map();
  const add = (priority, id) => {
    if (expected.has(id)) throw new Error(`duplicate derived audit finding: ${id}`);
    expected.set(id, priority);
  };
  const source = report.presets.source;
  const system = report.presets.system;
  const treeMatches = source.tree.tree_sha256 === system.tree.tree_sha256;
  if (system.matches_source !== treeMatches) throw new Error("system Preset match status conflicts with tree SHA evidence");
  if (!treeMatches) add("P0", "preset.source_system_drift");
  if (!sameStrings(source.skills.names, system.skills.names)) add("P0", "skill.source_system_inventory_drift");
  if (report.host.expected_version !== EXPECTED_HOST_VERSION || report.host.package_path !== EXPECTED_HOST_PACKAGE_PATH) {
    throw new Error("Host evidence conflicts with the fixed audit configuration");
  }
  if (report.host.expected_version && report.host.version !== report.host.expected_version) add("P0", "host.version_drift");
  if (EXPECTED_BUNDLES.some((bundle) => !report.profile.bundles.includes(bundle))) add("P0", "profile.bundle_missing");
  if (Object.values(report.profile.dependencies).some((value) => String(value).startsWith("file:"))) {
    add("P1", "profile.mutable_file_dependencies");
  }

  const pluginNames = report.plugins.map((plugin) => plugin?.name);
  if (pluginNames.some((name) => typeof name !== "string" || !name)
      || new Set(pluginNames).size !== pluginNames.length
      || !sameStrings(pluginNames, [...EXPECTED_PLUGIN_SOURCE_VERSIONS.keys()])) {
    throw new Error("audit plugin inventory conflicts with the fixed configuration");
  }
  for (const plugin of report.plugins) {
    rejectUnknownKeys(plugin, PLUGIN_KEYS, `plugin ${plugin.name}`);
    const sourceVersion = EXPECTED_PLUGIN_SOURCE_VERSIONS.get(plugin.name);
    const expectedPack = EXPECTED_PACKS.get(plugin.name);
    const expectedVersion = EXPECTED_PACKAGE_VERSIONS.get(plugin.name) ?? null;
    if (plugin.source_version !== sourceVersion
        || plugin.required !== EXPECTED_PACKAGE_VERSIONS.has(plugin.name)
        || plugin.expected_version !== expectedVersion) {
      throw new Error(`plugin ${plugin.name} conflicts with the fixed source/version policy`);
    }
    if (!expectedPack
        || plugin.source_pack_tree_sha256 !== expectedPack.tree_sha256
        || plugin.source_pack_file_count !== expectedPack.file_count) {
      throw new Error(`plugin ${plugin.name} source pack evidence is incomplete`);
    }
    let derivedContentMatch = null;
    if (plugin.installed_version === null) {
      if (plugin.installed_pack_tree_sha256 !== null
          || plugin.installed_pack_file_count !== null
          || plugin.content_matches !== null) {
        throw new Error(`plugin ${plugin.name} absent installation has contradictory pack evidence`);
      }
    } else {
      if (!validSha256(plugin.installed_pack_tree_sha256)
          || !Number.isInteger(plugin.installed_pack_file_count)
          || plugin.installed_pack_file_count < 1
          || typeof plugin.content_matches !== "boolean") {
        throw new Error(`plugin ${plugin.name} installed pack evidence is incomplete`);
      }
      derivedContentMatch = plugin.source_pack_tree_sha256 === plugin.installed_pack_tree_sha256
        && plugin.source_pack_file_count === plugin.installed_pack_file_count;
    }
    if (plugin.content_matches !== derivedContentMatch) {
      throw new Error(`plugin ${plugin.name} content status conflicts with tree SHA evidence`);
    }
    const derivedStatus = packageStatus(plugin);
    if (plugin.status !== derivedStatus) throw new Error(`plugin ${plugin.name} status conflicts with version/content evidence`);
    if (["MISSING", "EXPECTED_VERSION_DRIFT", "SOURCE_VERSION_DRIFT", "CONTENT_DRIFT"].includes(derivedStatus)) {
      add("P0", `plugin.${plugin.name}.drift`);
    } else if (plugin.required && !plugin.source_version) {
      add("P1", `plugin.${plugin.name}.source_missing`);
    }
    if (plugin.artifact === null) throw new Error(`plugin ${plugin.name} fixed artifact evidence is missing`);
    rejectUnknownKeys(plugin.artifact, ARTIFACT_KEYS, `plugin ${plugin.name} artifact`);
    const expectedArtifact = EXPECTED_ARTIFACTS.get(plugin.name);
    if (!expectedArtifact
        || plugin.artifact.version !== expectedArtifact.version
        || plugin.artifact.path !== expectedArtifact.path
        || plugin.artifact.expected_sha256 !== expectedArtifact.sha256
        || (expectedArtifact.size !== undefined
          && plugin.artifact.actual_sha256 !== null
          && plugin.artifact.size !== expectedArtifact.size)
        || !validSha256(plugin.artifact.expected_sha256)
        || (plugin.artifact.actual_sha256 !== null && !validSha256(plugin.artifact.actual_sha256))
        || (plugin.artifact.actual_sha256 === null
          ? plugin.artifact.size !== null
          : !Number.isInteger(plugin.artifact.size) || plugin.artifact.size < 1)) {
      throw new Error(`plugin ${plugin.name} artifact conflicts with the fixed artifact registry`);
    }
    const artifactStatus = plugin.artifact.actual_sha256 === null
      ? "MISSING"
      : plugin.artifact.version !== plugin.source_version
        ? "VERSION_DRIFT"
        : plugin.artifact.actual_sha256 === plugin.artifact.expected_sha256 ? "MATCH" : "HASH_DRIFT";
    if (plugin.artifact.status !== artifactStatus) {
      throw new Error(`plugin ${plugin.name} artifact status conflicts with version/SHA evidence`);
    }
    if (artifactStatus !== "MATCH") add("P0", `plugin.${plugin.name}.artifact_drift`);
  }
  const scopeStatus = source.subagent_skill_scope.static_control_status;
  if (scopeStatus === "MISMATCH") add("P0", "subagent.skill_scope.policy_drift");
  else if (scopeStatus === "UNDECLARED") add("P1", "subagent.skill_scope.none");
  return expected;
}

function validate(report) {
  rejectUnknownKeys(report, ROOT_KEYS, "audit report");
  if (report?.schema_version !== "baishang-architecture-audit.v1") throw new Error("unexpected audit schema");
  if (report?.review_scope !== "LOCAL_ARCHITECTURE_REVIEW"
      || report?.mode !== "READ_ONLY"
      || report?.authority !== "ADVISORY_ONLY") throw new Error("audit authority mismatch");
  rejectUnknownKeys(report.summary, SUMMARY_KEYS, "audit summary");
  rejectUnknownKeys(report.workspace, WORKSPACE_KEYS, "audit workspace");
  rejectUnknownKeys(report.host, HOST_KEYS, "audit Host");
  rejectUnknownKeys(report.profile, PROFILE_KEYS, "audit Profile");
  rejectUnknownKeys(report.presets, PRESETS_KEYS, "audit Presets");
  rejectUnknownKeys(report.presets?.source, SOURCE_PRESET_KEYS, "source Preset");
  rejectUnknownKeys(report.presets?.system, SYSTEM_PRESET_KEYS, "system Preset");
  for (const [label, cordis] of [
    ["source Cordis", report.presets.source.cordis],
    ["system Cordis", report.presets.system.cordis],
    ["Profile Cordis", report.profile.cordis]
  ]) rejectUnknownKeys(cordis, CORDIS_KEYS, label);
  for (const [label, skills] of [
    ["source Skills", report.presets.source.skills],
    ["system Skills", report.presets.system.skills]
  ]) {
    rejectUnknownKeys(skills, SKILLS_KEYS, label);
    if (!Array.isArray(skills.names)) throw new Error(`${label} names are invalid`);
    validateTree(skills.tree, `${label} tree`);
  }
  validateTree(report.presets.source.tree, "source Preset tree");
  validateTree(report.presets.system.tree, "system Preset tree");
  if (report.workspace.root !== EXPECTED_WORKSPACE_ROOT
      || report.profile.root !== EXPECTED_PROFILE_ROOT
      || report.presets.source.root !== EXPECTED_SOURCE_PRESET_ROOT
      || report.presets.source.tree.root !== EXPECTED_SOURCE_PRESET_ROOT
      || report.presets.source.skills.tree.root !== `${EXPECTED_SOURCE_PRESET_ROOT}/skills`
      || report.presets.system.root !== EXPECTED_SYSTEM_PRESET_ROOT
      || report.presets.system.tree.root !== EXPECTED_SYSTEM_PRESET_ROOT
      || report.presets.system.skills.tree.root !== `${EXPECTED_SYSTEM_PRESET_ROOT}/skills`) {
    throw new Error("audit roots conflict with the fixed configuration");
  }
  if (!Array.isArray(report.profile.bundles)
      || !report.profile.dependencies
      || typeof report.profile.dependencies !== "object"
      || Array.isArray(report.profile.dependencies)) throw new Error("audit Profile inventory is invalid");
  rejectUnknownKeys(report.guarantees, GUARANTEE_KEYS, "audit guarantees");
  for (const key of ["external_network_calls", "process_control_calls", "database_reads", "credential_reads", "production_writes"]) {
    if (report?.guarantees?.[key] !== 0) throw new Error(`non-zero audit guarantee: ${key}`);
  }
  if (!Array.isArray(report.plugins) || !Array.isArray(report.findings)) throw new Error("audit arrays missing");
  for (const finding of report.findings) rejectUnknownKeys(finding, FINDING_KEYS, `audit finding ${finding?.id ?? "unknown"}`);
  const source = report?.presets?.source;
  const scope = source?.subagent_skill_scope;
  if (!source || !Array.isArray(source?.cordis?.subagents) || !scope || typeof scope !== "object") {
    throw new Error("subagent Skill scope evidence missing");
  }
  rejectUnknownKeys(scope, SCOPE_KEYS, "subagent Skill scope");
  if (scope.contract !== null) rejectUnknownKeys(scope.contract, CONTRACT_KEYS, "subagent Skill scope contract");
  if (scope.catalog_isolation !== undefined) {
    rejectUnknownKeys(scope.catalog_isolation, CATALOG_ISOLATION_KEYS, "subagent Skill catalog isolation");
  }
  if (scope.capability_evidence !== null) {
    rejectUnknownKeys(scope.capability_evidence, CAPABILITY_EVIDENCE_KEYS, "subagent Skill capability evidence");
    if (!Array.isArray(scope.capability_evidence.files)) throw new Error("subagent Skill capability files are invalid");
    for (const file of scope.capability_evidence.files) {
      rejectUnknownKeys(file, CAPABILITY_FILE_KEYS, "subagent Skill capability file");
    }
  }
  if (scope.evidence_origin !== "SOURCE_CORDIS_STATIC") throw new Error("subagent Skill scope origin mismatch");
  if (!["EXACT_MATCH", "MISMATCH", "UNDECLARED"].includes(scope.static_control_status)) {
    throw new Error("subagent Skill static status is invalid");
  }
  if (scope.runtime_status !== "OUT_OF_SCOPE_UNVERIFIED") throw new Error("subagent Skill runtime status is invalid");
  if (!Array.isArray(scope.agents) || !Array.isArray(scope.issues)) throw new Error("subagent Skill scope arrays missing");

  const visibilityStates = new Set(["VISIBLE", "EXPLICITLY_NOT_ALLOWED", "UNKNOWN"]);
  const capabilityStates = new Set([
    "INTENTIONALLY_UNAVAILABLE",
    "GENERIC_SKILL_VISIBLE",
    "UNDECLARED",
    "WRAPPER_ONLY",
    "UNVERIFIED"
  ]);
  const sourceAgentNames = source.cordis.subagents.map((agent) => agent?.tool_name);
  const scopeAgentNames = scope.agents.map((agent) => agent?.tool_name);
  if (sourceAgentNames.some((name) => typeof name !== "string" || !name)
      || scopeAgentNames.some((name) => typeof name !== "string" || !name)
      || new Set(scopeAgentNames).size !== scopeAgentNames.length) {
    throw new Error("subagent Skill scope tool names are invalid or duplicated");
  }
  const duplicateSourceNames = [...new Set(sourceAgentNames.filter((name, index) => sourceAgentNames.indexOf(name) !== index))];
  const recordedDuplicateIssues = scope.issues.filter((issue) => issue.startsWith("DUPLICATE_SUBAGENT:"));
  const expectedDuplicateIssues = duplicateSourceNames.map((name) => `DUPLICATE_SUBAGENT:${name}`);
  if ((duplicateSourceNames.length > 0 && scope.static_control_status !== "MISMATCH")
      || !sameStrings(recordedDuplicateIssues, expectedDuplicateIssues)) {
    throw new Error("duplicate source subagent evidence is not recorded fail-closed");
  }
  for (const agent of source.cordis.subagents) {
    rejectUnknownKeys(agent, SOURCE_AGENT_KEYS, "source subagent");
    if (!visibilityStates.has(agent?.skill_visibility)) throw new Error("source subagent Skill visibility is invalid");
    const derived = deriveToolFilter(agent);
    if (agent.tool_filter_state !== derived.tool_filter_state || agent.skill_visibility !== derived.skill_visibility) {
      throw new Error("source subagent Skill visibility conflicts with derived tool filter");
    }
    const expectedLegacy = agent.skill_visibility === "UNKNOWN" ? null : agent.skill_visibility === "VISIBLE";
    if (agent.skill_visible !== expectedLegacy) throw new Error("legacy Skill visibility conflicts with tri-state evidence");
  }
  for (const agent of scope.agents) {
    rejectUnknownKeys(agent, SCOPE_AGENT_KEYS, "subagent Skill scope agent");
    if (agent.wrapper_evidence !== null) {
      rejectUnknownKeys(agent.wrapper_evidence, WRAPPER_EVIDENCE_KEYS, "subagent Skill wrapper evidence");
    }
    if (!visibilityStates.has(agent?.skill_visibility)) {
      throw new Error("subagent Skill visibility is invalid");
    }
    const derived = deriveToolFilter(agent);
    if (agent.tool_filter_state !== derived.tool_filter_state || agent.skill_visibility !== derived.skill_visibility) {
      throw new Error("subagent Skill visibility conflicts with derived tool filter");
    }
    if (!capabilityStates.has(agent?.capability_status)) throw new Error("subagent Skill capability status is invalid");
    if (!Array.isArray(agent?.issues)) throw new Error("subagent Skill agent issues are invalid");
    if (agent.skill_visibility === "VISIBLE" && agent.capability_status !== "GENERIC_SKILL_VISIBLE") {
      throw new Error("visible generic Skill conflicts with capability status");
    }
    if (agent.skill_visibility === "UNKNOWN" && agent.capability_status !== "UNVERIFIED") {
      throw new Error("unknown Skill visibility conflicts with capability status");
    }
    if (agent.skill_visibility !== "VISIBLE" && agent.capability_status === "GENERIC_SKILL_VISIBLE") {
      throw new Error("generic Skill capability conflicts with visibility evidence");
    }
    if (agent.issues.length > 0
        && agent.skill_visibility === "EXPLICITLY_NOT_ALLOWED"
        && agent.capability_status !== "UNVERIFIED") {
      throw new Error("mismatched subagent evidence must remain unverified");
    }
    const sourceAgent = source.cordis.subagents.find((item) => item.tool_name === agent.tool_name);
    if (!sourceAgent) {
      if (scope.static_control_status !== "MISMATCH"
          || agent.allowed_tools !== null
          || agent.tool_filter_state !== "MISSING"
          || agent.skill_visibility !== "UNKNOWN"
          || agent.capability_status !== "UNVERIFIED"
          || !agent.issues.includes("MISSING_SUBAGENT")
          || !scope.issues.includes(`${agent.tool_name}:MISSING_SUBAGENT`)) {
        throw new Error("missing source subagent is not recorded fail-closed");
      }
    } else if (sourceAgent.skill_visibility !== agent.skill_visibility
        || sourceAgent.tool_filter_state !== agent.tool_filter_state
        || !sameNullableStrings(sourceAgent.allowed_tools, agent.allowed_tools)) {
      throw new Error("subagent Skill scope conflicts with source Cordis evidence");
    }
    const hasWrapperClaim = agent.decision_mode === "DETERMINISTIC_WRAPPER_NO_SKILL"
      || agent.basis === "DSH_SKILL_CATALOG_ISOLATION_UNAVAILABLE"
      || agent.capability_status === "WRAPPER_ONLY"
      || agent.wrapper_tools.length > 0
      || agent.wrapper_package !== null
      || agent.wrapper_evidence !== null;
    if (hasWrapperClaim) {
      const registeredTools = DETERMINISTIC_WRAPPER_REGISTRY.get(agent.wrapper_package);
      if (!registeredTools
          || agent.decision_mode !== "DETERMINISTIC_WRAPPER_NO_SKILL"
          || agent.basis !== "DSH_SKILL_CATALOG_ISOLATION_UNAVAILABLE"
          || !sameStrings(agent.wrapper_tools, registeredTools)
          || (agent.wrapper_evidence !== null && agent.wrapper_evidence?.name !== agent.wrapper_package)) {
        throw new Error("subagent Skill wrapper evidence is incomplete");
      }
      const wrapperPlugin = report.plugins.find((plugin) => plugin.name === agent.wrapper_package) ?? null;
      if (wrapperPlugin === null) {
        if (agent.wrapper_evidence !== null) throw new Error("subagent Skill wrapper evidence has no matching plugin");
      } else if (agent.wrapper_evidence === null
          || agent.wrapper_evidence.status !== wrapperPlugin.status
          || agent.wrapper_evidence.artifact_status !== wrapperPlugin.artifact?.status) {
        throw new Error("subagent Skill wrapper evidence conflicts with plugin inventory");
      }
      const allowlistMatches = sourceAgent !== undefined && sameStrings(agent.allowed_tools, registeredTools);
      const wrapperVerified = wrapperPlugin?.status === "MATCH"
        && wrapperPlugin?.artifact?.status === "MATCH"
        && agent.wrapper_evidence?.status === "MATCH"
        && agent.wrapper_evidence?.artifact_status === "MATCH";
      if (!allowlistMatches
          && sourceAgent !== undefined
          && !agent.issues.includes("ALLOWLIST_MISMATCH")) {
        throw new Error("subagent Skill wrapper allowlist mismatch is unrecorded");
      }
      if (!wrapperVerified && !agent.issues.includes("WRAPPER_PACKAGE_NOT_FULLY_VERIFIED")) {
        throw new Error("subagent Skill wrapper verification gap is unrecorded");
      }
      const expectedCapability = agent.skill_visibility === "VISIBLE"
        ? "GENERIC_SKILL_VISIBLE"
        : agent.skill_visibility === "UNKNOWN" || agent.issues.length > 0 || !allowlistMatches || !wrapperVerified
          ? "UNVERIFIED"
          : "WRAPPER_ONLY";
      if (agent.capability_status !== expectedCapability) {
        throw new Error("subagent Skill wrapper capability conflicts with static evidence");
      }
    } else if (agent.decision_mode === "EXPLICIT_NO_SKILL") {
      if (agent.basis !== "ROLE_DOES_NOT_REQUIRE_SKILL"
          || agent.wrapper_tools.length !== 0
          || agent.wrapper_package !== null
          || agent.wrapper_evidence !== null) {
        throw new Error("explicit no-Skill decision contains wrapper claims");
      }
      const expectedCapability = agent.skill_visibility === "VISIBLE"
        ? "GENERIC_SKILL_VISIBLE"
        : agent.skill_visibility === "UNKNOWN" || agent.issues.length > 0 ? "UNVERIFIED" : "INTENTIONALLY_UNAVAILABLE";
      if (agent.capability_status !== expectedCapability) {
        throw new Error("explicit no-Skill capability conflicts with static evidence");
      }
    } else if (Object.hasOwn(agent, "decision_mode")
        || Object.hasOwn(agent, "basis")
        || agent.wrapper_tools.length !== 0
        || agent.wrapper_package !== null
        || agent.wrapper_evidence !== null) {
      throw new Error("subagent Skill decision evidence is incomplete");
    }
  }

  const scopePolicyFindings = report.findings.filter((item) => item.id === "subagent.skill_scope.policy_drift" && item.priority === "P0");
  const scopeUndeclaredFindings = report.findings.filter((item) => item.id === "subagent.skill_scope.none" && item.priority === "P1");
  if (scope.static_control_status === "EXACT_MATCH") {
    const exactAgentNames = [...EXACT_SUBAGENT_POLICIES.keys()];
    if (scope.schema_version !== "baishang-fixed-subagent-skill-scope.v1"
      || scope.authority !== "SOURCE_CORDIS_STATIC_ONLY"
      || scope.host_version !== report.host?.version
      || scope.catalog_isolation?.per_child_isolated_skill_catalog_supported !== false
      || scope.catalog_isolation?.fallback !== "DENY_GENERIC_SKILL_OR_USE_DETERMINISTIC_WRAPPER"
      || !sameStrings(scope.denied_capabilities, DENIED_SUBAGENT_CAPABILITIES)
      || scope.contract?.status !== "EXACT_MATCH"
      || scope.contract?.path !== FIXED_SCOPE_CONTRACT_PATH
      || scope.contract?.expected_sha256 !== FIXED_SCOPE_CONTRACT_SHA256
      || scope.contract?.actual_sha256 !== FIXED_SCOPE_CONTRACT_SHA256
      || scope.capability_evidence?.status !== "EXACT_MATCH"
      || !Array.isArray(scope.capability_evidence?.files)
      || !sameStrings(
        scope.capability_evidence.files.map((file) => file?.expected_sha256),
        [...CAPABILITY_EVIDENCE.keys()]
      )
      || !Array.isArray(scope.capability_evidence?.issues)
      || scope.capability_evidence.issues.length !== 0
      || scope.capability_evidence.files.some((file) => {
        const expected = CAPABILITY_EVIDENCE.get(file?.expected_sha256);
        return !expected
          || file?.package !== expected.package
          || file?.path !== expected.path
          || file?.status !== "EXACT_MATCH"
          || file?.expected_sha256 !== file?.actual_sha256
          || !Array.isArray(file?.missing_markers)
          || file.missing_markers.length !== 0
          || !Array.isArray(file?.present_forbidden_markers)
          || file.present_forbidden_markers.length !== 0;
      })) {
      throw new Error("declared subagent Skill scope evidence is incomplete");
    }
    if (scope.issues.length !== 0
        || !sameStrings(sourceAgentNames, exactAgentNames)
        || !sameStrings(scopeAgentNames, exactAgentNames)
        || source.cordis.subagents.some((agent) => {
          const policy = EXACT_SUBAGENT_POLICIES.get(agent.tool_name);
          return !policy
            || agent.provider !== "spawn"
            || agent.max_depth !== 1
            || !sameStrings(agent.allowed_tools, policy.allowed_tools)
            || agent.skill_visibility !== "EXPLICITLY_NOT_ALLOWED";
        })
        || scope.agents.some((agent) => agent.issues.length !== 0
          || agent.skill_visibility !== "EXPLICITLY_NOT_ALLOWED"
          || (() => {
            const policy = EXACT_SUBAGENT_POLICIES.get(agent.tool_name);
            return !policy
              || agent.decision_mode !== policy.decision_mode
              || agent.basis !== policy.basis
              || agent.capability_status !== policy.capability_status
              || !sameStrings(agent.allowed_tools, policy.allowed_tools)
              || agent.wrapper_tools?.length !== 0
              || agent.wrapper_package !== null
              || agent.wrapper_evidence !== null;
          })())
        || scopePolicyFindings.length !== 0
        || scopeUndeclaredFindings.length !== 0) {
      throw new Error("exact subagent Skill scope evidence is inconsistent");
    }
  } else if (scope.static_control_status === "MISMATCH") {
    if (scope.issues.length === 0 || scopePolicyFindings.length !== 1 || scopeUndeclaredFindings.length !== 0) {
      throw new Error("mismatched subagent Skill scope finding is inconsistent");
    }
  } else if (scope.static_control_status === "UNDECLARED") {
    if (scope.contract !== null
        || scope.capability_evidence !== null
        || scope.issues.length === 0
        || scopePolicyFindings.length !== 0
        || scopeUndeclaredFindings.length !== 1
        || scope.agents.some((agent) => agent.skill_visibility !== "EXPLICITLY_NOT_ALLOWED"
          || agent.capability_status !== "UNDECLARED"
          || agent.issues.length !== 0
          || Object.hasOwn(agent, "decision_mode")
          || Object.hasOwn(agent, "basis")
          || agent.wrapper_tools?.length !== 0
          || agent.wrapper_package !== null
          || agent.wrapper_evidence !== null)
        || JSON.stringify([...sourceAgentNames].sort()) !== JSON.stringify([...scopeAgentNames].sort())) {
      throw new Error("undeclared subagent Skill scope finding is inconsistent");
    }
  }

  const expectedFindings = expectedFindingPriorities(report);
  const actualFindingPriorities = new Map();
  for (const finding of report.findings) {
    if (actualFindingPriorities.has(finding.id)) throw new Error(`duplicate audit finding: ${finding.id}`);
    actualFindingPriorities.set(finding.id, finding.priority);
  }
  if (actualFindingPriorities.size !== expectedFindings.size
      || [...expectedFindings].some(([id, priority]) => actualFindingPriorities.get(id) !== priority)) {
    throw new Error("audit findings conflict with underlying architecture evidence");
  }

  const counts = { P0: 0, P1: 0, P2: 0 };
  for (const finding of report.findings) {
    if (!Object.hasOwn(counts, finding?.priority)) throw new Error("audit finding priority is invalid");
    counts[finding.priority] += 1;
  }
  if (report.summary?.findings !== report.findings.length
      || counts.P0 !== report.summary?.P0
      || counts.P1 !== report.summary?.P1
      || counts.P2 !== report.summary?.P2
      || (counts.P0 === 0 ? "PASS" : "BLOCKED") !== report.overall_status) {
    throw new Error("audit status is inconsistent with P0 findings");
  }
}

function badge(status) {
  const tone = status === "PASS" || status === "MATCH" ? "ok" : status === "SOURCE_ONLY" ? "neutral" : "bad";
  return `<span class="badge ${tone}">${escapeHtml(status)}</span>`;
}

function pluginRows(plugins) {
  return plugins.map((plugin) => `<tr>
    <td><code>${escapeHtml(plugin.name)}</code></td>
    <td>${escapeHtml(plugin.source_version ?? "—")}</td>
    <td>${escapeHtml(plugin.installed_version ?? "—")}</td>
    <td>${escapeHtml(plugin.expected_version ?? "—")}</td>
    <td>${badge(plugin.status)}</td>
  </tr>`).join("\n");
}

function findingCards(findings) {
  if (!findings.length) return '<div class="empty">本次审计没有发现问题。</div>';
  return findings.map((item) => `<article class="finding ${item.priority.toLowerCase()}">
    <div class="finding-head"><span>${escapeHtml(item.priority)}</span><code>${escapeHtml(item.id)}</code></div>
    <h3>${escapeHtml(item.title)}</h3>
    <p>${escapeHtml(item.remediation)}</p>
    <details><summary>查看证据</summary><pre>${escapeHtml(JSON.stringify(item.evidence, null, 2))}</pre></details>
  </article>`).join("\n");
}

function renderHtml(report) {
  const source = report.presets.source;
  const system = report.presets.system;
  const subagentScope = source.subagent_skill_scope;
  const renderedSubagents = subagentScope.agents
    .map((agent) => `${agent.tool_name}: ${agent.skill_visibility} / ${agent.capability_status}`)
    .join(" · ");
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>百商AI · DSH 架构审计</title>
<style>
:root{color-scheme:dark;--bg:#08111d;--panel:#101d2b;--line:#23364a;--text:#eaf1f8;--muted:#94a6b8;--cyan:#55d8dc;--green:#63d59a;--red:#ff806f;--amber:#f6c56f}*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 80% -10%,#18374a 0,transparent 38%),var(--bg);color:var(--text);font:15px/1.65 Inter,ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif}.wrap{width:min(1180px,calc(100% - 36px));margin:auto;padding:52px 0 76px}.eyebrow{color:var(--cyan);font-weight:700;letter-spacing:.14em;text-transform:uppercase}.hero{display:grid;grid-template-columns:1fr auto;gap:28px;align-items:end;border-bottom:1px solid var(--line);padding-bottom:28px}.hero h1{font-size:clamp(34px,6vw,68px);line-height:1.02;letter-spacing:-.045em;margin:8px 0 14px}.hero p{max-width:760px;color:var(--muted);margin:0}.status{font-size:24px;padding:14px 20px;border:1px solid var(--line);border-radius:999px}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:24px 0}.metric,.panel,.finding{background:linear-gradient(145deg,#132334,#0d1925);border:1px solid var(--line);border-radius:18px}.metric{padding:18px}.metric strong{display:block;font-size:28px}.metric span{color:var(--muted)}.panel{padding:24px;margin-top:16px}.panel h2{margin:0 0 16px;font-size:21px}.badge{display:inline-flex;padding:3px 9px;border-radius:999px;border:1px solid}.badge.ok{color:var(--green);border-color:#266a4b}.badge.bad{color:var(--red);border-color:#85433d}.badge.neutral{color:var(--amber);border-color:#725c31}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:12px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.08em}code{font-family:"SFMono-Regular",Consolas,monospace;font-size:.88em}.findings{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}.finding{padding:20px}.finding.p0{border-color:#6e3c38}.finding.p1{border-color:#675631}.finding-head{display:flex;justify-content:space-between;gap:12px;color:var(--muted)}.finding-head span{font-weight:800;color:var(--amber)}.finding.p0 .finding-head span{color:var(--red)}.finding h3{margin:12px 0 6px}.finding p{color:var(--muted);margin:0}.finding details{margin-top:12px}.finding pre{white-space:pre-wrap;overflow:auto;background:#07101a;border-radius:10px;padding:12px;color:#b8c8d8}.scope{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}.scope-card{border-left:3px solid var(--cyan);padding-left:16px}.scope-card p{color:var(--muted);margin:4px 0}.foot{margin-top:24px;color:var(--muted);font-size:13px}.empty{color:var(--green)}@media(max-width:800px){.hero{grid-template-columns:1fr}.grid{grid-template-columns:repeat(2,1fr)}.findings,.scope{grid-template-columns:1fr}table{display:block;overflow-x:auto}}
</style></head><body><main class="wrap">
<header class="hero"><div><div class="eyebrow">Local architecture review · advisory only</div><h1>百商AI DSH<br>架构审计</h1><p>Profile、Preset、插件、固定子代理和 Skill scope 的本地只读基线。此报告不代表运行时多模态、平台登录、付费生成或发布成功。</p></div><div class="status">${badge(report.overall_status)}</div></header>
<section class="grid"><div class="metric"><strong>${report.summary.P0}</strong><span>P0 blockers</span></div><div class="metric"><strong>${report.summary.P1}</strong><span>P1 improvements</span></div><div class="metric"><strong>${source.skills.names.length}</strong><span>source Skills</span></div><div class="metric"><strong>${report.plugins.length}</strong><span>plugins inventoried</span></div></section>
<section class="panel"><h2>插件版本基线</h2><table><thead><tr><th>Package</th><th>Source</th><th>Installed</th><th>Expected</th><th>Status</th></tr></thead><tbody>${pluginRows(report.plugins)}</tbody></table></section>
<section class="panel"><h2>Profile / Preset / Scope</h2><div class="scope"><div class="scope-card"><strong>Host & Profile</strong><p>Host ${escapeHtml(report.host?.version ?? "未采集")} · bundles ${escapeHtml(report.profile?.bundles?.length ?? 0)} · dependencies ${escapeHtml(Object.keys(report.profile?.dependencies ?? {}).length)}</p></div><div class="scope-card"><strong>Preset tree</strong><p>source ${escapeHtml(source.tree.tree_sha256.slice(0,12))} · system ${escapeHtml(system?.tree?.tree_sha256?.slice(0,12) ?? "未采集")} · ${system?.matches_source ? "MATCH" : "DRIFT"}</p></div><div class="scope-card"><strong>Main Skill scope</strong><p>includeDefaultRoots=${escapeHtml(source.cordis.skill_scope.include_default_roots.join(","))} · ${escapeHtml(source.skills.names.length)} Skills</p></div><div class="scope-card"><strong>Fixed subagents</strong><p>${escapeHtml(renderedSubagents || "none")}</p><p>static=${escapeHtml(subagentScope.static_control_status)} · runtime=${escapeHtml(subagentScope.runtime_status)}</p></div></div></section>
<section class="panel"><h2>审计发现</h2><div class="findings">${findingCards(report.findings)}</div></section>
<p class="foot">Observed ${escapeHtml(report.observed_at)} · guarantees: network 0 / process control 0 / database 0 / credentials 0 / production writes 0 · source JSON: audit.json</p>
</main></body></html>`;
}

const [inputPath, outputDirectory] = process.argv.slice(2);
if (!isAbsolute(inputPath ?? "") || !isAbsolute(outputDirectory ?? "") || process.argv.length !== 4) {
  console.error("Usage: node render_architecture_audit.mjs /absolute/audit.json /absolute/new-output-directory");
  process.exitCode = 2;
} else {
  try {
    if (await access(outputDirectory).then(() => true, () => false)) throw new Error("output directory already exists");
    const raw = await readFile(inputPath, "utf8");
    if (Buffer.byteLength(raw) > 4 * 1024 * 1024) throw new Error("audit JSON is too large");
    const report = JSON.parse(raw);
    validate(report);
    await mkdir(outputDirectory, { recursive: false, mode: 0o700 });
    for (const [name, content] of [["audit.json", `${JSON.stringify(report, null, 2)}\n`], ["index.html", renderHtml(report)]]) {
      const handle = await open(join(outputDirectory, name), "wx", 0o600);
      try {
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
      }
    }
    process.stdout.write(`${join(outputDirectory, "index.html")}\n`);
  } catch (error) {
    console.error(`render_architecture_audit.mjs: ${error?.message ?? String(error)}`);
    process.exitCode = 1;
  }
}
