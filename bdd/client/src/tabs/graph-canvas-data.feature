# @bdd-source: client/src/tabs/graph-canvas-data.ts
# @bdd-anchor: GraphFull
# @bdd-anchor: LABEL_WIDTH_BUDGET
# @bdd-anchor: clipByWidth
# @bdd-anchor: STAR_COUNT
# @bdd-anchor: EGO_SUBGRAPH_HOPS
# @bdd-anchor: EGO_SUBGRAPH_CAP
# @bdd-hash: e8ba8730b719

Feature: tabs/graph-canvas-data
  作为本仓维护者
  我需要 client/src/tabs/graph-canvas-data.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】tabs/graph-canvas-data 的导出面与锚点一致
    Given 源码文件 "client/src/tabs/graph-canvas-data.ts" 存在于当前工作树
    And 其导出面包含 `GraphFull`、`LABEL_WIDTH_BUDGET`、`clipByWidth`、`STAR_COUNT`、`EGO_SUBGRAPH_HOPS`、`EGO_SUBGRAPH_CAP`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/client/src/tabs/graph-canvas-data.feature 的锚点与源码导出一一对应

  Scenario: 【现状】tabs/graph-canvas-data 的镜像与源码同 commit 维护
    Given 源码文件 "client/src/tabs/graph-canvas-data.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
