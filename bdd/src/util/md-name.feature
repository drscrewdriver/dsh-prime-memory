# @bdd-source: src/util/md-name.ts
# @bdd-anchor: NAME_MAX
# @bdd-anchor: NAME_CLIP_MAX
# @bdd-anchor: NAME_TARGET_MIN
# @bdd-anchor: NAME_TARGET_MAX
# @bdd-anchor: NARRATIVE_LEAD_INS
# @bdd-anchor: deriveName
# @bdd-hash: 31c1bf14b7e1

Feature: util/md-name
  作为本仓维护者
  我需要 src/util/md-name.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】util/md-name 的导出面与锚点一致
    Given 源码文件 "src/util/md-name.ts" 存在于当前工作树
    And 其导出面包含 `NAME_MAX`、`NAME_CLIP_MAX`、`NAME_TARGET_MIN`、`NAME_TARGET_MAX`、`NARRATIVE_LEAD_INS`、`deriveName`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/util/md-name.feature 的锚点与源码导出一一对应

  Scenario: 【现状】util/md-name 的镜像与源码同 commit 维护
    Given 源码文件 "src/util/md-name.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
