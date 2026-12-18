# @bdd-source: src/prompts/graph-projection.ts
# @bdd-anchor: GRAPH_RECORD_TEXT_LIMIT
# @bdd-anchor: GRAPH_PROMPT_FACTS_PER_NODE
# @bdd-anchor: GRAPH_PROMPT_FACT_CHARS
# @bdd-anchor: GRAPH_PROMPT_CONCEPTS_CAP
# @bdd-anchor: GRAPH_EMPTY_RESULT_HINT
# @bdd-anchor: GRAPH_PROJECTION_EXAMPLE
# @bdd-hash: ce7ea4080fdc

Feature: prompts/graph-projection
  作为本仓维护者
  我需要 src/prompts/graph-projection.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】prompts/graph-projection 的导出面与锚点一致
    Given 源码文件 "src/prompts/graph-projection.ts" 存在于当前工作树
    And 其导出面包含 `GRAPH_RECORD_TEXT_LIMIT`、`GRAPH_PROMPT_FACTS_PER_NODE`、`GRAPH_PROMPT_FACT_CHARS`、`GRAPH_PROMPT_CONCEPTS_CAP`、`GRAPH_EMPTY_RESULT_HINT`、`GRAPH_PROJECTION_EXAMPLE`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/prompts/graph-projection.feature 的锚点与源码导出一一对应

  Scenario: 【现状】prompts/graph-projection 的镜像与源码同 commit 维护
    Given 源码文件 "src/prompts/graph-projection.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
