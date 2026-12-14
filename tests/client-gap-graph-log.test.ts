// @vitest-environment jsdom
/**
 * 客户端簇 D 验收面 · 第三版（星图画布 / 图谱 Tab / 日志尾读）。
 *
 * 覆盖 3 个 srcRoots 未引用文件：tabs/GraphCanvas.tsx（G6 v5 装配）、tabs/GraphTab.tsx（全图/邻域）、
 * tabs/LogTab.tsx（日志/轨迹尾读）。
 *
 * G6 在 jsdom 里没有 canvas：这里用 Proxy 替身记录方法调用，验证“emphasis 变化不重建图”这条红线
 * （重建 = 每次点击都重跑力导，正是该文件注释里写的“炸拓扑”）。
 */
import { describe, expect, it, vi } from 'vitest'
import { createElement as h, useState } from 'react'
import { GraphCanvas } from '../client/src/tabs/GraphCanvas.js'
import { GraphTab } from '../client/src/tabs/GraphTab.js'
import { LogTab } from '../client/src/tabs/LogTab.js'
import { nodeKeyOf, starField } from '../client/src/tabs/graph-canvas-data.js'
import { mount } from './lib/render-dom.js'
import type { RpcFn } from '../client/src/rpc.js'

const g6 = vi.hoisted(() => ({ instances: [] as Array<Record<string, unknown>> }))

vi.mock('@antv/g6', () => {
  class Graph {
    destroyed = false
    calls: Array<[string, unknown[]]> = []
    constructor() {
      const self = this as unknown as Record<string, unknown>
      const proxy = new Proxy(self, {
        get(target, prop) {
          if (typeof prop === 'symbol') return undefined
          if (prop in target) return target[prop]
          const fn = (...args: unknown[]): unknown => {
            self.calls.push([String(prop), args])
            if (prop === 'getZoom') return 1
            if (prop === 'render' || prop === 'draw') return Promise.resolve()
            return undefined
          }
          target[prop] = fn
          return fn
        },
      })
      g6.instances.push(proxy as unknown as Record<string, unknown>)
      return proxy as unknown as Graph
    }
  }
  return { Graph }
})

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

const FULL = {
  nodes: [
    { id: 'a', name: 'Alpha', type: 'person' },
    { id: 'b', name: 'Beta', type: 'tool' },
    { id: 'c', name: 'Gamma', type: 'project' },
  ],
  edges: [{ from: 'a', to: 'b', relation: 'uses', causal: false }],
  truncated: false,
} as never

describe('GraphCanvas：星点背层 + 一个 G6 实例，emphasis 变化只改样式不重建', () => {
  it('星点圆数等于 starField(nodeKey)，容器高度由 props 驱动', () => {
    g6.instances.length = 0
    const harness = mount(h(GraphCanvas, { full: FULL, onPick: () => undefined, height: 300 }))
    const circles = harness.container.querySelectorAll('svg circle')
    expect(circles.length).toBe(starField(nodeKeyOf(FULL)).length)
    const wrapper = harness.container.firstElementChild as HTMLElement
    expect(wrapper.style.height).toBe('300px')
    expect(g6.instances).toHaveLength(1)
    harness.unmount()
  })

  it('切起点（emphasisId）不新建图：实例数不变，且走 updateNodeData 逐点改样式', async () => {
    g6.instances.length = 0
    function Wrapper() {
      const [em, setEm] = useState('a')
      return h(
        'div',
        null,
        h('button', { onClick: () => setEm((v) => (v === 'a' ? 'b' : 'a')) }, 'swap'),
        h(GraphCanvas, { full: FULL, onPick: () => undefined, emphasisId: em, height: 300 }),
      )
    }
    const harness = mount(h(Wrapper))
    expect(g6.instances).toHaveLength(1)
    harness.clickText('swap')
    await harness.settle()
    expect(g6.instances).toHaveLength(1)
    const updates = (g6.instances[0].calls as Array<[string, unknown[]]>).filter((c) => c[0] === 'updateNodeData')
    expect(updates.length).toBeGreaterThanOrEqual(2)
    harness.unmount()
  })
})

describe('GraphTab：空图如实说空，且请求带 2D 打样上限', () => {
  it('全图块为空时显示“图谱还没有内容。”，并把 0/0/0 写进统计行', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/graph-preview': () => ok({
        seeds: [],
        stats: { nodes: 0, edges: 0, causalEdges: 0, pendingJobs: 0, jobsTotal: 0 },
        full: { nodes: [], edges: [], truncated: false },
      }),
    }, calls)
    const harness = mount(h(GraphTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('图谱还没有内容。')
    expect(harness.text()).toContain('节点 0 · 边 0 · 因果 0')
    const sent = calls.find((c) => c.endpoint === 'dsh-memory/graph-preview')?.payload as Record<string, unknown>
    expect(sent['mode']).toBe('full')
    expect(typeof sent['fullNodeCap']).toBe('number')
    expect(typeof sent['fullEdgeCap']).toBe('number')
    harness.unmount()
  })
})

describe('LogTab：尾读日志、刷新重发、读失败不静默', () => {
  it('首读把行渲染进 pre，条数回显；刷新再发一次 log-tail', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/log-tail': () => ok({ lines: ['line-A', 'line-B'] }) }, calls)
    const harness = mount(h(LogTab, { rpc }))
    await harness.settle()
    expect(harness.container.querySelector('pre')?.textContent).toBe('line-A\nline-B')
    expect(harness.text()).toContain('最近 2 条')
    expect(calls[0].payload).toEqual({ lines: 200 })
    harness.clickText('刷新')
    await harness.settle()
    expect(calls.filter((c) => c.endpoint === 'dsh-memory/log-tail')).toHaveLength(2)
    harness.unmount()
  })

  it('ok:false 时把“读取失败：<原因>”显示出来，并提示刷新重试', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/log-tail': () => fail('disk gone') }, calls)
    const harness = mount(h(LogTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('读取失败：disk gone')
    expect(harness.text()).toContain('加载失败')
    harness.unmount()
  })
})
