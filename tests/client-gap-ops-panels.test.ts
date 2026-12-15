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

import { RebuildPanel } from '../client/src/tabs/RebuildPanel.js'
import { RuminatePanel } from '../client/src/tabs/RuminatePanel.js'
import { RouteChainEditor } from '../client/src/tabs/RouteChainEditor.js'

const RB_IDLE = {
  supported: true,
  running: false,
  phase: 'idle',
  done: 0,
  total: 0,
  sessionCount: 3,
  messageCount: 120,
  estCalls: 5,
  recordsBuilt: 0,
  cancelRequested: false,
  startedAt: null,
  finishedAt: null,
  error: null,
  archiveNote: null,
  preserveNote: null,
  rederivableCount: null,
  preserveCount: null,
  factWatermark: null,
}

describe('RebuildPanel：通道未建即不渲染，空库禁用入口，确认弹窗把代价说清', () => {
  it('supported=false 时整块不渲染', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/rebuild-status': () => ok({ supported: false }) }, calls)
    const harness = mount(h(RebuildPanel, { rpc }))
    await harness.settle()
    expect(harness.text()).toBe('')
    expect(payloads(calls, 'dsh-memory/rebuild-status').length).toBe(1)
    harness.unmount()
  })

  it('L0 为空时“开始重建”禁用，标题说明为什么不能点', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/rebuild-status': () => ok({ ...RB_IDLE, sessionCount: 0, messageCount: 0, estCalls: 0 }) }, calls)
    const harness = mount(h(RebuildPanel, { rpc }))
    await harness.settle()
    const start = buttonByText(harness.container, '开始重建')
    expect(start).toBeDefined()
    expect(start!.disabled).toBe(true)
    expect(start!.title).toContain('L0 无消息，无可重建内容')
    expect(harness.text()).toContain('从 L0 原始对话重新蒸馏 L1/L2/L3；旧数据先归档（不删除）')
    harness.unmount()
  })

  it('点开始先出确认弹窗（会话/消息/调用数），取消即关闭且不发 rebuild-start', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/rebuild-status': () => ok(RB_IDLE) }, calls)
    const harness = mount(h(RebuildPanel, { rpc }))
    await harness.settle()
    harness.clickText('开始重建')
    await harness.settle()
    const modal = harness.text()
    expect(modal).toContain('确认重建全部记忆？')
    expect(modal).toContain('将以 L0 原始对话为事实源重新蒸馏：')
    expect(modal).toContain('3个会话 ·120条消息')
    expect(modal).toContain('5次蒸馏调用。')
    expect(modal).toContain('无（本地 L0 没有任何正文）')
    harness.clickText('取消')
    await harness.settle()
    expect(harness.text()).not.toContain('确认重建全部记忆？')
    expect(payloads(calls, 'dsh-memory/rebuild-start')).toHaveLength(0)
    harness.unmount()
  })
})

const RM_DONE = {
  supported: true,
  running: false,
  phase: 'done',
  done: 4,
  total: 4,
  recordsBuilt: 12,
  cancelRequested: false,
  startedAt: 1,
  finishedAt: 2,
  error: null,
}

describe('RuminatePanel：运行面给阶段/进度/耗时，收尾面给上次结论', () => {
  it('running 阶段按 L1 面文与 done/total 出进度，取消按钮真发 ruminate-cancel', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/ruminate-status': () => ok({ ...RM_DONE, running: true, phase: 'distilling', done: 2, total: 4, cancelRequested: false, startedAt: Date.now() - 3000 }),
      'dsh-memory/ruminate-cancel': () => ok({ ...RM_DONE, phase: 'cancelled' }),
    }, calls)
    const harness = mount(h(RuminatePanel, { rpc }))
    await harness.settle()
    const text = harness.text()
    expect(text).toContain('L1 蒸馏中')
    expect(text).toContain('2/4 会话（50%）')
    expect(text).toContain('取消整理')
    harness.clickText('取消整理')
    await harness.settle()
    expect(payloads(calls, 'dsh-memory/ruminate-cancel')).toHaveLength(1)
    harness.unmount()
  })

  it('phase=done 的收尾摘要把产出条数与重标定计数写全', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/ruminate-status': () => ok({
        ...RM_DONE,
        relabel: { checked: 9, cogHallFixed: 2, wingInvalidFixed: 0, wingLabeled: 3, tagged: 5, llmSkipped: 0, deferred: 1 },
      }),
    }, calls)
    const harness = mount(h(RuminatePanel, { rpc }))
    await harness.settle()
    const text = harness.text()
    expect(text).toContain('上次反刍整理：完成（4/4步')
    expect(text).toContain('产出12条记录')
    expect(text).toContain('· 重标定：补 cogHall2，补 wing3，打 tags5，让出1')
    harness.unmount()
  })
})

const INFO_FOLLOW = {
  supported: true,
  providers: [{ id: 'p1', name: 'P1' }, { id: 'p2', name: 'P2' }],
  default: { provider: 'p1', model: 'm0' },
  pinned: false,
  current: { provider: 'p1', model: 'm0' },
  currentRegistered: true,
  effective: { provider: 'p1', model: 'm0' },
  chain: {
    current: [],
    static: [{ provider: 'p1', model: 'm1' }],
    effectiveChain: [{ provider: 'p1', model: 'm1', effort: 'low' }],
    source: 'static',
  },
  layerChains: {},
  channel: null,
}

describe('RouteChainEditor：跟随态只读，fork 后行校验拦住保存', () => {
  it('跟随时只显示实际链与唯一入口；fork 后新增空回退行保存即报错且不发 settings-set', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/llm-providers': () => ok(INFO_FOLLOW),
      'dsh-memory/llm-models': () => ok({ models: [] }),
    }, calls)
    const harness = mount(h(RouteChainEditor, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('p1 / m1')
    expect(harness.text()).toContain('编辑为运行时链')
    harness.clickText('编辑为运行时链')
    await harness.settle()
    expect(harness.text()).toContain('保存')
    expect(harness.text()).toContain('清空并跟随部署配置')
    harness.clickText('+ 添加回退路由')
    await harness.settle()
    harness.clickText('保存')
    await harness.settle()
    expect(harness.text()).toContain('回退路由必须显式选择供应商与模型')
    expect(payloads(calls, 'dsh-memory/settings-set')).toHaveLength(0)
    harness.unmount()
  })

  it('部署 pin 时整块只读，只给配置文件改法', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/llm-providers': () => ok({ ...INFO_FOLLOW, pinned: true }),
      'dsh-memory/llm-models': () => ok({ models: [] }),
    }, calls)
    const harness = mount(h(RouteChainEditor, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('部署已锁定路由（pin），调整请修改 cordis.patch.yml 中 llm 的配置。')
    expect(buttonByText(harness.container, '保存')).toBeUndefined()
    harness.unmount()
  })

  it('清空链走 distillChain:[]，回到跟随态', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/llm-providers': () => ok(INFO_FOLLOW),
      'dsh-memory/llm-models': () => ok({ models: [] }),
      'dsh-memory/settings-set': () => ok({ ok: true }),
    }, calls)
    const harness = mount(h(RouteChainEditor, { rpc }))
    await harness.settle()
    harness.clickText('编辑为运行时链')
    await harness.settle()
    harness.clickText('清空并跟随部署配置')
    await harness.settle()
    const writes = payloads(calls, 'dsh-memory/settings-set') as Array<Record<string, unknown>>
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ distillChain: [] })
    expect(harness.text()).toContain('编辑为运行时链')
    harness.unmount()
  })
})
