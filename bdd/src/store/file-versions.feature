# @bdd-source: src/store/file-versions.ts
# @bdd-anchor: STATE_FILE_VERSION
# @bdd-anchor: STATE_FILE_VERSION_LEGACY
# @bdd-anchor: SLOTS_FILE_VERSION
# @bdd-anchor: SESSION_MODES_FILE_VERSION
# @bdd-anchor: SESSION_MODES_FILE_VERSION_LEGACY
# @bdd-anchor: OCCUPANCY_FILE_VERSION
# @bdd-hash: 58ff5f6b2678

Feature: store/file-versions
  作为本仓维护者
  我需要 src/store/file-versions.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】store/file-versions 的导出面与锚点一致
    Given 源码文件 "src/store/file-versions.ts" 存在于当前工作树
    And 其导出面包含 `STATE_FILE_VERSION`、`STATE_FILE_VERSION_LEGACY`、`SLOTS_FILE_VERSION`、`SESSION_MODES_FILE_VERSION`、`SESSION_MODES_FILE_VERSION_LEGACY`、`OCCUPANCY_FILE_VERSION`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/store/file-versions.feature 的锚点与源码导出一一对应

  Scenario: 【现状】store/file-versions 的镜像与源码同 commit 维护
    Given 源码文件 "src/store/file-versions.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
