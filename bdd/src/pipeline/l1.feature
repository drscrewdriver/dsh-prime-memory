# @bdd-source: src/pipeline/l1.ts
# @bdd-anchor: MAX_SCENE_CHUNK_CHARS
# @bdd-anchor: ExtractionResult
# @bdd-anchor: FamilyStates
# @bdd-anchor: PendingMemory
# @bdd-anchor: mergeAxes
# @bdd-anchor: toStoreRecord
# @bdd-hash: 2b8f96737526

Feature: pipeline/l1
  作为本仓维护者
  我需要 src/pipeline/l1.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】pipeline/l1 的导出面与锚点一致
    Given 源码文件 "src/pipeline/l1.ts" 存在于当前工作树
    And 其导出面包含 `MAX_SCENE_CHUNK_CHARS`、`ExtractionResult`、`FamilyStates`、`PendingMemory`、`mergeAxes`、`toStoreRecord`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/pipeline/l1.feature 的锚点与源码导出一一对应

  Scenario: 【现状】pipeline/l1 的镜像与源码同 commit 维护
    Given 源码文件 "src/pipeline/l1.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
