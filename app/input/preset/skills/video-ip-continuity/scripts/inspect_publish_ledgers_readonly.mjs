#!/usr/bin/env node

import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";

const PLATFORMS = Object.freeze(["douyin", "wechat_channels", "kuaishou"]);
const NON_CONSUMING_PLATFORM_TABLES = new Set(["platform_account_check_intents"]);
const HEX64 = /^[0-9a-f]{64}$/u;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/u;

function fail(message) {
  process.stdout.write(`${JSON.stringify({
    schema_version: "fresh-publish-ledger-inspection.v1",
    valid: false,
    error: message,
    ledger_writes: 0
  })}\n`);
  process.exitCode = 2;
}

function exactKeys(value, keys, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || Object.keys(value).some((key) => !keys.includes(key))) {
    throw new Error(`${label} keys mismatch`);
  }
}

function secureDbPath(value, label) {
  if (typeof value !== "string" || !isAbsolute(value)) throw new Error(`${label} must be an absolute path`);
  const info = lstatSync(value);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${label} must be a regular non-symlink file`);
  const actual = realpathSync(value);
  if (actual !== value) throw new Error(`${label} must already be canonical`);
  if ((info.mode & 0o777) !== 0o600) throw new Error(`${label} must have private mode 0600`);
  const parent = dirname(value);
  const parentInfo = lstatSync(parent);
  if (!parentInfo.isDirectory() || parentInfo.isSymbolicLink() || realpathSync(parent) !== parent ||
      (parentInfo.mode & 0o777) !== 0o700) {
    throw new Error(`${label} parent must be a canonical private directory with mode 0700`);
  }
  return actual;
}

function quote(identifier) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function scalar(db, sql, ...params) {
  const row = db.prepare(sql).get(...params);
  return Number(Object.values(row)[0]);
}

function exactValueHits(db, candidates) {
  const hits = Object.fromEntries(Object.keys(candidates).map((key) => [key, 0]));
  const tables = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type='table' AND name LIKE 'platform_%'
    ORDER BY name
  `).all().map((row) => String(row.name))
    .filter((table) => !NON_CONSUMING_PLATFORM_TABLES.has(table));
  for (const table of tables) {
    const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all()
      .filter((column) => String(column.type).toUpperCase().includes("TEXT"))
      .map((column) => String(column.name));
    for (const column of columns) {
      const statement = db.prepare(`SELECT count(*) AS n FROM ${quote(table)} WHERE ${quote(column)}=?`);
      for (const [key, value] of Object.entries(candidates)) hits[key] += Number(statement.get(value).n);
    }
  }
  return hits;
}

function inspectPublishLedger(path, input) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON");
    const integrity = String(db.prepare("PRAGMA integrity_check").get().integrity_check);
    if (integrity !== "ok") throw new Error("publish ledger integrity_check failed");
    const schemaRow = db.prepare("SELECT value FROM platform_publish_schema_meta WHERE key='schema_version'").get();
    const schemaVersion = String(schemaRow?.value ?? "");
    if (!["9", "10"].includes(schemaVersion)) {
      throw new Error("publish ledger schema_version must be 9 or 10");
    }

    const requiredTables = [
      "platform_publish_runs",
      "platform_publish_retry_successor_runs",
      "platform_publish_manual_successor_runs",
      "platform_publish_asset_claims"
    ];
    if (schemaVersion === "10") requiredTables.push("platform_account_check_intents");
    const present = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name));
    if (requiredTables.some((table) => !present.has(table))) throw new Error("publish ledger is missing required tables");

    const consumed = requiredTables.slice(0, 3).some((table) => scalar(
      db,
      `SELECT count(*) AS n FROM ${quote(table)} WHERE package_id=? OR package_digest=?`,
      input.package_id,
      input.manifest_digest
    ) > 0);
    const claim = db.prepare(`
      SELECT count(*) AS n FROM platform_publish_asset_claims
      WHERE platform=? AND account=? AND asset_sha256=?
    `);
    const claimedPlatforms = PLATFORMS.filter((platform) =>
      Number(claim.get(platform, input.platform_accounts[platform], input.video_sha256).n) > 0
    );
    const exactHits = exactValueHits(db, {
      target_id: input.target_id,
      package_id: input.package_id,
      manifest_digest: input.manifest_digest,
      video_sha256: input.video_sha256
    });
    return {
      schema_version: schemaVersion,
      integrity,
      package_consumed: consumed,
      asset_claimed_platforms: claimedPlatforms,
      exact_value_hits: exactHits
    };
  } finally {
    db.close();
  }
}

function inspectGenerationLedger(path, input) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON");
    const integrity = String(db.prepare("PRAGMA integrity_check").get().integrity_check);
    if (integrity !== "ok") throw new Error("generation ledger integrity_check failed");
    const columns = new Set(db.prepare("PRAGMA table_info(ark_submissions)").all().map((row) => String(row.name)));
    const required = [
      "approval_id", "job_id", "job_digest", "output_dir", "state", "task_id",
      "outcome_code", "created_at", "updated_at"
    ];
    if (required.some((column) => !columns.has(column))) throw new Error("generation ledger schema is incomplete");
    const rows = db.prepare(`
      SELECT approval_id, job_id, job_digest, output_dir, state, task_id, outcome_code,
             created_at, updated_at
      FROM ark_submissions
      WHERE approval_id=? OR job_id=? OR job_digest=? OR output_dir=? OR task_id=?
      ORDER BY approval_id
    `).all(
      input.approval_id,
      input.job_id,
      input.job_digest,
      input.output_dir,
      input.task_id
    );
    const matching = rows.filter((row) =>
      row.approval_id === input.approval_id && row.job_id === input.job_id &&
      row.job_digest === input.job_digest && row.output_dir === input.output_dir &&
      row.task_id === input.task_id && row.state === "SUCCEEDED" &&
      row.outcome_code === "SOURCE_MECHANICAL_QC_PASSED"
    );
    return {
      integrity,
      related_rows: rows.length,
      exact_succeeded_rows: matching.length,
      state: matching.length === 1 ? String(matching[0].state) : null,
      outcome_code: matching.length === 1 ? String(matching[0].outcome_code) : null,
      created_at: matching.length === 1 ? String(matching[0].created_at) : null,
      updated_at: matching.length === 1 ? String(matching[0].updated_at) : null
    };
  } finally {
    db.close();
  }
}

function inspectRightsAuthority(path, input) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only=ON");
    const integrity = String(db.prepare("PRAGMA integrity_check").get().integrity_check);
    if (integrity !== "ok") throw new Error("rights authority integrity_check failed");
    const tableNames = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
      .map((row) => String(row.name));
    if (JSON.stringify(tableNames) !== JSON.stringify(["ark_rights_authorities"])) {
      throw new Error("rights authority schema tables drift");
    }
    const tableList = db.prepare("PRAGMA table_list('ark_rights_authorities')").all();
    if (tableList.length !== 1 || ![6,10].includes(Number(tableList[0].ncol)) || Number(tableList[0].strict) !== 1 || Number(tableList[0].wr)!==0) {
      throw new Error("rights authority table must be exact STRICT schema");
    }
    const jsonRecords = Number(tableList[0].ncol) === 6;
    const expectedColumns = jsonRecords ? [
      ["rights_path", "TEXT", 1, 1], ["rights_sha256", "TEXT", 1, 0],
      ["task_id", "TEXT", 1, 0], ["version", "TEXT", 1, 0],
      ["record_json", "TEXT", 1, 0], ["created_at", "TEXT", 1, 0]
    ] : [
      ["rights_path", "TEXT", 1, 1], ["rights_sha256", "TEXT", 1, 0],
      ["task_id", "TEXT", 1, 0], ["version", "TEXT", 1, 0],
      ["character_name", "TEXT", 1, 0], ["authorization_sha256", "TEXT", 1, 0],
      ["human_message_id_sha256", "TEXT", 1, 0], ["human_turn", "INTEGER", 1, 0],
      ["confirmed_at", "TEXT", 1, 0], ["created_at", "TEXT", 1, 0]
    ];
    const columns = db.prepare("PRAGMA table_info(ark_rights_authorities)").all().map((row) => [
      String(row.name), String(row.type), Number(row.notnull), Number(row.pk)
    ]);
    if (JSON.stringify(columns) !== JSON.stringify(expectedColumns)) {
      throw new Error("rights authority columns/constraints drift");
    }
    const normalizeSql = sql => sql.replace('CREATE TABLE "ark_rights_authorities"','CREATE TABLE ark_rights_authorities')
      .replace(/\s+/gu,' ').replace(/\s*,\s*/gu,',').trim();
    const schemaSql = normalizeSql(String(db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='ark_rights_authorities'"
    ).get()?.sql ?? ""));
    const expectedSql = normalizeSql(jsonRecords ?
      'CREATE TABLE ark_rights_authorities ( rights_path TEXT PRIMARY KEY, rights_sha256 TEXT NOT NULL UNIQUE, task_id TEXT NOT NULL, version TEXT NOT NULL, record_json TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(task_id,version) ) STRICT' : (
      "CREATE TABLE ark_rights_authorities ( rights_path TEXT PRIMARY KEY, " +
      "rights_sha256 TEXT NOT NULL UNIQUE, task_id TEXT NOT NULL, version TEXT NOT NULL, " +
      "character_name TEXT NOT NULL, authorization_sha256 TEXT NOT NULL, " +
      "human_message_id_sha256 TEXT NOT NULL, human_turn INTEGER NOT NULL, " +
      "confirmed_at TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(task_id, version) ) STRICT"
    ));
    if (schemaSql !== expectedSql) throw new Error("rights authority CREATE TABLE contract drift");
    const indexes = db.prepare("PRAGMA index_list('ark_rights_authorities')").all().map((row) => ({
      unique: Number(row.unique),
      origin: String(row.origin),
      partial: Number(row.partial),
      columns: db.prepare(`PRAGMA index_info(${quote(String(row.name))})`).all()
        .map((column) => String(column.name))
    })).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
    const expectedIndexes = [
      { unique: 1, origin: "pk", partial: 0, columns: ["rights_path"] },
      { unique: 1, origin: "u", partial: 0, columns: ["rights_sha256"] },
      { unique: 1, origin: "u", partial: 0, columns: ["task_id", "version"] }
    ].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
    if (JSON.stringify(indexes) !== JSON.stringify(expectedIndexes)) {
      throw new Error("rights authority PK/UNIQUE index contract drift");
    }
    const rows = db.prepare(jsonRecords ? `
      SELECT rights_path,rights_sha256,task_id,version,record_json,created_at
      FROM ark_rights_authorities
      WHERE rights_path=? OR rights_sha256=? OR task_id=? OR
        (CASE WHEN json_valid(record_json) THEN json_extract(record_json,'$.authorizationSha256') END)=? OR
        (CASE WHEN json_valid(record_json) THEN json_extract(record_json,'$.humanMessageIdSha256') END)=?
      ORDER BY rights_path
    ` : `
      SELECT rights_path, rights_sha256, task_id, version, character_name,
             authorization_sha256, human_message_id_sha256, human_turn, confirmed_at, created_at
      FROM ark_rights_authorities
      WHERE rights_path=? OR rights_sha256=? OR task_id=? OR
            authorization_sha256=? OR human_message_id_sha256=?
      ORDER BY rights_path
    `).all(
      input.rights_path,
      input.rights_sha256,
      input.job_id,
      input.rights_authorization_sha256,
      input.rights_human_message_id_sha256
    ).map(row=>{
      if(!jsonRecords)return row;
      const record=JSON.parse(row.record_json);
      if(JSON.stringify(record)!==row.record_json)throw new Error('rights authority record JSON is not canonical');
      if(record?.rightsPath!==row.rights_path||record.rightsSha256!==row.rights_sha256||record.taskId!==row.task_id||record.version!==row.version)
        throw new Error('rights authority record locator drift');
      if(Object.hasOwn(record,'ownerId'))throw new Error('rights authority v4 record requires v4 input binding');
      exactKeys(record,['rightsPath','rightsSha256','taskId','version','characterName','authorizationSha256','humanMessageIdSha256','humanTurn','confirmedAt'],'legacy rights authority record');
      if(['rightsPath','taskId','version','characterName','confirmedAt'].some(key=>typeof record[key]!=='string'||!record[key])
        ||['rightsSha256','authorizationSha256','humanMessageIdSha256'].some(key=>typeof record[key]!=='string'||!HEX64.test(record[key]))
        ||!Number.isSafeInteger(record.humanTurn)||record.humanTurn<0||!Number.isFinite(Date.parse(record.confirmedAt)))
        throw new Error('legacy rights authority record values mismatch');
      return {rights_path:record.rightsPath,rights_sha256:record.rightsSha256,task_id:record.taskId,version:record.version,
        character_name:record.characterName,authorization_sha256:record.authorizationSha256,
        human_message_id_sha256:record.humanMessageIdSha256,human_turn:record.humanTurn,confirmed_at:record.confirmedAt,created_at:row.created_at};
    });
    const matching = rows.filter((row) =>
      row.rights_path === input.rights_path && row.rights_sha256 === input.rights_sha256 &&
      row.task_id === input.job_id && row.version === input.rights_version &&
      row.character_name === input.rights_character_name &&
      row.authorization_sha256 === input.rights_authorization_sha256 &&
      row.human_message_id_sha256 === input.rights_human_message_id_sha256 &&
      Number(row.human_turn) === input.rights_human_turn &&
      row.confirmed_at === input.rights_confirmed_at
    );
    const createdAt = matching.length === 1 ? Date.parse(String(matching[0].created_at)) : NaN;
    const confirmedAt = matching.length === 1 ? Date.parse(String(matching[0].confirmed_at)) : NaN;
    return {
      integrity,
      related_rows: rows.length,
      exact_rows: matching.length,
      created_at_valid: Number.isFinite(createdAt) && Number.isFinite(confirmedAt) && createdAt >= confirmedAt
    };
  } finally {
    db.close();
  }
}

try {
  const raw = process.argv[2];
  if (typeof raw !== "string") throw new Error("one JSON input argument is required");
  const input = JSON.parse(raw);
  exactKeys(input, [
    "publish_ledger_path", "generation_ledger_path", "rights_authority_ledger_path", "target_id", "package_id",
    "manifest_digest", "video_sha256", "platform_accounts", "approval_id",
    "job_id", "job_digest", "output_dir", "task_id", "rights_path", "rights_sha256",
    "rights_version", "rights_character_name", "rights_authorization_sha256",
    "rights_human_message_id_sha256", "rights_human_turn", "rights_confirmed_at"
  ], "input");
  if (!SAFE_ID.test(input.target_id) || !SAFE_ID.test(input.package_id) || !SAFE_ID.test(input.approval_id) ||
      !SAFE_ID.test(input.job_id) || !SAFE_ID.test(input.task_id)) throw new Error("input identifiers are invalid");
  if (!HEX64.test(input.manifest_digest) || !HEX64.test(input.video_sha256) || !HEX64.test(input.job_digest) ||
      !HEX64.test(input.rights_sha256) || !HEX64.test(input.rights_authorization_sha256) ||
      !HEX64.test(input.rights_human_message_id_sha256)) {
    throw new Error("input digests are invalid");
  }
  if (input.rights_version !== "V1" || typeof input.rights_character_name !== "string" ||
      !input.rights_character_name || !Number.isSafeInteger(input.rights_human_turn) ||
      input.rights_human_turn < 0 || !Number.isFinite(Date.parse(input.rights_confirmed_at))) {
    throw new Error("rights authority input is invalid");
  }
  exactKeys(input.platform_accounts, PLATFORMS, "platform_accounts");
  if (PLATFORMS.some((platform) => typeof input.platform_accounts[platform] !== "string" || !input.platform_accounts[platform])) {
    throw new Error("platform accounts are invalid");
  }
  const publishPath = secureDbPath(input.publish_ledger_path, "publish_ledger_path");
  const generationPath = secureDbPath(input.generation_ledger_path, "generation_ledger_path");
  const rightsAuthorityPath = secureDbPath(input.rights_authority_ledger_path, "rights_authority_ledger_path");
  const publish = inspectPublishLedger(publishPath, input);
  const generation = inspectGenerationLedger(generationPath, input);
  const rightsAuthority = inspectRightsAuthority(rightsAuthorityPath, input);
  const valid = publish.package_consumed === false && publish.asset_claimed_platforms.length === 0 &&
    Object.values(publish.exact_value_hits).every((count) => count === 0) &&
    generation.related_rows === 1 && generation.exact_succeeded_rows === 1 &&
    rightsAuthority.related_rows === 1 && rightsAuthority.exact_rows === 1 &&
    rightsAuthority.created_at_valid === true;
  process.stdout.write(`${JSON.stringify({
    schema_version: "fresh-publish-ledger-inspection.v1",
    valid,
    publish,
    generation,
    rights_authority: rightsAuthority,
    ledger_writes: 0
  })}\n`);
  process.exitCode = valid ? 0 : 2;
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
