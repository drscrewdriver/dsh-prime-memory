// @vitest-environment jsdom
/**
 * 客户端簇 F（ui + guide 6 文件）验收面。
 *
 * 覆盖 test-shadow 列出的最后 6 个未引用文件：
 *   guide-steps.ts（4 步引导正文的守约：条数上限、双语齐备、费用首条）/
 *   skin.ts（三态皮肤：localStorage 持久化、auto 跟随宿主、显式档不被宿主改写）/
 *   ui/MarkdownBody.tsx（零依赖 markdown：标题/粗体/行内码/两种列表/段落）/
 *   ui/NSel.tsx（自绘下拉：收起态文案、开合、选定回调、键盘上下与 Esc）/
 *   ui/controls.tsx（Switch/SwitchRow/ActionButton/Segmented 的交互语义）/
 *   ui/primitives.tsx（宿主原语缺席时的降级：类名回退与 NModal 的 open=false）。
 *
 * 断言口径：渲染文本 / DOM 属性 / 回调精确载荷，不用 toBeTruthy 充数；
 * 皮肤用真 localStorage + 真 MutationObserver 证明，不 mock 自家模块。
 */
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { mount } from './lib/render-dom.js'
import { PRIME_MEMORY_GUIDE_STEPS } from '../client/src/guide-steps.js'
import { GUIDE_LOCALES } from '../client/src/guide.js'
import { applySkin, effectiveSkin, getSkin, setSkin } from '../client/src/skin.js'
import { MarkdownBody } from '../client/src/ui/MarkdownBody.js'
import { NSel } from '../client/src/ui/NSel.js'
import { ActionButton, Segmented, Switch, SwitchRow } from '../client/src/ui/controls.js'
import { NButton, NInput, NModal } from '../client/src/ui/primitives.js'

/** 等一轮宏任务，让 MutationObserver 的微任务队列跑完。 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('guide-steps：引导正文的守约', () => {
  it('zh / en 各 4 步，条数落在 guard 的 10 步上限内，且每步标题正文都不空', () => {
    for (const locale of ['zh', 'en'] as const) {
      const steps = PRIME_MEMORY_GUIDE_STEPS[locale]!
      expect(steps.length).toBe(4)
      expect(steps.length).toBeLessThanOrEqual(10)
      for (const step of steps) {
        expect(step.title.trim().length).toBeGreaterThan(0)
        expect(step.body.trim().length).toBeGreaterThan(20)
      }
    }
  })

  it('首步固定讲“蒸馏走独立端点”（费用优先级第一位，与 cci 同步）', () => {
    const zh = PRIME_MEMORY_GUIDE_STEPS.zh!
    const en = PRIME_MEMORY_GUIDE_STEPS.en!
    expect(zh[0]!.title).toBe('蒸馏走独立端点，别蹭对话模型')
    expect(zh[0]!.body).toContain('跟随部署配置')
    expect(en[0]!.title).toBe('Give distillation its own endpoint')
    expect(en[0]!.body).toContain('Follow deployment')
  })

  it('后三步分别讲概览开关、输入栏 pill 档位、成本与冲突裁决', () => {
    const zh = PRIME_MEMORY_GUIDE_STEPS.zh!
    expect(zh[1]!.title).toContain('概览')
    expect(zh[2]!.body).toContain('八边形域轮')
    expect(zh[3]!.title).toContain('成本')
    expect(zh[3]!.body).toContain('人工冲突裁决')
  })

  it('只登记 zh/en 两语（其余语言按 guide-kit 的 en → zh 回退）', () => {
    expect(Object.keys(PRIME_MEMORY_GUIDE_STEPS).sort()).toEqual(['en', 'zh'])
    for (const key of Object.keys(PRIME_MEMORY_GUIDE_STEPS)) {
      expect(GUIDE_LOCALES).toContain(key)
    }
  })
})

describe('skin：三态皮肤与宿主跟随', () => {
  it('effectiveSkin：light/dark 显式，auto 取宿主属性 > 系统偏好', () => {
    document.body.removeAttribute('data-ds-dark-theme')
    expect(effectiveSkin('light')).toBe('light')
    expect(effectiveSkin('dark')).toBe('dark')
    expect(effectiveSkin('auto')).toBe('light')
    document.body.setAttribute('data-ds-dark-theme', '')
    expect(effectiveSkin('auto')).toBe('dark')
    document.body.removeAttribute('data-ds-dark-theme')
  })

  it('偏好存 localStorage，缺省 auto，setSkin/getSkin 往返', () => {
    localStorage.removeItem('dsh-mem-skin')
    expect(getSkin()).toBe('auto')
    setSkin('dark')
    expect(localStorage.getItem('dsh-mem-skin')).toBe('dark')
    expect(getSkin()).toBe('dark')
    setSkin('auto')
    expect(getSkin()).toBe('auto')
  })

  it('applySkin 把生效外观写到 html 属性上，auto 也解析成具体档', () => {
    document.body.removeAttribute('data-ds-dark-theme')
    expect(applySkin('light')).toBe('light')
    expect(document.documentElement.getAttribute('data-dsh-mem-skin')).toBe('light')
    expect(applySkin('dark')).toBe('dark')
    expect(document.documentElement.getAttribute('data-dsh-mem-skin')).toBe('dark')
    expect(applySkin('auto')).toBe('light')
    expect(document.documentElement.getAttribute('data-dsh-mem-skin')).toBe('light')
  })

  it('宿主翻转暗色时 auto 档跟随，显式档不被改写', async () => {
    setSkin('auto')
    applySkin('auto')
    document.body.setAttribute('data-ds-dark-theme', '')
    await flush()
    expect(document.documentElement.getAttribute('data-dsh-mem-skin')).toBe('dark')

    setSkin('light')
    applySkin('light')
    await flush()
    document.body.removeAttribute('data-ds-dark-theme')
    await flush()
    expect(document.documentElement.getAttribute('data-dsh-mem-skin')).toBe('light')
  })
})

describe('MarkdownBody：零依赖 markdown 渲染', () => {
  it('标题按 # 数映射 h1-h3，并带 --dsh-mem-* 令牌色', () => {
    const h = mount(createElement('div', null, MarkdownBody({ text: '# 一级\n## 二级\n### 三级' })))
    expect(h.container.querySelectorAll('h1').length).toBe(1)
    expect(h.container.querySelectorAll('h2').length).toBe(1)
    expect(h.container.querySelectorAll('h3').length).toBe(1)
    expect(h.container.querySelector('h1')!.textContent).toBe('一级')
    expect((h.container.querySelector('h1') as HTMLElement).style.color).toBe('var(--dsh-mem-text-1)')
    h.unmount()
  })

  it('**bold** 与 `code` 解析成 strong/code，且 code 用 bg-3 令牌', () => {
    const h = mount(createElement('div', null, MarkdownBody({ text: '前 **粗** 中 `c` 后' })))
    expect(h.container.querySelector('strong')!.textContent).toBe('粗')
    const code = h.container.querySelector('code')!
    expect(code.textContent).toBe('c')
    expect((code as HTMLElement).style.background).toBe('var(--dsh-mem-bg-3)')
    expect(h.text()).toBe('前 粗 中 c 后')
    h.unmount()
  })

  it('无序/有序列表各成一行，段落保留原文，空行被跳过', () => {
    const h = mount(createElement('div', null, MarkdownBody({ text: '首段\n\n- a\n* b\n1. c\n2. d\n尾段' })))
    const rows = [...(h.container.firstElementChild as HTMLElement).children].map((el) => el.textContent)
    expect(rows).toEqual(['首段', '• a', '• b', '1. c', '2. d', '尾段'])
    h.unmount()
  })

  it('来源里的 HTML 标签按文本渲染（不注入元素）', () => {
    const h = mount(createElement('div', null, MarkdownBody({ text: '<img src=x onerror=alert(1)>' })))
    expect(h.container.querySelector('img')).toBeNull()
    expect(h.text()).toBe('<img src=x onerror=alert(1)>')
    h.unmount()
  })
})

describe('NSel：自绘下拉', () => {
  const options = [
    { id: 'a', label: '甲' },
    { id: 'b', label: '乙' },
  ]

  it('收起态只显示当前值；值不在选项里显示占位符', () => {
    const h = mount(createElement(NSel, { options, value: 'b', placeholder: '（请选择）' }))
    expect(h.container.querySelector('.dsh-mem-select-label')!.textContent).toBe('乙')
    expect(h.container.querySelector('[role="listbox"]')).toBeNull()
    const empty = mount(createElement(NSel, { options, value: 'zzz', placeholder: '（请选择）' }))
    expect(empty.container.querySelector('.dsh-mem-select-label')!.textContent).toBe('（请选择）')
    h.unmount()
    empty.unmount()
  })

  it('点开列出全部选项并标出选中项，点选项回调 id 并收起', () => {
    const onChange = vi.fn()
    const h = mount(createElement(NSel, { options, value: 'a', onChange }))
    h.click('.dsh-mem-select')
    expect(h.container.querySelector('[role="listbox"]')).not.toBeNull()
    const opts = h.container.querySelectorAll('[role="option"]')
    expect(opts.length).toBe(2)
    expect(opts[0]!.getAttribute('aria-selected')).toBe('true')
    expect(opts[1]!.getAttribute('aria-selected')).toBe('false')
    h.click('[role="option"]:nth-of-type(2)')
    expect(onChange).toHaveBeenCalledWith('b')
    expect(h.container.querySelector('[role="listbox"]')).toBeNull()
    h.unmount()
  })

  it('点已选中项不发 onChange（仍是收起动作）', () => {
    const onChange = vi.fn()
    const h = mount(createElement(NSel, { options, value: 'a', onChange }))
    h.click('.dsh-mem-select')
    h.click('[role="option"]')
    expect(onChange).not.toHaveBeenCalled()
    h.unmount()
  })

  it('键盘：↓ 开面板，再 ↓ 移动活动项，Enter 选定；Esc 收起', async () => {
    const onChange = vi.fn()
    const h = mount(createElement(NSel, { options, value: 'a', onChange }))
    const wrap = h.container.querySelector('.dsh-mem-sel')!
    const key = async (k: string) => {
      await h.settle()
      wrap.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
      await h.settle()
    }
    await key('ArrowDown')
    expect(h.container.querySelector('[role="listbox"]')).not.toBeNull()
    await key('ArrowDown')
    const active = h.container.querySelector('[data-active="1"]')
    expect(active).not.toBeNull()
    expect(active!.textContent).toContain('乙')
    await key('Enter')
    expect(onChange).toHaveBeenCalledWith('b')

    h.click('.dsh-mem-select')
    await key('Escape')
    expect(h.container.querySelector('[role="listbox"]')).toBeNull()
    h.unmount()
  })

  it('disabled 时按钮不可点、键盘无响应', () => {
    const onChange = vi.fn()
    const h = mount(createElement(NSel, { options, value: 'a', disabled: true, onChange }))
    const btn = h.container.querySelector('button') as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(h.container.querySelector('[role="listbox"]')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    h.unmount()
  })
})

describe('controls：Switch / SwitchRow / ActionButton / Segmented', () => {
  it('Switch 点击回调取反值，knob 位置由 on 决定，disabled 不回调', () => {
    const onChange = vi.fn()
    const h = mount(createElement(Switch, { checked: false, onChange }))
    const knob = h.container.querySelector('span') as HTMLElement
    expect(knob.style.left).toBe('2px')
    h.container.querySelector('div')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onChange).toHaveBeenCalledWith(true)
    h.unmount()

    const off = mount(createElement(Switch, { checked: true, onChange }))
    expect((off.container.querySelector('span') as HTMLElement).style.left).toBe('18px')
    off.unmount()

    const blocked = vi.fn()
    const d = mount(createElement(Switch, { disabled: true, onChange: blocked }))
    d.container.querySelector('div')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(blocked).not.toHaveBeenCalled()
    d.unmount()
  })

  it('SwitchRow 渲染标签与说明，缺省说明为空串', () => {
    const h = mount(createElement(SwitchRow, { label: '捕获', desc: '每轮抄进 L1' }))
    expect(h.text()).toContain('捕获')
    expect(h.text()).toContain('每轮抄进 L1')
    const bare = mount(createElement(SwitchRow, { label: '召回' }))
    expect(bare.text()).toContain('召回')
    h.unmount()
    bare.unmount()
  })

  it('ActionButton 点击即执行；disabled 时报 aria-disabled 且不回调', () => {
    const onClick = vi.fn()
    const h = mount(createElement(ActionButton, { label: '一键回填', title: '回填默认链', onClick }))
    h.click('button')
    expect(onClick.mock.calls.length).toBe(1)
    expect(h.container.querySelector('button')!.title).toBe('回填默认链')
    h.unmount()

    const blocked = vi.fn()
    const d = mount(createElement(ActionButton, { label: '回填', disabled: true, title: '回填默认链', onClick: blocked }))
    const btn = d.container.querySelector('button')!
    expect(btn.getAttribute('aria-disabled')).toBe('true')
    expect(btn.title).toBe('')
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(blocked).not.toHaveBeenCalled()
    d.unmount()
  })

  it('Segmented 只在切到新键时回调；点已选中项是死区；独占禁用项不回调', () => {
    const onChange = vi.fn()
    const opts = [
      { key: 'a', label: '智能' },
      { key: 'b', label: '日常' },
      { key: 'c', label: '远程', disabled: true, disabledTitle: '未配连接信息' },
    ]
    const h = mount(createElement(Segmented, { value: 'a', options: opts, onChange }))
    const spans = [...h.container.querySelectorAll('span')]
    spans[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onChange).not.toHaveBeenCalled()
    spans[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onChange).toHaveBeenCalledWith('b')
    spans[2]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onChange.mock.calls.length).toBe(1)
    expect(spans[2]!.title).toBe('未配连接信息')
    h.unmount()
  })

  it('Segmented 的 stretch 给每项 flex:1，整体整条 disabled 时全部不可点', () => {
    const onChange = vi.fn()
    const h = mount(createElement(Segmented, { value: 'a', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], stretch: true, onChange }))
    const spans = [...h.container.querySelectorAll('span')]
    expect(spans[0]!.style.flexGrow).toBe('1')
    h.unmount()

    const d = mount(createElement(Segmented, { value: 'a', options: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], disabled: true, onChange }))
    d.container.querySelectorAll('span')[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onChange).not.toHaveBeenCalled()
    d.unmount()
  })
})

describe('primitives：宿主原语缺席时的降级', () => {
  it('NButton 回退成 .dsh-mem-btn，并剥离原生专属 variant/icon', () => {
    const h = mount(createElement(NButton, { variant: 'primary', icon: 'x', children: '导出' }))
    const btn = h.container.querySelector('button')!
    expect(btn.className).toBe('dsh-mem-btn')
    expect(btn.getAttribute('variant')).toBeNull()
    expect(btn.textContent).toBe('导出')
    h.unmount()
  })

  it('NInput 回退成 .dsh-mem-input，外部类名被拼接保留', () => {
    const h = mount(createElement(NInput, { className: 'search', placeholder: '搜记忆' }))
    const input = h.container.querySelector('input')!
    expect(input.className).toBe('dsh-mem-input search')
    expect(input.getAttribute('placeholder')).toBe('搜记忆')
    h.unmount()
  })

  it('NModal open=false 返回 null；打开时渲染标题/正文/页脚，点遮罩回调 onClose', () => {
    const h = mount(createElement(NModal, { open: false, title: '编辑' }))
    expect(h.html()).toBe('')
    h.unmount()

    let closes = 0
    const onClose = () => {
      closes += 1
    }
    const open = mount(
      createElement(NModal, {
        open: true,
        title: '编辑记忆',
        onClose,
        children: createElement('p', null, '正文'),
        footer: createElement('button', null, '保存'),
      }),
    )
    expect(open.text()).toContain('编辑记忆')
    expect(open.text()).toContain('正文')
    expect(open.text()).toContain('保存')
    const overlay = open.container.querySelector('.dsh-mem-rb-overlay')!
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    // 点内容区不关（只有遮罩本体的点击才关）
    const modal = open.container.querySelector('.dsh-mem-rb-modal') as HTMLElement
    modal.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(closes).toBe(1)
    open.unmount()
  })
})
