// @vitest-environment jsdom
/**
 * 客户端簇 C（pill/meter/面板 10 文件）验收面 · 第一版（meter/寄生层/样式/sidebar）。
 *
 * 覆盖 4 个 srcRoots 未引用文件：
 *   meter/occupancy-indicator.ts（每会话缓存 + 有效值合并 + 官方环寄生弧）/
 *   meter/panel-section.ts（官方明细 dialog 里的「记忆占用」小节）/
 *   sidebar-icon.ts（设置侧栏书本 icon 补丁）/
 *   styles.ts（共用样式表的 token 纪律）。
 *
 * 断言口径：**渲染文本 / DOM 属性 / 精确字符串**，不用 toBeTruthy 充数；
 * 寄生层用真 DOM 集成证明（官方环按钮 + dialog + MutationObserver），不 mock 自家模块。
 */
import { describe, expect, it } from 'vitest'
import { S } from '../client/src/styles.js'
import { watchSidebarIcon } from '../client/src/sidebar-icon.js'
import {
  CONTEXT_METER_CIRCUMFERENCE,
  haloDashArray,
} from '../src/util/context-occupancy.js'
import {
  currentAnchor,
  currentMeterSnapshot,
  initOccupancyIndicator,
  noteOccupancySession,
  watchContextMeter,
} from '../client/src/meter/occupancy-indicator.js'
import { initPanelSection } from '../client/src/meter/panel-section.js'

/** 让 MutationObserver 微任务 + fetch 的 promise 链跑完。 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 30))

/** 造一个能通过 isContextMeterAnchor 结构签名的官方环按钮（viewBox 14 + 两个 r=5.5 圆）。 */
function makeMeterAnchor(): HTMLButtonElement {
  const button = document.createElement('button')
  button.setAttribute('aria-haspopup', 'dialog')
  button.setAttribute('aria-expanded', 'false')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 14 14')
  for (const r of ['5.5', '5.5']) {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
    circle.setAttribute('r', r)
    circle.setAttribute('stroke-dasharray', '3 34.55')
    svg.appendChild(circle)
  }
  button.appendChild(svg)
  return button
}

type StatsValue = {
  supported?: boolean
  memoryOccupancy?: { stockTokens: number; recallTokens: number; profileTokens: number } | null
  occupancyBackfill?: { recallTokens: number | null; profileTokens: number } | null
  contextWindowTokens?: number | null
  mode?: string
}

const fakeBySession: Record<string, StatsValue | null> = {}
initOccupancyIndicator(async (_endpoint, payload) => {
  const sid = (payload as { sessionId?: string } | undefined)?.sessionId ?? ''
  const value = fakeBySession[sid]
  return value === undefined || value === null ? { ok: false, error: { message: 'no data' } } : { ok: true, value }
})

describe('occupancy-indicator：账本与回填合并成唯一有效值', () => {
  it('无活跃会话时没有可读视图（面板不挂、弧不画）', () => {
    expect(currentMeterSnapshot()).toBeNull()
    expect(currentAnchor()).toBeNull()
  })

  it('召回取 max(回填, 账本)，稳定区账本非零优先，窗口与档位原样下发', async () => {
    fakeBySession['meter-1'] = {
      supported: true,
      memoryOccupancy: { stockTokens: 10, recallTokens: 3, profileTokens: 7 },
      occupancyBackfill: { recallTokens: 9, profileTokens: 2 },
      contextWindowTokens: 1000,
      mode: 'auto',
    }
    noteOccupancySession('meter-1')
    await flush()
    expect(currentMeterSnapshot()).toEqual({
      stockTokens: 16,
      recallTokens: 9,
      profileTokens: 7,
      contextWindowTokens: 1000,
      mode: 'auto',
    })
  })

  it('账本稳定区为零时退回 host 回填份额（旧会话回填语义）', async () => {
    fakeBySession['meter-2'] = {
      supported: true,
      memoryOccupancy: { stockTokens: 5, recallTokens: 5, profileTokens: 0 },
      occupancyBackfill: { recallTokens: 2, profileTokens: 40 },
      contextWindowTokens: 200,
      mode: 'chat',
    }
    noteOccupancySession('meter-2')
    await flush()
    const view = currentMeterSnapshot()
    expect(view?.recallTokens).toBe(5)
    expect(view?.profileTokens).toBe(40)
    expect(view?.stockTokens).toBe(45)
    expect(view?.contextWindowTokens).toBe(200)
  })

  it('宿主不支持该会话时整份视图归零、档位为空（不编造数字）', async () => {
    fakeBySession['meter-3'] = { supported: false }
    noteOccupancySession('meter-3')
    await flush()
    expect(currentMeterSnapshot()).toEqual({
      stockTokens: 0,
      recallTokens: 0,
      profileTokens: 0,
      contextWindowTokens: null,
      mode: null,
    })
  })
})

describe('occupancy-indicator：寄生弧只增不改，长度由官方周长决定', () => {
  it('官方环上追加第三条 circle，dasharray = 最小可见弧 + 全周长', async () => {
    const anchor = makeMeterAnchor()
    document.body.appendChild(anchor)
    fakeBySession['meter-halo'] = {
      supported: true,
      memoryOccupancy: { stockTokens: 0, recallTokens: 6, profileTokens: 0 },
      occupancyBackfill: null,
      contextWindowTokens: 1000,
      mode: 'auto',
    }
    noteOccupancySession('meter-halo')
    await flush()
    watchContextMeter()
    await flush()

    const svg = anchor.querySelector('svg')!
    // 官方两个 circle 一个属性都不该被改（只增不改）
    const official = [...svg.querySelectorAll('circle:not(.dsh-mem-parasite)')]
    expect(official).toHaveLength(2)
    expect(official[0]!.getAttribute('stroke-dasharray')).toBe('3 34.55')
    const halo = svg.querySelector('circle.dsh-mem-parasite')!
    expect(halo.getAttribute('r')).toBe('6.4')
    expect(halo.getAttribute('stroke-dasharray')).toBe(
      haloDashArray(6 / 1000, CONTEXT_METER_CIRCUMFERENCE, 2),
    )
    expect(halo.getAttribute('stroke-dasharray')).toBe('2 34.55751918948772')
    expect(halo.getAttribute('cx')).toBe('7')
    expect(svg.querySelectorAll('circle')).toHaveLength(3)
    anchor.remove()
  })
})

describe('panel-section：官方明细 dialog 底部追加记忆分项', () => {
  it('打开明细面板才挂小节，off 档带「已停用」注记，关闭即摘除', async () => {
    const anchor = makeMeterAnchor()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(anchor, dialog)
    fakeBySession['meter-panel'] = {
      supported: true,
      memoryOccupancy: { stockTokens: 1234, recallTokens: 1234, profileTokens: 0 },
      occupancyBackfill: null,
      contextWindowTokens: 10000,
      mode: 'off',
    }
    noteOccupancySession('meter-panel')
    await flush()
    initPanelSection(currentMeterSnapshot)
    watchContextMeter()
    await flush()

    anchor.focus()
    expect(currentAnchor()).toBe(anchor)
    // 未打开：没有任何小节
    expect(dialog.querySelector('[data-dsh-mem-panel]')).toBeNull()

    anchor.setAttribute('aria-expanded', 'true')
    await flush()
    const section = dialog.querySelector('[data-dsh-mem-panel]')
    expect(section).not.toBeNull()
    expect(section!.textContent).toContain('记忆占用')
    expect(section!.textContent).toContain('~1.2K')
    expect(section!.textContent).toContain('已停用 · 显示现存残留')

    anchor.setAttribute('aria-expanded', 'false')
    await flush()
    expect(dialog.querySelector('[data-dsh-mem-panel]')).toBeNull()
    anchor.remove()
    dialog.remove()
  })
})

describe('sidebar-icon：把侧栏「记忆」齿轮换成书本 icon', () => {
  it('命中 [svg + span=记忆] 才换，换过的不再换（幂等），非侧栏 pill 不碰', () => {
    const nav = document.createElement('button')
    const gear = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    gear.setAttribute('data-kind', 'gear')
    nav.append(gear, Object.assign(document.createElement('span'), { textContent: '记忆' }))
    const pillish = document.createElement('button')
    const pillSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    pillSvg.setAttribute('data-kind', 'pill')
    pillish.append(pillSvg, Object.assign(document.createElement('span'), { textContent: '记忆 · 智能' }))
    document.body.append(nav, pillish)

    watchSidebarIcon()
    const icon = nav.querySelector('svg')!
    expect(icon.getAttribute('data-mem-icon')).toBe('1')
    expect(icon.getAttribute('viewBox')).toBe('0 0 16 16')
    expect(nav.querySelectorAll('svg')).toHaveLength(1)
    expect(nav.querySelector('span')!.textContent).toBe('记忆')

    watchSidebarIcon() // 第二次（或第二实例）不得叠图
    expect(nav.querySelectorAll('svg')).toHaveLength(1)
    expect(nav.querySelector('svg')!.getAttribute('data-mem-icon')).toBe('1')
    expect(pillish.querySelector('svg')!.getAttribute('data-kind')).toBe('pill')
    expect(pillish.querySelector('svg')!.hasAttribute('data-mem-icon')).toBe(false)
    expect(document.body.getAttribute('data-mem-icon-bodywatch')).toBe('1')
    nav.remove()
    pillish.remove()
  })
})

describe('styles：共用样式只写 --dsh-mem-* 令牌', () => {
  it('排版面齐全，颜色值一律走令牌（唯一允许的例外是选中态反白）', () => {
    expect(Object.keys(S).length).toBeGreaterThan(40)
    expect(S.heading.fontSize).toBe(16)
    expect(S.tabbar.display).toBe('flex')
    expect(S.switch!.width).toBe(36)

    // 颜色字面量只允许两种：#fff（选中态反白）与 rgba(0,0,0,...) 阴影；
    // 其余一律走 --dsh-mem-* 令牌（随 Light/Dark 自动翻转）。
    const literals: string[] = []
    for (const [name, style] of Object.entries(S)) {
      for (const [prop, value] of Object.entries(style as Record<string, unknown>)) {
        if (typeof value !== 'string') continue
        if (!/^(#[0-9a-f]{3,8}$|rgba?\(|hsla?\()/i.test(value)) continue
        literals.push(name + '.' + prop + '=' + value)
      }
    }
    expect(literals.filter((entry) => !/=(#fff|rgba?\(0,0,0,)/.test(entry))).toEqual([])
    expect(S.segBtnOn!.color).toBe('#fff')
    expect(S.heading!.color).toBe('var(--dsh-mem-text-1)')
  })
})
