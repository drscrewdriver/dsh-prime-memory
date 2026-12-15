// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { createElement as h } from 'react'
import { mount } from './lib/render-dom.js'
import type { RpcFn } from '../client/src/rpc.js'

type Call = { endpoint: string; payload: unknown }
const ok = (value: unknown) => ({ ok: true, value })
const fail = (message: string) => ({ ok: false, error: { message } })
function fakeRpc(table: Record<string, (payload: unknown) => unknown>, calls: Call[]): RpcFn {
  return ((endpoint: string, payload: unknown) => {
    calls.push({ endpoint, payload })
    const handler = table[endpoint]
    if (handler) return Promise.resolve(handler(payload))
    return Promise.resolve(fail('unsupported'))
  }) as unknown as RpcFn
}
function payloads(calls: Call[], endpoint: string): unknown[] {
  return calls.filter((c) => c.endpoint === endpoint).map((c) => c.payload)
}
function buttonByText(root: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(label))
}

import { OverviewTab } from '../client/src/tabs/OverviewTab.js'
import { PersonaTab } from '../client/src/tabs/PersonaTab.js'
import { ScenesTab } from '../client/src/tabs/ScenesTab.js'
import { SkillsTab } from '../client/src/tabs/SkillsTab.js'

const STATS = {
  ok: true,
  dataDir: '/tmp/mem',
  family: 'auto',
  version: '0.32.2',
  l0Today: 12,
  l1Count: 34,
  l1TotalExtracted: 99,
  sceneCount: 5,
  personaChars: 0,
  hasPersona: false,
  lastExtractAt: null,
  lastL2At: null,
  lastL3At: null,
  memoriesSinceL2: 2,
  memoriesSinceL3: 7,
  pendingExtract: 1,
  message: 'extract-failed',
  thresholds: { l2MinNewMemories: 5, l3Interval: 20 },
}

describe('OverviewTab：统计瓦片 / settings 缺位降级 / 管线降级提示', () => {
  it('四个瓦片用 stats 真值，settings 不可用时只报降级不崩，降级 message 原样上屏', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/stats': () => ok(STATS),
      'dsh-memory/settings-get': () => ok({ supported: false, settings: {} }),
    }, calls)
    const harness = mount(h(OverviewTab, { rpc }))
    await harness.settle()
    const text = harness.text()
    expect(text).toContain('L0 今日消息')
    expect(text).toContain('L1 原子记忆')
    expect(text).toContain('L2 场景块')
    expect(text).toContain('待重试消息')
    expect(text).toContain('12')
    expect(text).toContain('34')
    expect(text).toContain('记忆概况')
    expect(text).toContain('settings 服务不可用，记忆模式开关未启用（记忆保持全开）。')
    // message !== 'running' 即管线降级：必须把服务端原话放在最前面
    expect(text).toContain('⚠ extract-failed。上方数据为最后一次成功读取的值，记忆功能当前未工作。')
    expect(payloads(calls, 'dsh-memory/stats').length).toBeGreaterThanOrEqual(1)
    expect(payloads(calls, 'dsh-memory/settings-get').length).toBeGreaterThanOrEqual(1)
    harness.unmount()
  })
})

const PERSONA_OK = { content: '画像正文甲' }

describe('PersonaTab：只读画像的三态与刷新', () => {
  it('有画像时给出字符数与正文，刷新再发一次 persona', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/persona': () => ok(PERSONA_OK) }, calls)
    const harness = mount(h(PersonaTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('5字符')
    expect(harness.text()).toContain('画像正文甲')
    const before = payloads(calls, 'dsh-memory/persona').length
    harness.clickText('刷新')
    await harness.settle()
    expect(payloads(calls, 'dsh-memory/persona').length).toBe(before + 1)
    harness.unmount()
  })

  it('读失败时报错并保留重试入口；空画像说“尚未生成”而不是假装加载中', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/persona': () => fail('boom') }, calls)
    const harness = mount(h(PersonaTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('画像读取失败：boom')
    expect(buttonByText(harness.container, '刷新')).toBeDefined()
    harness.unmount()

    const calls2: Call[] = []
    const rpc2 = fakeRpc({ 'dsh-memory/persona': () => ok({ content: '' }) }, calls2)
    const harness2 = mount(h(PersonaTab, { rpc: rpc2 }))
    await harness2.settle()
    expect(harness2.text()).toContain('未生成画像')
    expect(harness2.text()).toContain('画像尚未生成；蒸馏若干记忆后 L3 会自动产出。')
    harness2.unmount()
  })
})

const SCENE = {
  path: 'scene/persona-chat.md',
  heat: 3,
  updated: '2026-12-15T00:00:00.000Z',
  summary: '场景摘要乙',
  content: '场景正文丙',
}

describe('ScenesTab：场景卡默认收起，点头部才展开正文', () => {
  it('首屏只有头部与摘要，点 chevron 展开正文，再点收回', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/scenes': () => ok({ items: [SCENE] }) }, calls)
    const harness = mount(h(ScenesTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('1个场景块')
    expect(harness.text()).toContain(SCENE.path)
    expect(harness.text()).toContain('场景摘要乙')
    expect(harness.text()).not.toContain('场景正文丙')
    harness.click('.dsh-mem-scene-chev')
    await harness.settle()
    expect(harness.text()).toContain('场景正文丙')
    harness.click('.dsh-mem-scene-chev')
    await harness.settle()
    expect(harness.text()).not.toContain('场景正文丙')
    harness.unmount()
  })

  it('空列表给出 L2 的触发条件，不写“加载中”', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/scenes': () => ok({ items: [] }) }, calls)
    const harness = mount(h(ScenesTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('0个场景块')
    expect(harness.text()).toContain('暂无场景块。累计 5 条新记忆后 L2 会自动整合出第一个场景。')
    harness.unmount()
  })
})

describe('SkillsTab：空态按 producer 说真话，门控与晋升提示', () => {
  it('旧宿主无 producer 时不谎报已接线', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/skills-list': () => ok({ enabled: true, allowPromote: false, memoryMutate: true, skills: [] }) }, calls)
    const harness = mount(h(SkillsTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('暂无技能。技能从重复出现的"工作方法"记忆结晶而来。')
    harness.unmount()
  })

  it('有 producer 时按池内工作方法条数分两档空态', async () => {
    const table = (workMethodCount: number) => ({
      'dsh-memory/skills-list': () => ok({
        enabled: true, allowPromote: false, memoryMutate: true, skills: [],
        producer: { workMethodCount, minSessions: 3, candidateMinSessions: 3, lastDetectAt: null },
      }),
    })
    const h1 = mount(h(SkillsTab, { rpc: fakeRpc(table(0), []) }))
    await h1.settle()
    expect(h1.text()).toContain('记忆池里还没有「工作方法」类记录')
    h1.unmount()

    const h2 = mount(h(SkillsTab, { rpc: fakeRpc(table(7), []) }))
    await h2.settle()
    expect(h2.text()).toContain('池中已有 7 条「工作方法」')
    expect(h2.text()).toContain('需跨 ≥3 个不同会话')
    h2.unmount()
  })

  it('未启用时整页换成开关指引；证据达阈但自动晋升关时主动提示拍板', async () => {
    const off = mount(h(SkillsTab, { rpc: fakeRpc({
      'dsh-memory/skills-list': () => ok({ enabled: false, allowPromote: false, memoryMutate: true, skills: [] }),
    }, []) }))
    await off.settle()
    expect(off.text()).toContain('技能结晶（程序性记忆）未启用。')
    off.unmount()

    const ready = mount(h(SkillsTab, { rpc: fakeRpc({
      'dsh-memory/skills-list': () => ok({
        enabled: true, allowPromote: false, memoryMutate: true,
        producer: { workMethodCount: 4, minSessions: 2, candidateMinSessions: 2, lastDetectAt: null },
        skills: [{ id: 's1', title: '技能甲', status: 'candidate', tier: 'excerpt', pinned: false, sessionCount: 2, evidenceCount: 3 }],
      }),
    }, []) }))
    await ready.settle()
    expect(ready.text()).toContain('技能甲')
    expect(ready.text()).toContain('个候选的证据会话数已达阈，但自动晋升关闭——确认无误后可手动「晋升」。')
    ready.unmount()
  })
})
