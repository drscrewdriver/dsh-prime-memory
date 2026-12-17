# @bdd-source: src/prompts/l1-extraction.ts
# @bdd-anchor: EXTRACT_MEMORIES_SYSTEM_PROMPT
# @bdd-anchor: EXTRACT_WORK_MEMORIES_SYSTEM_PROMPT
# @bdd-anchor: EXTRACT_ALL_MEMORIES_SYSTEM_PROMPT
# @bdd-anchor: getExtractMemoriesSystemPrompt
# @bdd-anchor: formatExtractionPrompt
# @bdd-hash: 8adf00bf919e

Feature: prompts/l1-extraction
  作为本仓维护者
  我需要 src/prompts/l1-extraction.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】prompts/l1-extraction 的导出面与锚点一致
    Given 源码文件 "src/prompts/l1-extraction.ts" 存在于当前工作树
    And 其导出面包含 `EXTRACT_MEMORIES_SYSTEM_PROMPT`、`EXTRACT_WORK_MEMORIES_SYSTEM_PROMPT`、`EXTRACT_ALL_MEMORIES_SYSTEM_PROMPT`、`getExtractMemoriesSystemPrompt`、`formatExtractionPrompt`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/prompts/l1-extraction.feature 的锚点与源码导出一一对应

  Scenario: 【现状】prompts/l1-extraction 的镜像与源码同 commit 维护
    Given 源码文件 "src/prompts/l1-extraction.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
