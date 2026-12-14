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
function typeInto(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
function buttonByText(root: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(label))
}

import { RecordsTab } from '../client/src/tabs/RecordsTab.js'
import { RoomsTab } from '../client/src/tabs/RoomsTab.js'
import { RoomTab } from '../client/src/tabs/RoomTab.js'

const RECORD = {
  id: 'r1',
  content: '记忆正文一',
  type: 'work_method',
  priority: 3,
  scene: 's1',
  family: 'chat',
  hall: null,
  timestamps: [],
  createdAt: null,
  updatedAt: null,
  version: 1,
  sourceAnchors: [],
  score: null,
}
const ROOMS = {
  rooms: [
    { room: 'dsh-plugin', count: 3 },
    { room: 'dsh-plugin/merge', count: 1 },
    { room: 'grown-only', count: 2 },
  ],
  total: 3,
  orphanCount: 5,
  registry: [
    { slug: 'dsh-plugin', label: 'DSH 插件', source: 'pre-registered', status: 'active' },
    { slug: 'dsh-plugin/merge', label: '合并子类', source: 'pre-registered', status: 'active' },
  ],
}

describe('RecordsTab：首屏按 limit/offset 拉页，删除受高权限门控', () => {
  it('挂载即发第一页（limit 50 / offset 0），列出条目并报总数与权限提示', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/list-records': () => ok({ items: [RECORD], hasMore: false, total: 1, truncated: false }),
      'dsh-memory/rooms-get': () => ok(ROOMS),
      'dsh-memory/settings-get': () => ok({ supported: true, settings: { memoryMutate: false } }),
    }, calls)
    const harness = mount(h(RecordsTab, { rpc }))
    await harness.settle()
    const pages = payloads(calls, 'dsh-memory/list-records') as Array<Record<string, unknown>>
    expect(pages.length).toBeGreaterThanOrEqual(1)
    expect(pages[0]).toEqual({ limit: 50, offset: 0 })
    expect(harness.text()).toContain('记忆正文一')
    expect(harness.text()).toContain('共1条')
    expect(harness.text()).toContain('提示：删除记忆需先开启高权限模式（右上开关或概览页「高权限模式」），关闭时删除按钮不可用。')
    harness.unmount()
  })

  it('点“搜索”重查第一页，空条件不往 payload 里塞垃圾键', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/list-records': () => ok({ items: [], hasMore: false, total: 0, truncated: false }),
      'dsh-memory/rooms-get': () => ok(ROOMS),
      'dsh-memory/settings-get': () => ok({ supported: true, settings: { memoryMutate: false } }),
    }, calls)
    const harness = mount(h(RecordsTab, { rpc }))
    await harness.settle()
    const before = payloads(calls, 'dsh-memory/list-records').length
    harness.clickText('搜索')
    await harness.settle()
    const pages = payloads(calls, 'dsh-memory/list-records') as Array<Record<string, unknown>>
    expect(pages.length).toBe(before + 1)
    expect(pages[pages.length - 1]).toEqual({ limit: 50, offset: 0 })
    expect(harness.text()).toContain('暂无记忆。对话几轮后，蒸馏管线会自动抽取记忆。')
    harness.unmount()
  })
})

describe('RoomsTab：hall 分组默认折叠，搜索即摊开，管理动作受高权限门控', () => {
  it('首屏只列 hall 头与自生长区，点 hall 头才露出子 room', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/rooms-get': () => ok(ROOMS),
      'dsh-memory/settings-get': () => ok({ supported: true, settings: { memoryMutate: false } }),
    }, calls)
    const harness = mount(h(RoomsTab, { rpc }))
    await harness.settle()
    const text = harness.text()
    expect(text).toContain('DSH 插件')
    expect(text).toContain('自生长未注册 · 共 1')
    expect(text).toContain('(只在 tags 里涌现,不在词表 —— 收编后标注器才会优先挂靠)')
    expect(text).not.toContain('dsh-plugin/merge')
    expect(text).not.toContain('grown-only')
    harness.clickText('自生长未注册')
    await harness.settle()
    expect(harness.text()).toContain('grown-only · 2')
    harness.click('[data-hall="dsh-plugin"]')
    await harness.settle()
    // 子 room 只显示尾段与显示名（hall 头已给出大类前缀）
    expect(harness.text()).toContain('· merge ⭐合并子类')
    expect(harness.text()).toContain('导出孤儿 ·')
    harness.unmount()
  })

  it('无高权限时注册按钮禁用并给出解锁说明', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/rooms-get': () => ok(ROOMS),
      'dsh-memory/settings-get': () => ok({ supported: true, settings: { memoryMutate: false } }),
    }, calls)
    const harness = mount(h(RoomsTab, { rpc }))
    await harness.settle()
    const reg = buttonByText(harness.container, '注册')
    expect(reg).toBeDefined()
    expect(reg!.disabled).toBe(true)
    expect(harness.text()).toContain('管理操作需先开启高权限模式')
    expect(payloads(calls, 'dsh-memory/room-register')).toHaveLength(0)
    harness.unmount()
  })
})

describe('RoomTab：改名先校验再预览，空目标不发请求', () => {
  it('空目标点预览只报“目标 slug 不能为空”；填好后才发 room-admin', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/rooms-get': () => ok(ROOMS),
      'dsh-memory/settings-get': () => ok({ supported: true, settings: { memoryMutate: true } }),
      'dsh-memory/room-admin': () => ok({ ok: true, notice: '已改名' }),
    }, calls)
    const harness = mount(h(RoomTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('dsh-plugin')
    harness.clickText('改名')
    await harness.settle()
    const input = harness.container.querySelector('input[placeholder="新 slug(可两级:hall/子类)"]') as HTMLInputElement
    expect(input).not.toBeNull()
    harness.clickText('预览')
    await harness.settle()
    expect(harness.text()).toContain('目标 slug 不能为空')
    expect(payloads(calls, 'dsh-memory/room-admin')).toHaveLength(0)
    typeInto(input, 'dsh-plugin/merge2')
    harness.clickText('预览')
    await harness.settle()
    const admins = payloads(calls, 'dsh-memory/room-admin') as Array<Record<string, unknown>>
    expect(admins.length).toBeGreaterThanOrEqual(1)
    expect(admins[0]).toMatchObject({ action: 'rename', from: 'dsh-plugin', to: 'dsh-plugin/merge2' })
    harness.unmount()
  })
})
