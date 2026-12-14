# @bdd-source: src/ext-memory/schema.ts
# @bdd-anchor: EXT_SYNC_DDL_VERSION
# @bdd-anchor: EXT_SHADOW_STATES
# @bdd-anchor: ExtShadowState
# @bdd-anchor: EXT_OUTBOX_INTENTS
# @bdd-anchor: ExtOutboxIntent
# @bdd-anchor: EXT_OUTBOX_STATUSES
# @bdd-hash: 3f66d32325d1

Feature: ext-memory/schema
  作为本仓维护者
  我需要 src/ext-memory/schema.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】ext-memory/schema 的导出面与锚点一致
    Given 源码文件 "src/ext-memory/schema.ts" 存在于当前工作树
    And 其导出面包含 `EXT_SYNC_DDL_VERSION`、`EXT_SHADOW_STATES`、`ExtShadowState`、`EXT_OUTBOX_INTENTS`、`ExtOutboxIntent`、`EXT_OUTBOX_STATUSES`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/ext-memory/schema.feature 的锚点与源码导出一一对应

  Scenario: 【现状】ext-memory/schema 的镜像与源码同 commit 维护
    Given 源码文件 "src/ext-memory/schema.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
