// @vitest-environment jsdom
/**
 * 客户端簇 B（记忆库入口 explorer 6 文件）验收面。
 *
 * 覆盖 srcRoots 里的 6 个未引用文件：
 *   entry-state.ts（模块单例状态机）/ ExplorerEntry.tsx（行图标 + 底栏回落入口）/
 *   ExplorerPage.tsx（整页装配）/ LinkPane.tsx（三层关联导航）/ RecordPane.tsx（列表查询）/
 *   Scene3D.tsx（3D 画布 + 视觉开关条）。
 *
 * 断言口径：**渲染文本与回调次数**，不用 toBeTruthy 充数；Scene3D 的画布像素不在此证明
 * （那要真机 GUI，与 client-skin-bundle 同一边界），这里只钉“画布存在 + height 由 props 驱动”。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { explorerEntryState } from '../client/src/explorer/entry-state.js'
import { ExplorerFooterEntry, ExplorerIcon } from '../client/src/explorer/ExplorerEntry.js'
import { ExplorerPage } from '../client/src/explorer/ExplorerPage.js'
import { LinkPane } from '../client/src/explorer/LinkPane.js'
import { RecordPane } from '../client/src/explorer/RecordPane.js'
import { Scene3D } from '../client/src/explorer/Scene3D.js'
import type { RecordLinksResponse, UiRecord } from '../../src/contract.js'
import type { RpcFn } from '../client/src/rpc.js'
import { mount } from './lib/render-dom.js'

/** 单例状态是模块级的：本块严格按时间顺序用例推进，最后恢复成初始选择。 */
describe('explorerEntryState：confirmed 与 wanted 是两条独立事实', () => {
  it('初始态：默认想要、但首读未完成（未确认前不挂载）', () => {
    expect(explorerEntryState.isWanted()).toBe(true)
    expect(explorerEntryState.isConfirmed()).toBe(false)
  })

  it('confirm 采纳首读值并当场通知订阅者', () => {
    const seen: boolean[] = []
    const off = explorerEntryState.subscribe((v) => seen.push(v))
    explorerEntryState.confirm(false)
    expect(explorerEntryState.isConfirmed()).toBe(true)
    expect(explorerEntryState.isWanted()).toBe(false)
    expect(seen).toEqual([false])
    off()
  })

  it('set 之后慢到达的首读作废，不得回头盖掉用户刚拨的选择', () => {
    explorerEntryState.set(true)
    expect(explorerEntryState.isWanted()).toBe(true)
    explorerEntryState.confirm(false) // 慢到达的首读
    expect(explorerEntryState.isWanted()).toBe(true)
  })

  it('退订后不再收到通知（set 仍改变取值）', () => {
    const seen: boolean[] = []
    const off = explorerEntryState.subscribe((v) => seen.push(v))
    explorerEntryState.set(false)
    expect(seen).toEqual([false])
    off()
    explorerEntryState.set(true)
    expect(seen).toEqual([false]) // 退订者不再被叫醒
    expect(explorerEntryState.isWanted()).toBe(true)
  })
})

describe('ExplorerEntry：图标尺寸/选中态由 props 驱动，底栏入口渲染在外', () => {
  it('ExplorerIcon 的宽高与不透明度来自 props（宿主折叠态传 18 不得写死 16）', () => {
    const active = renderToStaticMarkup(createElement(ExplorerIcon, { size: 18, active: true }))
    expect(active).toContain('width="18"')
    expect(active).toContain('height="18"')
    expect(active).toContain('opacity="1"')
    // 三节点 + 一条折线 = “记忆图”的最小可读形状
    expect((active.match(/<circle/g) ?? []).length).toBe(3)

    const idle = renderToStaticMarkup(createElement(ExplorerIcon, {}))
    expect(idle).toContain('width="16"')
    expect(idle).toContain('opacity="0.72"')
  })

  it('ExplorerFooterEntry 未打开时只有一个底栏按钮，不带整页子树', () => {
    const html = renderToStaticMarkup(
      createElement(ExplorerFooterEntry, { rpc: (async () => ({ ok: true })) as unknown as RpcFn }),
    )
    expect((html.match(/dsh-mem-btn/g) ?? []).length).toBe(1)
    expect(html).toContain('打开记忆库（查询 L1 记忆与关联图谱）')
    // 弹层未打开：整页组件的三栏不会被渲染（打开才加载 explorer 页）
    expect(html).not.toContain('搜实体名…')
  })

  it('点底栏按钮即挂起整页（open 后才渲染 ExplorerPage）', async () => {
    const empty = {
      items: [], hasMore: false, total: 0, truncated: false, typeCatalog: [],
      seeds: [], stats: { nodes: 0, edges: 0, causalEdges: 0, pendingJobs: 0, jobsTotal: 0 },
      full: { nodes: [], edges: [], truncated: false },
      record: null, entities: [], neighbors: [], records: [],
      supersede: { prevIds: [], nextId: null },
    }
    const rpc = (async () => ({ ok: true, value: empty })) as unknown as RpcFn
    const h = mount(createElement(ExplorerFooterEntry, { rpc }))
    expect(h.text()).not.toContain('记忆库（查询')
    h.clickText('记忆库')
    await h.settle()
    // 打开后出现 dialog 标题 + 页内的查询模式按钮
    expect(h.container.querySelector('.dsh-mem-rb-overlay')).not.toBeNull()
    // dialog 里挂的是整页 ExplorerPage：页内统计行是它独有的（证明真装配了整页而非只弹壳）
    expect(h.text()).toContain('节点 0/0 · 边 0/0')
    h.unmount()
  })
})

const baseRecord = (over: Partial<UiRecord>): UiRecord => ({
  id: 'r1', content: '记录正文', type: 'fact', priority: 0, scene: 's', family: null, hall: null,
  timestamps: [], createdAt: null, updatedAt: '2026-12-15T00:00:00.000Z', version: 1,
  sourceAnchors: [], score: null, ...over,
}) as UiRecord

const linksOf = (over: Partial<RecordLinksResponse>): RecordLinksResponse => ({
  record: baseRecord({ id: 'r1', content: '被选中的记忆正文' }),
  entities: [], neighbors: [], records: [],
  supersede: { prevIds: [], nextId: null }, truncated: false, ...over,
})

describe('LinkPane：四态各渲染各的（空/错误/加载/成稿三层）', () => {
  it('没有选中记录时给导航说明，而不是空白', () => {
    const html = renderToStaticMarkup(
      createElement(LinkPane, {
        recordId: null, links: null, loading: false, error: null,
        onPickRecord: () => {}, onEmphasisNode: () => {}, labelOfRecord: (id) => id,
      }),
    )
    expect(html).toContain('从左侧选一条记忆')
    expect(html).not.toContain('层1 · 当前记录')
  })

  it('错误优先于加载态，原文带出失败原因', () => {
    const html = renderToStaticMarkup(
      createElement(LinkPane, {
        recordId: 'r1', links: null, loading: true, error: '投影未启用',
        onPickRecord: () => {}, onEmphasisNode: () => {}, labelOfRecord: (id) => id,
      }),
    )
    expect(html).toContain('关联查询失败：')
    expect(html).toContain('投影未启用')
    expect(html).not.toContain('加载中…')
  })

  it('加载中不先画空态（避免“没有关联”的假结论）', () => {
    const html = renderToStaticMarkup(
      createElement(LinkPane, {
        recordId: 'r1', links: null, loading: true, error: null,
        onPickRecord: () => {}, onEmphasisNode: () => {}, labelOfRecord: (id) => id,
      }),
    )
    expect(html).toContain('加载中…')
    expect(html).not.toContain('这条记忆还没有被投影进图')
  })

  it('成稿：三层标题带计数，邻居行带跳数与经由实体，截断显式提示', () => {
    const links = linksOf({
      entities: [{ id: 'e1', name: '实体甲', type: 'person', degree: 7, causalDegree: 2, recordIds: ['r2'] }],
      neighbors: [{ id: 'n1', name: '邻居乙', type: 'tool', relation: 'knows', causal: true, viaEntityId: 'e1', degree: 3, hop: 1, recordIds: [] }],
      records: [baseRecord({ id: 'r3', content: '相关记忆丙', agingWeight: 0.87 })],
      supersede: { prevIds: ['r0'], nextId: 'r9' },
      truncated: true,
    })
    const html = renderToStaticMarkup(
      createElement(LinkPane, {
        recordId: 'r1', links, loading: false, error: null,
        onPickRecord: () => {}, onEmphasisNode: () => {}, labelOfRecord: (id) => 'L-' + id,
      }),
    )
    expect(html).toContain('层1 · 当前记录')
    expect(html).toContain('被选中的记忆正文')
    expect(html).toContain('层2 · 涉及实体 (1)')
    expect(html).toContain('实体甲')
    expect(html).toContain('层3 · 关系邻居 (1)')
    expect(html).toContain('邻居乙')
    expect(html).toContain('1 跳 · 经由 e1')
    expect(html).toContain('取代链')
    expect(html).toContain('相关记忆 (1)')
    expect(html).toContain('· 老化 87%')
    expect(html).toContain('此处已截断')
  })

  it('点实体芯片 → onEmphasisNode(id)；点相关记忆 → onPickRecord(id)', () => {
    const links = linksOf({
      entities: [{ id: 'e1', name: '实体甲', type: 'person', degree: 7, causalDegree: 2, recordIds: [] }],
      records: [baseRecord({ id: 'r3', content: '相关记忆丙' })],
    })
    const picked: string[] = []
    const emphasised: string[] = []
    const h = mount(createElement(LinkPane, {
      recordId: 'r1', links, loading: false, error: null,
      onPickRecord: (id) => picked.push(id), onEmphasisNode: (id) => emphasised.push(id),
      labelOfRecord: (id) => id,
    }))
    h.clickText('实体甲')
    h.clickText('相关记忆丙')
    expect(emphasised).toEqual(['e1'])
    expect(picked).toEqual(['r3'])
    h.unmount()
  })
})

describe('RecordPane：首拉即查（limit/offset 真下发），筛选与查询按钮走同一条 rpc', () => {
  const calls: Array<[string, unknown]> = []
  const rpc = (async (endpoint: string, payload?: unknown) => {
    calls.push([endpoint, payload])
    return {
      ok: true,
      value: {
        items: [baseRecord({ id: 'r1', content: '第一条记忆', agingWeight: 0.5 })],
        hasMore: false, total: 1, truncated: false,
        typeCatalog: [{ id: 'fact', label: '事实' }],
      },
    }
  }) as unknown as RpcFn

  it('挂载即发第一页查询，并把结果渲染成条目 + 计数', async () => {
    const h = mount(createElement(RecordPane, { rpc, activeId: null, onPick: () => {} }))
    await h.settle()
    expect(calls[0]).toEqual(['dsh-memory/list-records', { limit: 40, offset: 0 }])
    expect(h.text()).toContain('第一条记忆')
    expect(h.text()).toContain('共 1 条')
    expect(h.text()).toContain('老化 50%')
    // 三个筛选项在首屏就在（不是等有数据才出现）
    expect((h.container.querySelectorAll('select').length)).toBe(2)
    expect(h.container.querySelector('input')?.getAttribute('placeholder')).toBe('搜索记忆内容（关键词）…')
    h.unmount()
  })

  it('点“查询”会再发一次（同一 conds、回到第一页）', async () => {
    calls.length = 0
    const h = mount(createElement(RecordPane, { rpc, activeId: null, onPick: () => {} }))
    await h.settle()
    const before = calls.length
    h.clickText('查询')
    await h.settle()
    expect(calls.length).toBe(before + 1)
    expect(calls.at(-1)).toEqual(['dsh-memory/list-records', { limit: 40, offset: 0 }])
    h.unmount()
  })
})

describe('Scene3D：画布存在、高度由 props 驱动、视觉开关条写全', () => {
  const full = {
    nodes: [
      { id: 'n1', name: '甲', type: 'person', aging: 0.9, hall: 'work' },
      { id: 'n2', name: '乙', type: 'tool' },
    ],
    edges: [{ from: 'n1', to: 'n2', relation: 'knows', causal: false }],
    truncated: false,
  }

  it('默认高度 620；显式传 height 时容器 min-height 跟随', () => {
    const def = renderToStaticMarkup(createElement(Scene3D, { full, onPick: () => {} }))
    expect(def).toContain('min-height:620px')
    const tall = renderToStaticMarkup(createElement(Scene3D, { full, onPick: () => {}, height: 300 }))
    expect(tall).toContain('min-height:300px')
    expect(tall).not.toContain('min-height:620px')
  })

  it('渲染 canvas 与两档形态按钮（球/盘状/8字），不把形态写死在代码里', () => {
    const html = renderToStaticMarkup(createElement(Scene3D, { full, onPick: () => {} }))
    expect(html).toContain('<canvas')
    expect(html).toContain('球')
    expect(html).toContain('盘状')
    expect(html).toContain('8字')
    expect(html).toContain('辉光')
    expect(html).toContain('老化亮度')
  })

  it('空图也渲染开关条（首帧不至于整块消失）', () => {
    const html = renderToStaticMarkup(createElement(Scene3D, { full: { nodes: [], edges: [], truncated: false }, onPick: () => {} }))
    expect(html).toContain('<canvas')
    expect(html).toContain('标签')
  })
})

describe('ExplorerPage：整页装配（查询模式默认、图块懒拉）', () => {
  it('首屏给出页头、查询/图两档与图内搜索框，并发起一次全图预览', async () => {
    const seen: string[] = []
    const rpc = (async (endpoint: string) => {
      seen.push(endpoint)
      return {
        ok: true,
        value: {
          seeds: [],
          stats: { nodes: 2, edges: 1, causalEdges: 0, pendingJobs: 0, jobsTotal: 0 },
          full: { nodes: [], edges: [], truncated: false },
          items: [], record: null, entities: [], neighbors: [], records: [],
          supersede: { prevIds: [], nextId: null }, truncated: false,
        },
      }
    }) as unknown as RpcFn
    const h = mount(createElement(ExplorerPage, { rpc }))
    await h.settle()
    const text = h.text()
    expect(text).toContain('记忆库')
    expect(text).toContain('查询')
    expect(text).toContain('图')
    const placeholder = [...h.container.querySelectorAll('input')].map((i) => i.getAttribute('placeholder'))
    // 查询模式默认：左栏是记录列表的搜索框（图内“搜实体名…”只在图档出现）
    expect(placeholder).toContain('搜索记忆内容（关键词）…')
    expect(seen).toContain('dsh-memory/graph-preview')
    h.unmount()
  })
})
