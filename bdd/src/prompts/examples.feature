# @bdd-source: src/prompts/examples.ts
# @bdd-anchor: FEW_SHOT_BUDGET
# @bdd-anchor: TITLE_GOOD_EXAMPLES
# @bdd-anchor: TITLE_BAD_EXAMPLES
# @bdd-anchor: renderGoodExample
# @bdd-anchor: EXTRACTION_FEW_SHOT
# @bdd-anchor: SKELETON_ELEMENTS
# @bdd-hash: fcf3da2f7e28

Feature: prompts/examples
  作为本仓维护者
  我需要 src/prompts/examples.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】prompts/examples 的导出面与锚点一致
    Given 源码文件 "src/prompts/examples.ts" 存在于当前工作树
    And 其导出面包含 `FEW_SHOT_BUDGET`、`TITLE_GOOD_EXAMPLES`、`TITLE_BAD_EXAMPLES`、`renderGoodExample`、`EXTRACTION_FEW_SHOT`、`SKELETON_ELEMENTS`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/prompts/examples.feature 的锚点与源码导出一一对应

  Scenario: 【现状】prompts/examples 的镜像与源码同 commit 维护
    Given 源码文件 "src/prompts/examples.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
