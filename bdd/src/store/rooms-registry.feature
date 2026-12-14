# @bdd-source: src/store/rooms-registry.ts
# @bdd-anchor: ROOMS_REGISTRY_FILE_VERSION
# @bdd-anchor: RoomRegistryEntry
# @bdd-anchor: RoomRegistryInput
# @bdd-anchor: isRoomSlug
# @bdd-anchor: majorOf
# @bdd-anchor: RoomRegistryStore
# @bdd-hash: 0b66ba9131b2

Feature: store/rooms-registry
  作为本仓维护者
  我需要 src/store/rooms-registry.ts 的对外行为被规格化描述
  以便该文件的公开契约被改动时能先被门禁拦下

  Scenario: 【现状】store/rooms-registry 的导出面与锚点一致
    Given 源码文件 "src/store/rooms-registry.ts" 存在于当前工作树
    And 其导出面包含 `ROOMS_REGISTRY_FILE_VERSION`、`RoomRegistryEntry`、`RoomRegistryInput`、`isRoomSlug`、`majorOf`、`RoomRegistryStore`
    When 运行本仓门禁测试（含 bdd-anchors 核对）
    Then 镜像 bdd/src/store/rooms-registry.feature 的锚点与源码导出一一对应

  Scenario: 【现状】store/rooms-registry 的镜像与源码同 commit 维护
    Given 源码文件 "src/store/rooms-registry.ts" 的内容指纹记录在镜像头部
    When 源码被修改而镜像未随之重生成
    Then `npm run bdd:check` 列出该镜像漂移并退码 1
