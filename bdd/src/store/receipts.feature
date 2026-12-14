# @bdd-source: src/store/receipts.ts
# @bdd-anchor: DIGEST_FORMAT
# @bdd-anchor: inputDigest
# @bdd-anchor: RECEIPTS_MAX_RUNS
# @bdd-anchor: ReceiptRetentionOptions
# @bdd-anchor: L1ReceiptKind
# @bdd-anchor: L1Receipt
# @bdd-hash: cab2369a56c1

Feature: store/receipts
  作为本仓维护者
  我需要 src/store/receipts.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】store/receipts 的导出面与锚点一致
    Given 源码文件 "src/store/receipts.ts" 存在于当前工作树
    And 其导出面包含 `DIGEST_FORMAT`、`inputDigest`、`RECEIPTS_MAX_RUNS`、`ReceiptRetentionOptions`、`L1ReceiptKind`、`L1Receipt`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/store/receipts.feature 的锚点与源码导出一一对应

  Scenario: 【现状】store/receipts 的镜像与源码同 commit 维护
    Given 源码文件 "src/store/receipts.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
