# @bdd-source: client/src/copy.ts
# @bdd-anchor: GRAPH_FEATURE_LABEL
# @bdd-anchor: GRAPH_TOOL_LABEL
# @bdd-anchor: GRAPH_BUDGET_LABEL
# @bdd-anchor: graphEnableHint
# @bdd-anchor: graphSwitchDesc
# @bdd-hash: 6eb69013d5c6

Feature: copy
  作为本仓维护者
  我需要 client/src/copy.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】copy 的导出面与锚点一致
    Given 源码文件 "client/src/copy.ts" 存在于当前工作树
    And 其导出面包含 `GRAPH_FEATURE_LABEL`、`GRAPH_TOOL_LABEL`、`GRAPH_BUDGET_LABEL`、`graphEnableHint`、`graphSwitchDesc`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/client/src/copy.feature 的锚点与源码导出一一对应

  Scenario: 【现状】copy 的镜像与源码同 commit 维护
    Given 源码文件 "client/src/copy.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
