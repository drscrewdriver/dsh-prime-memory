// @vitest-environment jsdom
/**
 * 客户端簇 D 验收面 · 第一版（外部存档 / 存量回填 / 蒸馏通道 / 矛盾裁决）。
 *
 * 覆盖 4 个 srcRoots 未引用文件：tabs/ArchiveSection.tsx（md 投射六个动作）、
 * tabs/BackfillSection.tsx（三路存量回填）、tabs/ChannelEditor.tsx（direct 直连通道）、
 * tabs/ConflictsTab.tsx（矛盾冻结裁决队列）。
 *
 * 断言口径：渲染文本 + 真实点击后发出的端点/载荷（不用 toBeTruthy 充数）。
 * 本仓 suite 只收 *.test.ts，故用 createElement 而非 JSX（与簇 B/C 同约定）。
 */
import { describe, expect, it } from 'vitest'
import { act, createElement as h } from 'react'
import { ArchiveSection } from '../client/src/tabs/ArchiveSection.js'
import { BackfillSection } from '../client/src/tabs/BackfillSection.js'
import { ChannelEditor } from '../client/src/tabs/ChannelEditor.js'
import { ConflictsTab } from '../client/src/tabs/ConflictsTab.js'
import { mount } from './lib/render-dom.js'
import type { RpcFn } from '../client/src/rpc.js'

type Call = { endpoint: string; payload: unknown }
const ok = (value: unknown) => ({ ok: true, value })
const fail = (message: string) => ({ ok: false, error: { message } })

/** 通用假 rpc：记录每次调用，按端点查表回值；未知端点一律 ok:false（组件必须优雅降级）。 */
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

/** 受控输入写入：走原型 setter + input 事件（React 19 的 onChange 走原生 input）。 */
function typeInto(el: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('ArchiveSection：外部存档六动作用两步 arming 挡住不可逆', () => {
  it('挂载即读预算：输入框回显 settings.mdExportMaxRecords（不是空草稿）', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/settings-get': () => ok({ settings: { mdExportMaxRecords: 3000 } }) }, calls)
    const harness = mount(h(ArchiveSection, { rpc }))
    await harness.settle()
    const input = harness.container.querySelector('input') as HTMLInputElement
    expect(input.value).toBe('3000')
    expect(payloads(calls, 'dsh-memory/settings-get')).toHaveLength(1)
    harness.unmount()
  })

  it('导出：发 mem-export 空载荷，并把“剩余 N 个文件再点一次”写在按钮下方', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/settings-get': () => ok({ settings: {} }),
      'dsh-memory/mem-export': () => ok({ written: 12, unchanged: 3, skipped: 1, named: 0, nameFailed: 0, remaining: 5 }),
    }, calls)
    const harness = mount(h(ArchiveSection, { rpc }))
    await harness.settle()
    harness.clickText('导出为可携存档')
    await harness.settle()
    expect(payloads(calls, 'dsh-memory/mem-export')).toEqual([{}])
    expect(harness.text()).toContain('已写 12 · 未变 3 · 跳过 1')
    expect(harness.text()).toContain('剩余 5 个文件，再点一次继续')
    harness.unmount()
  })

  it('失败不外抛：端点回 ok:false 时把错误原文显示成“失败：<原因>”', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/settings-get': () => ok({ settings: {} }),
      'dsh-memory/mem-export': () => fail('boom'),
    }, calls)
    const harness = mount(h(ArchiveSection, { rpc }))
    await harness.settle()
    harness.clickText('导出为可携存档')
    await harness.settle()
    expect(harness.text()).toContain('失败：boom')
    harness.unmount()
  })

  it('清理：预览→arm→确认三下，第二下不发请求，第三下才发 dryRun:false', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/settings-get': () => ok({ settings: {} }),
      'dsh-memory/cleanup-retired': (p) => (p as { dryRun?: boolean }).dryRun
        ? ok({ dryRun: true, targets: 7, items: [{}, {}] })
        : ok({ dryRun: false, purged: 7, archiveMd: 'x.md', files: { moved: 3, failed: 0, absent: 0 }, graphForgotten: 2 }),
    }, calls)
    const harness = mount(h(ArchiveSection, { rpc }))
    await harness.settle()
    harness.clickText('清理预览（干跑）')
    await harness.settle()
    expect(payloads(calls, 'dsh-memory/cleanup-retired')).toEqual([{ dryRun: true }])
    expect(harness.text()).toContain('待删 7 条（预览了前 2 条）——未删除任何东西')
    harness.clickText('清理并归档')
    await harness.settle()
    expect(harness.text()).toContain('确认物理删除')
    expect(payloads(calls, 'dsh-memory/cleanup-retired')).toHaveLength(1)
    harness.clickText('确认物理删除')
    await harness.settle()
    expect(payloads(calls, 'dsh-memory/cleanup-retired')[1]).toEqual({ dryRun: false })
    expect(harness.text()).toContain('已删 7 条')
    harness.unmount()
  })

  it('孤儿：预览前归档按钮置灰，预览后才 arm，且预览不发 dryRun:false', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/settings-get': () => ok({ settings: {} }),
      'dsh-memory/mem-orphans': (p) => (p as { dryRun?: boolean }).dryRun
        ? ok({ dryRun: true, scanned: 10, claimed: 3, orphans: 4, moved: 0, failed: 0, remaining: 0, dir: '' })
        : ok({ dryRun: false, scanned: 10, claimed: 3, orphans: 4, moved: 5, failed: 0, remaining: 0, dir: '/arch/1' }),
    }, calls)
    const harness = mount(h(ArchiveSection, { rpc }))
    await harness.settle()
    const archiveBtn = [...harness.container.querySelectorAll('button')]
      .find((b) => (b.textContent ?? '') === '孤儿文件归档') as HTMLButtonElement
    expect(archiveBtn.disabled).toBe(true)
    harness.clickText('孤儿文件预览')
    await harness.settle()
    expect(harness.text()).toContain('账本共 10 条 · 仍被认领 3 · 无人认领 4（未搬任何东西）')
    expect(payloads(calls, 'dsh-memory/mem-orphans')).toEqual([{ dryRun: true }])
    expect(archiveBtn.disabled).toBe(false)
    harness.unmount()
  })
})

describe('BackfillSection：三路存量回填各自发自己的端点', () => {
  it('挂载读 wing 未打标计数并回显；未打标 > 0 时 wing 回填可点', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/wing-overview': () => ok({ corners: [], general: 0, unlabeled: 12 }),
    }, calls)
    const harness = mount(h(BackfillSection, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('未打标 12 条')
    const wing = [...harness.container.querySelectorAll('button')]
      .find((b) => (b.textContent ?? '') === 'wing 回填') as HTMLButtonElement
    expect(wing.disabled).toBe(false)
    harness.unmount()
  })

  it('关键词回填先探一次（probe:true）再决定是否真跑', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/wing-overview': () => ok({ corners: [], general: 0, unlabeled: 0 }),
      'dsh-memory/keyword-backfill': (p) => ok({ enabled: false, probe: (p as { probe?: boolean }).probe === true, pending: 0 }),
    }, calls)
    const harness = mount(h(BackfillSection, { rpc }))
    await harness.settle()
    harness.clickText('关键词回填')
    await harness.settle()
    const sent = payloads(calls, 'dsh-memory/keyword-backfill')
    expect((sent[0] as { probe?: boolean }).probe).toBe(true)
    harness.unmount()
  })
})

describe('ChannelEditor：direct 通道的三态与密钥只写不回读', () => {
  const baseChannel = {
    runtime: '',
    effective: 'direct',
    deployed: 'direct',
    runtimeBaseURL: '',
    deployedBaseURL: 'https://api.x/v1',
    directReady: false,
    runtimeApiKeySet: false,
    deployedApiKeySet: false,
  }
  it('编辑直连但未就绪时把“⚠ direct 未配置完整”写在面板里（只读态不显示）', () => {
    const calls: Call[] = []
    const rpc = fakeRpc({}, calls)
    // 未编辑（runtime=''）时只显示一行“生效：跟随部署配置”，编辑态才展开字段与告警
    const readonly = mount(h(ChannelEditor, { rpc, channel: baseChannel as never }))
    expect(readonly.text()).toContain('跟随部署配置')
    expect(readonly.text()).not.toContain('direct 未配置完整')
    readonly.unmount()
    const harness = mount(h(ChannelEditor, { rpc, channel: { ...baseChannel, runtime: 'direct' } as never }))
    expect(harness.text()).toContain('运行时直连')
    expect(harness.text()).toContain('direct 未配置完整')
    harness.unmount()
  })

  it('已配置密钥时“清除”写入空串（清除运行时密钥，而非回读明文）', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({}, calls)
    const harness = mount(h(ChannelEditor, {
      rpc,
      channel: { ...baseChannel, runtime: 'direct', runtimeBaseURL: 'http://127.0.0.1:11434/v1', directReady: true, runtimeApiKeySet: true } as never,
    }))
    expect(harness.text()).toContain('已配置')
    harness.clickText('清除')
    await harness.settle()
    const sent = payloads(calls, 'dsh-memory/settings-set') as Array<Record<string, unknown>>
    expect(sent.some((p) => p['directApiKey'] === '')).toBe(true)
    harness.unmount()
  })

  it('端点输入防抖 600ms 后一次性提交 directBaseURL（trim 后）', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({}, calls)
    const harness = mount(h(ChannelEditor, {
      rpc,
      channel: { ...baseChannel, runtime: 'direct', directReady: true } as never,
    }))
    const urlInput = [...harness.container.querySelectorAll('input')]
      .find((i) => (i.getAttribute('placeholder') ?? '').includes('11434')) as HTMLInputElement
    expect(urlInput).toBeTruthy()
    typeInto(urlInput, '  http://h/v1  ')
    await act(async () => { await new Promise((r) => setTimeout(r, 700)) })
    const sent = payloads(calls, 'dsh-memory/settings-set') as Array<Record<string, unknown>>
    expect(sent.some((p) => p['directBaseURL'] === 'http://h/v1')).toBe(true)
    harness.unmount()
  })
})

describe('ConflictsTab：未开启冻结时明说，而不是装作队列为空', () => {
  it('enabled:false 显示“矛盾冻结未开启”，刷新会重发 conflicts', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({ 'dsh-memory/conflicts': () => ok({ enabled: false, total: 0, pairs: [] }) }, calls)
    const harness = mount(h(ConflictsTab, { rpc }))
    await harness.settle()
    expect(harness.text()).toContain('矛盾冻结未开启')
    expect(payloads(calls, 'dsh-memory/conflicts')).toHaveLength(1)
    harness.clickText('刷新')
    await harness.settle()
    expect(payloads(calls, 'dsh-memory/conflicts')).toHaveLength(2)
    harness.unmount()
  })
})
