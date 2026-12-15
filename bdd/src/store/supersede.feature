# @bdd-source: src/store/supersede.ts
# @bdd-anchor: SUPERSEDE_METADATA_KEY
# @bdd-anchor: RetireReason
# @bdd-anchor: SupersedeInfo
# @bdd-anchor: withSupersedeMarker
# @bdd-anchor: readSupersedeMarker
# @bdd-anchor: stripSupersedeMarker
# @bdd-hash: 49e5dd219d2b

Feature: store/supersede
  作为本仓维护者
  我需要 src/store/supersede.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】store/supersede 的导出面与锚点一致
    Given 源码文件 "src/store/supersede.ts" 存在于当前工作树
    And 其导出面包含 `SUPERSEDE_METADATA_KEY`、`RetireReason`、`SupersedeInfo`、`withSupersedeMarker`、`readSupersedeMarker`、`stripSupersedeMarker`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/store/supersede.feature 的锚点与源码导出一一对应

  Scenario: 【现状】store/supersede 的镜像与源码同 commit 维护
    Given 源码文件 "src/store/supersede.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
