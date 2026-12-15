# @bdd-source: src/prompts/l1-dedup.ts
# @bdd-anchor: CONFLICT_DETECTION_SYSTEM_PROMPT
# @bdd-anchor: WORK_CONFLICT_DETECTION_SYSTEM_PROMPT
# @bdd-anchor: ALL_CONFLICT_DETECTION_SYSTEM_PROMPT
# @bdd-anchor: CONFLICT_ACTION_CLAUSE
# @bdd-anchor: CONFLICT_TYPE_CLAUSE
# @bdd-anchor: DedupPromptOptions
# @bdd-hash: 418a228b9235

Feature: prompts/l1-dedup
  作为本仓维护者
  我需要 src/prompts/l1-dedup.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】prompts/l1-dedup 的导出面与锚点一致
    Given 源码文件 "src/prompts/l1-dedup.ts" 存在于当前工作树
    And 其导出面包含 `CONFLICT_DETECTION_SYSTEM_PROMPT`、`WORK_CONFLICT_DETECTION_SYSTEM_PROMPT`、`ALL_CONFLICT_DETECTION_SYSTEM_PROMPT`、`CONFLICT_ACTION_CLAUSE`、`CONFLICT_TYPE_CLAUSE`、`DedupPromptOptions`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/prompts/l1-dedup.feature 的锚点与源码导出一一对应

  Scenario: 【现状】prompts/l1-dedup 的镜像与源码同 commit 维护
    Given 源码文件 "src/prompts/l1-dedup.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
