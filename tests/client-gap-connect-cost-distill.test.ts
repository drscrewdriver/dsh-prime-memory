// @vitest-environment jsdom
/**
 * 客户端簇 D 验收面 · 第二版（来源登记 / 成本趋势 / 蒸馏分层 / 外部记忆驱动）。
 *
 * 覆盖 4 个 srcRoots 未引用文件：tabs/ConnectTab.tsx（memport 来源）、tabs/CostTab.tsx（成本趋势）、
 * tabs/DistillSettings.tsx（层链分段）、tabs/ExtMemoryTab.tsx（外部记忆总闸 + 驱动面）。
 *
 * 断言口径：渲染文本 + 真实点击后的端点/载荷；未知端点一律 ok:false，组件必须优雅降级。
 */
import { describe, expect, it } from 'vitest'
import { createElement as h } from 'react'
import { ConnectTab } from '../client/src/tabs/ConnectTab.js'
import { CostTab } from '../client/src/tabs/CostTab.js'
import { DistillSettings } from '../client/src/tabs/DistillSettings.js'
import { ExtMemoryTab } from '../client/src/tabs/ExtMemoryTab.js'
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

describe('ConnectTab：来源登记的前置校验与载荷', () => {
  it('空表单点“登记来源”只报错，不发 memory-sources-add', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/memory-sources-list': () => ok({ sources: [], memoryMutate: false }) }, calls)
    const harness = mount(h(ConnectTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('暂无来源')
    expect(harness.text()).toContain('登记/退役需先在面板开启「高权限模式」')
    harness.clickText('登记来源')
    await harness.settle()
    expect(harness.text()).toContain('登记来源需要 id 与绝对路径 path')
    expect(payloads(calls, 'dsh-memory/memory-sources-add')).toHaveLength(0)
    harness.unmount()
  })

  it('填齐后登记：载荷 trim 且空 label 转 undefined，成功后再拉一次列表', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/memory-sources-list': () => ok({ sources: [], memoryMutate: true }),
      'dsh-memory/memory-sources-add': () => ok({ id: 'my-src', created: true, notice: 'ok' }),
    }, calls)
    const harness = mount(h(ConnectTab, { rpc }))
    await harness.settle()
    const inputs = [...harness.container.querySelectorAll('input')]
    expect(inputs.length).toBe(4)
    typeInto(inputs[0] as HTMLInputElement, '  my-src  ')
    typeInto(inputs[2] as HTMLInputElement, '  /abs/path  ')
    harness.clickText('登记来源')
    await harness.settle()
    expect(payloads(calls, 'dsh-memory/memory-sources-add')).toEqual([
      { id: 'my-src', kind: 'file', path: '/abs/path', label: undefined },
    ])
    expect(payloads(calls, 'dsh-memory/memory-sources-list')).toHaveLength(2)
    harness.unmount()
  })
})

describe('CostTab：成本读取失败不吞错，刷新重发 token-cost', () => {
  it('ok:false 时显示“成本读取失败：<原因>”并保留静态分区标题', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/token-cost': () => fail('boom') }, calls)
    const harness = mount(h(CostTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('成本读取失败：boom')
    expect(harness.text()).toContain('成本趋势（按模型）')
    expect(harness.text()).toContain('层级成本（输出 token）')
    expect(payloads(calls, 'dsh-memory/token-cost')).toHaveLength(1)
    harness.clickText('刷新')
    await harness.settle()
    expect(payloads(calls, 'dsh-memory/token-cost')).toHaveLength(2)
    harness.unmount()
  })
})

describe('DistillSettings：层链分段由服务端 source 驱动', () => {
  const props = { data: null, setData: () => undefined, onError: () => undefined }

  it('全局段列“在用”的层，L1 无单独配置也不会被误算成在用', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/llm-providers': () => ok({ layerChains: { l1: { source: 'runtime' } }, channel: null }),
    }, calls)
    const harness = mount(h(DistillSettings, { rpc, ...props }))
    await harness.settle()
    expect(harness.text()).toContain('全局默认链')
    // l1 已被本层自定义接管 ⇒ 全局只在用 L2、L3
    expect(harness.text()).toContain('在用：L2、L3')
    expect(harness.text()).not.toContain('在用：L1')
    expect(payloads(calls, 'dsh-memory/llm-providers').length).toBeGreaterThanOrEqual(1)
    harness.unmount()
  })

  it('点分段条切到 L1，面板标题换成该层的抽取/去重面', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/llm-providers': () => ok({ layerChains: {}, channel: null }) }, calls)
    const harness = mount(h(DistillSettings, { rpc, ...props }))
    await harness.settle()
    const seg = [...harness.container.querySelectorAll('span')].find((s) => s.textContent === 'L1')
    expect(seg).toBeTruthy()
    seg!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await harness.settle()
    expect(harness.text()).toContain('L1 · 抽取 / 去重')
    expect(harness.text()).not.toContain('全局默认链')
    harness.unmount()
  })
})

describe('ExtMemoryTab：七路首读与两道探票分票', () => {
  const table = {
    'dsh-memory/ext-drivers-list': () => ok({ enabled: false, configuredEnabled: false, syncMode: '', drivers: [] }),
    'dsh-memory/ext-sync-status': () => ok({ enabled: false, syncMode: '', shadow: {}, outbox: { pending: 0, dead: 0 } }),
    'dsh-memory/ext-conflicts-list': () => ok({ enabled: false, open: 0, items: [] }),
    'dsh-memory/settings-get': () => ok({ supported: false, settings: {} }),
    'dsh-memory/ext-import-status': () => ok({ running: false }),
  }

  it('挂载读七路端点，写面/导入面各探一次票（issue:false，导入面带 scope）', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ ...table, 'dsh-memory/ext-config-arm': () => ok({ armed: false, reason: 'no-forms' }) }, calls)
    const harness = mount(h(ExtMemoryTab, { rpc }))
    await harness.settle()
    for (const ep of [
      'dsh-memory/ext-drivers-list',
      'dsh-memory/ext-sync-status',
      'dsh-memory/ext-conflicts-list',
      'dsh-memory/settings-get',
      'dsh-memory/ext-import-status',
    ]) {
      expect(payloads(calls, ep).length).toBeGreaterThanOrEqual(1)
    }
    expect(payloads(calls, 'dsh-memory/ext-config-arm')).toEqual([
      { issue: false },
      { issue: false, scope: 'import' },
    ])
    expect(harness.text()).toContain('外部记忆已关闭')
    harness.unmount()
  })

  it('总闸未开时“开启外部记忆”按钮给出禁用理由，不给假可点', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ ...table, 'dsh-memory/ext-config-arm': () => ok({ armed: false, reason: '需要容器写面' }) }, calls)
    const harness = mount(h(ExtMemoryTab, { rpc }))
    await harness.settle()
    const btn = [...harness.container.querySelectorAll('button')]
      .find((b) => (b.textContent ?? '').includes('开启外部记忆')) as HTMLButtonElement
    expect(btn).toBeTruthy()
    expect(btn.disabled).toBe(true)
    expect(btn.getAttribute('title') ?? '').toContain('需要容器写面')
    harness.unmount()
  })
})
