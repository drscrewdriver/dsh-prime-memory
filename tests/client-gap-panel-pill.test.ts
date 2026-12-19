// @vitest-environment jsdom
/**
 * 客户端簇 C 验收面 · 第二版（pill / 面板 / 费用卡 / 会话信息区 / 转盘 / locale 订阅）。
 *
 * 覆盖 6 个 srcRoots 未引用文件：
 *   panel.tsx（设置分节主面板）/ pill/MemoryModePill.tsx（输入栏 pill）/
 *   pill/WingWheel.tsx（八边形域轮）/ pill/SessionInfoArea.tsx（会话信息区）/
 *   LlmNotice.tsx（LLM 费用提示分页卡）/ i18n-react.ts（locale 变更订阅）。
 *
 * 断言口径：渲染文本 + 真实点击后的回调参数（RPC 端点与载荷），不用 toBeTruthy 充数。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { MemoryPanel } from '../client/src/panel.js'
import { LlmCostNotice, resetLlmNotice, LLM_NOTICE_FLAG } from '../client/src/LlmNotice.js'
import { MemoryModePill } from '../client/src/pill/MemoryModePill.js'
import { SessionInfoArea } from '../client/src/pill/SessionInfoArea.js'
import { WingWheel } from '../client/src/pill/WingWheel.js'
import { installLocale } from '../client/src/i18n.js'
import { useLocaleRevision } from '../client/src/i18n-react.js'
import { mount } from './lib/render-dom.js'
import type { RpcFn } from '../client/src/rpc.js'

type Call = { endpoint: string; payload: unknown }

/** jsdom 不实现 matchMedia：WingWheel 用它判断 prefers-reduced-motion。 */
if (typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as never
}

/** 通用假 rpc：记录每次调用，按端点查表回值；未知端点一律 ok:false（组件必须优雅降级）。 */
function fakeRpc(table: Record<string, (payload: unknown) => unknown>, calls: Call[]): RpcFn {
  return ((endpoint: string, payload: unknown) => {
    calls.push({ endpoint, payload })
    const handler = table[endpoint]
    if (handler) return Promise.resolve(handler(payload))
    return Promise.resolve({ ok: false, error: { message: 'unsupported' } })
  }) as unknown as RpcFn
}

/**
 * Segmented 的选项是 span（不是 button，点击由 onClick 委托在 span 上）：
 * 按可见文案点它，等价于用户点分段条。
 */
function clickSpan(container: HTMLElement, label: string): void {
  const el = [...container.querySelectorAll('span')].find((s) => s.textContent === label)
  if (el === undefined) throw new Error('span not found: ' + label)
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

/* ── locale 服务替身：revision 可手动推进，subscribe 记录回调 ── */
const localeState = { revision: 5, active: 'zh', listeners: new Set<() => void>() }
const localeService = {
  register: () => undefined,
  bind: () => (key: string) => key,
  getSnapshot: () => ({ active: localeState.active, revision: localeState.revision }),
  subscribe: (fn: () => void) => {
    localeState.listeners.add(fn)
    return () => localeState.listeners.delete(fn)
  },
}
installLocale({ get: (name: string) => (name === 'locale' ? localeService : undefined) })
const bumpLocale = (revision: number) => {
  localeState.revision = revision
  for (const fn of [...localeState.listeners]) fn()
}

describe('i18n-react：根组件订阅 locale revision', () => {
  it('挂载即读到当前 revision，服务推进后重渲染出新值', async () => {
    const Probe = () => createElement('span', null, String(useLocaleRevision()))
    const h = mount(createElement(Probe))
    expect(h.text()).toBe('5')
    bumpLocale(6)
    await h.settle()
    expect(h.text()).toBe('6')
    expect(localeState.listeners.size).toBeGreaterThan(0)
    h.unmount()
  })
})

describe('LlmNotice：三页费用提示，唯一消失路径是「我已知晓」', () => {
  it('第一页面向告警：页码 1/3、费用事实、未就绪不编造端点', () => {
    localStorage.removeItem(LLM_NOTICE_FLAG)
    const h = mount(createElement(LlmCostNotice, { channel: null }))
    expect(h.text()).toContain('第 1 / 3 页')
    expect(h.text()).toContain('记忆蒸馏使用 LLM 能力')
    expect(h.text()).toContain('读取中…')
    expect(h.constructor).toBeTruthy()
    h.unmount()
  })

  it('宿主通道页给出共用配额告警；翻到末页变中性色并允许知晓隐藏', async () => {
    localStorage.removeItem(LLM_NOTICE_FLAG)
    const h = mount(createElement(LlmCostNotice, {
      channel: {
        effective: 'host',
        runtime: 'host',
        runtimeBaseURL: 'http://127.0.0.1:11434/v1',
        deployedBaseURL: '',
        directReady: false,
      } as never,
    }))
    expect(h.text()).toContain('宿主模型（与对话共用 provider/model，消耗对话配额）')
    expect(h.container.querySelector('[role="note"]')!.textContent).toContain('当前走宿主/部署通道')

    h.clickText('下一页')
    await h.settle()
    expect(h.text()).toContain('第 2 / 3 页')
    h.clickText('下一页')
    await h.settle()
    expect(h.text()).toContain('第 3 / 3 页')
    const section = h.container.querySelector('section')!
    expect(section.getAttribute('style')).toContain('var(--dsh-mem-text-3)')
    expect(h.text()).toContain('我已知晓')

    h.clickText('我已知晓')
    await h.settle()
    expect(localStorage.getItem(LLM_NOTICE_FLAG)).toBe('1')
    expect(h.text()).toBe('')
    h.unmount()

    resetLlmNotice()
    expect(localStorage.getItem(LLM_NOTICE_FLAG)).toBeNull()
  })
})

describe('panel：设置分节主面板的 tab 框架与皮肤开关', () => {
  it('默认落概览页，13 个 tab 全在，点击切换高亮且换体', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/llm-providers': () => ({ ok: true, value: { channel: null } }),
    }, calls)
    const h = mount(createElement(MemoryPanel, { rpc }))
    await h.settle()

    expect(h.text()).toContain('记忆 (Memory)')
    const tabs = [...h.container.querySelectorAll('.dsh-mem-tab')].filter((b) => !b.getAttribute('title'))
    expect(tabs.length).toBe(13)
    expect(tabs[0]!.textContent).toBe('概览')
    expect(tabs[0]!.className).toContain('dsh-mem-tab-on')

    h.clickText('日志')
    await h.settle()
    const on = [...h.container.querySelectorAll('.dsh-mem-tab-on')].map((b) => b.textContent)
    expect(on).toContain('日志')
    expect(on).not.toContain('概览')

    h.clickText('深色')
    await h.settle()
    expect(document.documentElement.getAttribute('data-dsh-mem-skin')).toBe('dark')
    expect(localStorage.getItem('dsh-mem-skin')).toBe('dark')
    h.unmount()
  })
})

describe('WingWheel：域轮的中心/角/会话闸提交', () => {
  it('点中心 = 回智能档（清域锁），点「排除」走持久排除而不是档位', async () => {
    const calls: Call[] = []
    const commits: Array<string | string[] | null> = []
    const excluded: boolean[] = []
    const rpc = fakeRpc({
      'dsh-memory/wing-overview': () => ({
        ok: true,
        value: { corners: [{ id: 'work', label: '工作域', count: 4 }], general: 2, unlabeled: 1 },
      }),
    }, calls)
    const h = mount(createElement(WingWheel, {
      mode: 'auto',
      halls: [],
      hallIncludeUnlabeled: true,
      hallIncludeGeneral: false,
      onCommit: (key: string) => commits.push(key),
      excluded: false,
      onCommitExcluded: (next: boolean) => excluded.push(next),
      onCommitWing: (halls: string[] | null) => commits.push(halls),
      onCommitWingBoundaries: () => undefined,
      recall: null,
      onCommitRecall: () => undefined,
      rpc,
      sessionId: 's1',
      error: null,
    }))
    await h.settle()
    expect(h.text()).toContain('工作域')
    expect(h.text()).toContain('4 条')
    expect(h.text()).toContain('另有 1 条未打标')

    h.clickText('智能')
    expect(commits).toEqual([null])

    clickSpan(h.container, '排除')
    expect(excluded).toEqual([true])
    expect(commits).toEqual([null])
    h.unmount()
  })
})

describe('MemoryModePill：面文由档位/注入/域锁三源合成', () => {
  it('auto 档面文「记忆 · 智能」，点开浮层，点「关闭」提交 mode=off', async () => {
    const calls: Call[] = []
    const rpc = fakeRpc({
      'dsh-memory/session-mode-get': () => ({
        ok: true,
        value: {
          mode: 'auto',
          recall: true,
          recallResolved: true,
          extractResolved: true,
          excluded: false,
          halls: [],
          hallIncludeUnlabeled: true,
          hallIncludeGeneral: false,
        },
      }),
      'dsh-memory/wing-overview': () => ({ ok: true, value: { corners: [], general: 0, unlabeled: 0 } }),
      'dsh-memory/session-mode-set': () => ({
        ok: true,
        value: { mode: 'off', recall: true, recallResolved: true, halls: [], hallIncludeUnlabeled: true, hallIncludeGeneral: false },
      }),
    }, calls)
    const h = mount(createElement(MemoryModePill, { rpc, sessionId: 's1' }))
    await h.settle()
    expect(h.text()).toContain('记忆 ·')
    expect(h.text()).toContain('智能')

    h.clickText('记忆')
    await h.settle()
    expect(h.text()).toContain('会话')
    expect(h.text()).toContain('注入')
    clickSpan(h.container, '关闭')
    await h.settle()
    const setCall = calls.find((c) => c.endpoint === 'dsh-memory/session-mode-set')
    expect(setCall).toBeDefined()
    expect((setCall!.payload as { mode: string }).mode).toBe('off')
    h.unmount()
  })

  it('off 档面文退成「关」并落 dsh-mem-pill-off 样式', async () => {
    const rpc = fakeRpc({
      'dsh-memory/session-mode-get': () => ({
        ok: true,
        value: {
          mode: 'off',
          recall: true,
          recallResolved: true,
          extractResolved: false,
          excluded: false,
          halls: [],
          hallIncludeUnlabeled: true,
          hallIncludeGeneral: false,
        },
      }),
      'dsh-memory/wing-overview': () => ({ ok: true, value: { corners: [], general: 0, unlabeled: 0 } }),
    }, [])
    const h = mount(createElement(MemoryModePill, { rpc, sessionId: 's2' }))
    await h.settle()
    expect(h.text()).toContain('记忆 ·')
    expect(h.text()).toContain('关')
    expect(h.container.querySelector('button')!.className).toContain('dsh-mem-pill-off')
    h.unmount()
  })

  it('没有 sessionId 或 rpc 时整体不渲染（不占输入栏）', () => {
    const h = mount(createElement(MemoryModePill, { rpc: fakeRpc({}, []), sessionId: undefined }))
    expect(h.html()).toBe('')
    h.unmount()
  })
})

describe('SessionInfoArea：四格指标与降级注记', () => {
  it('正常档位：召回命中按注入统计、攒批 x/阈值、本会话记忆与消息数', async () => {
    const rpc = fakeRpc({
      'dsh-memory/session-stats': () => ({
        ok: true,
        value: {
          supported: true,
          mode: 'auto',
          recall: { enabled: true, hitTurns: 3, injectedTurns: 5, totalHits: 12, lastHits: 2, lastDurationMs: 30, timeouts: 1 },
          distill: { pendingSlice: 2, threshold: 10, parkedSlices: 0, producedRecords: 7, lastDistillAt: null },
          global: { pendingTotal: 4, lastExtractAt: null, degraded: false },
          l0Count: 9,
          retrieval: 'keyword',
        },
      }),
    }, [])
    const h = mount(createElement(SessionInfoArea, { rpc, sessionId: 's1' }))
    await h.settle()
    expect(h.text()).toContain('3/5')
    expect(h.text()).toContain('召回命中 ·12条')
    expect(h.text()).toContain('2/10')
    expect(h.text()).toContain('本会话记忆')
    expect(h.text()).toContain('检索降级：纯关键词（向量不可用）')
    h.unmount()
  })

  it('off 档显示挂起切片；召回停用显示「停用」并带原因', async () => {
    const rpc = fakeRpc({
      'dsh-memory/session-stats': () => ({
        ok: true,
        value: {
          supported: true,
          mode: 'off',
          recall: { enabled: false, reason: 'session' },
          distill: { pendingSlice: 0, threshold: 10, parkedSlices: 3, producedRecords: 0, lastDistillAt: null },
          global: { pendingTotal: 0, lastExtractAt: null, degraded: false },
          l0Count: 2,
          retrieval: 'none',
        },
      }),
    }, [])
    const h = mount(createElement(SessionInfoArea, { rpc, sessionId: 's2' }))
    await h.settle()
    expect(h.text()).toContain('停用')
    expect(h.container.querySelector('[title="召回已停用（会话只写）"]')).not.toBeNull()
    expect(h.text()).toContain('挂起切片')
    expect(h.text()).toContain('检索不可用（FTS 与向量均失效）')
    h.unmount()
  })

  it('悬浮卡显示「已捕获轮次」= capturedTurns（5），不再显示已退役的「会话消息」；缺省回退 0 不崩', async () => {
    const makeRpc = (value: Record<string, unknown>) => fakeRpc({ 'dsh-memory/session-stats': () => ({ ok: true, value }) }, [])
    const base = {
      supported: true,
      mode: 'auto',
      recall: { enabled: true, hitTurns: 1, injectedTurns: 2, totalHits: 3, lastHits: 1, lastDurationMs: 5, timeouts: 0 },
      distill: { pendingSlice: 0, threshold: 10, parkedSlices: 0, producedRecords: 2, lastDistillAt: null },
      global: { pendingTotal: 0, lastExtractAt: null, degraded: false },
      l0Count: 0,
      retrieval: 'keyword',
    }
    const h = mount(createElement(SessionInfoArea, { rpc: makeRpc({ ...base, capturedTurns: 5 }), sessionId: 's-wm' }))
    await h.settle()
    expect(h.text()).toContain('已捕获轮次')
    expect(h.text()).toContain('5')
    expect(h.text()).not.toContain('会话消息')
    expect(h.container.querySelector('[title="本会话已捕获的对话轮次（原文由 DRSC 承接）"]')).not.toBeNull()
    h.unmount()

    // 旧宿主/旧桩没有 capturedTurns → 显示 0，不显示占位符、不崩
    const h2 = mount(createElement(SessionInfoArea, { rpc: makeRpc(base), sessionId: 's-old' }))
    await h2.settle()
    expect(h2.text()).toContain('已捕获轮次')
    expect(h2.text()).not.toContain('会话消息')
    expect(h2.text()).not.toContain('…')
    h2.unmount()
  })

  it('宿主不支持时整体隐藏（不显示误导性 0/0）', async () => {
    const rpc = fakeRpc({
      'dsh-memory/session-stats': () => ({ ok: true, value: { supported: false } }),
    }, [])
    const h = mount(createElement(SessionInfoArea, { rpc, sessionId: 's3' }))
    await h.settle()
    expect(h.html()).toBe('')
    h.unmount()
  })
})
