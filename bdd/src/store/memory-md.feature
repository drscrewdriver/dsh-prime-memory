# @bdd-source: src/store/memory-md.ts
# @bdd-anchor: MEMORY_TYPE_DIRS
# @bdd-anchor: UNSORTED_DIR
# @bdd-anchor: FRONTMATTER_KEYS
# @bdd-anchor: DIGEST_HEX
# @bdd-anchor: DISABLE_SUFFIX
# @bdd-anchor: WORKSPACE_SUBDIR
# @bdd-hash: 78fe4f233bb8

Feature: store/memory-md
  作为本仓维护者
  我需要 src/store/memory-md.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】store/memory-md 的导出面与锚点一致
    Given 源码文件 "src/store/memory-md.ts" 存在于当前工作树
    And 其导出面包含 `MEMORY_TYPE_DIRS`、`UNSORTED_DIR`、`FRONTMATTER_KEYS`、`DIGEST_HEX`、`DISABLE_SUFFIX`、`WORKSPACE_SUBDIR`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/store/memory-md.feature 的锚点与源码导出一一对应

  Scenario: 【现状】store/memory-md 的镜像与源码同 commit 维护
    Given 源码文件 "src/store/memory-md.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
