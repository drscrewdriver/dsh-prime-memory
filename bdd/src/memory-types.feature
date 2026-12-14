# @bdd-source: src/memory-types.ts
# @bdd-anchor: TypeFamily
# @bdd-anchor: HOST_MEMORY_TYPES
# @bdd-anchor: LEGACY_MEMORY_TYPES
# @bdd-anchor: EXTERNAL_MEMORY_TYPES
# @bdd-anchor: NON_EXTRACT_TYPES
# @bdd-anchor: UNCLASSIFIED_DIR
# @bdd-hash: e810dd72b0e1

Feature: memory-types
  作为本仓维护者
  我需要 src/memory-types.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】memory-types 的导出面与锚点一致
    Given 源码文件 "src/memory-types.ts" 存在于当前工作树
    And 其导出面包含 `TypeFamily`、`HOST_MEMORY_TYPES`、`LEGACY_MEMORY_TYPES`、`EXTERNAL_MEMORY_TYPES`、`NON_EXTRACT_TYPES`、`UNCLASSIFIED_DIR`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/memory-types.feature 的锚点与源码导出一一对应

  Scenario: 【现状】memory-types 的镜像与源码同 commit 维护
    Given 源码文件 "src/memory-types.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
