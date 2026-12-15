# @bdd-source: client/src/i18n-core.ts
# @bdd-anchor: I18N_NS
# @bdd-anchor: LocaleServiceLike
# @bdd-anchor: identityOf
# @bdd-anchor: fill
# @bdd-anchor: registerDictionaries
# @bdd-anchor: makeTr
# @bdd-hash: 2be5437dbaf2

Feature: i18n-core
  作为本仓维护者
  我需要 client/src/i18n-core.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】i18n-core 的导出面与锚点一致
    Given 源码文件 "client/src/i18n-core.ts" 存在于当前工作树
    And 其导出面包含 `I18N_NS`、`LocaleServiceLike`、`identityOf`、`fill`、`registerDictionaries`、`makeTr`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/client/src/i18n-core.feature 的锚点与源码导出一一对应

  Scenario: 【现状】i18n-core 的镜像与源码同 commit 维护
    Given 源码文件 "client/src/i18n-core.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
