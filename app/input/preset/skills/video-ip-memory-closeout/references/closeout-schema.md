# 记忆收口输入规范

## 必填字段

- `package_manifest`：工作区内内容包 manifest。
- `package_id`、`run_id`、`completed_at`、`status`、`summary`。
- `artifacts`：每项含 `role`、`path`、`sha256`。
- `qc`：含 `status=PASS`、`visual_qc_status`、`reference_run`、`invariants_checked`。
- `publication`：只使用可证明的状态。

## 可选可沉淀字段

`new_rules` 每项必须包含：

- `id`、`classification`、`priority`、`scope`、`statement`
- `source`、`confirmed_at`、`status`、`supersedes`

`failure_lessons` 每项必须包含：

- `id`、`classification=DATED`、`observed_at`
- `symptom`、`cause`、`correction`、`source`、`status`

## 禁止字段

禁止任何层级出现 `password`、`cookie`、`api_key`、`secret`、`credential`、`verification_code`。不要把聊天全文、推理过程或平台临时登录态塞入 `summary`。
