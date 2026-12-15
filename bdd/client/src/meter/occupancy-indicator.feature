# @bdd-source: client/src/meter/occupancy-indicator.ts
# @bdd-anchor: MeterSnapshotView
# @bdd-anchor: initOccupancyIndicator
# @bdd-anchor: noteOccupancySession
# @bdd-anchor: onMeterPanelOpen
# @bdd-anchor: onMeterSnapshotUpdate
# @bdd-anchor: currentMeterSnapshot
# @bdd-hash: e4e152c25327

Feature: meter/occupancy-indicator
  作为本仓维护者
  我需要 client/src/meter/occupancy-indicator.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】meter/occupancy-indicator 的导出面与锚点一致
    Given 源码文件 "client/src/meter/occupancy-indicator.ts" 存在于当前工作树
    And 其导出面包含 `MeterSnapshotView`、`initOccupancyIndicator`、`noteOccupancySession`、`onMeterPanelOpen`、`onMeterSnapshotUpdate`、`currentMeterSnapshot`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/client/src/meter/occupancy-indicator.feature 的锚点与源码导出一一对应

  Scenario: 【现状】meter/occupancy-indicator 的镜像与源码同 commit 维护
    Given 源码文件 "client/src/meter/occupancy-indicator.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
