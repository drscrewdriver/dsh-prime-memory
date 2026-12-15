# @bdd-source: client/src/entry.tsx
# @bdd-anchor: inject
# @bdd-anchor: SETTINGS_SEAT
# @bdd-anchor: EXPLORER_ID
# @bdd-anchor: ExplorerOpenAck
# @bdd-anchor: LayoutLike
# @bdd-anchor: OPEN_EXPLORER_EVENT
# @bdd-hash: cae96fdd78ec

Feature: entry
  作为本仓维护者
  我需要 client/src/entry.tsx 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】entry 的导出面与锚点一致
    Given 源码文件 "client/src/entry.tsx" 存在于当前工作树
    And 其导出面包含 `inject`、`SETTINGS_SEAT`、`EXPLORER_ID`、`ExplorerOpenAck`、`LayoutLike`、`OPEN_EXPLORER_EVENT`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/client/src/entry.feature 的锚点与源码导出一一对应

  Scenario: 【现状】entry 的镜像与源码同 commit 维护
    Given 源码文件 "client/src/entry.tsx" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
