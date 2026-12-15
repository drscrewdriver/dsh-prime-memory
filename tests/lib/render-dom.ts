/**
 * 客户端组件测试的极简渲染台（簇 B–F 共用）。
 *
 * 为什么不用 testing-library：本仓 client 半边只依赖 react/react-dom（宿主注入），
 * 加一整层 query 抽象只为 `click + 断言文本` 不值当；这里 20 行写清三件事——
 *   1. mount：createRoot + act，一次性把 effect 跑完（首读/首拉都能结算）；
 *   2. click：真实 DOM 事件（React 19 的合成事件走根委托，bubbles 必须为 true）；
 *   3. html/unmount：断言渲染文本，跑完卸载（不把 DOM 泄漏到下一个用例）。
 *
 * 使用方必须在文件头声明 `// @vitest-environment jsdom`（本仓 vitest 默认 node 环境）。
 */
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { ReactElement } from 'react'

export interface Harness {
  container: HTMLElement
  html(): string
  text(): string
  click(selector: string): void
  /** 按可见文案点按钮（中文文案由 tr() 产出，选择器不稳，按文本找更接近用户动作）。 */
  clickText(label: string): void
  /** 等一轮微/宏任务并让 React 结算（rpc 的 Promise 回调在 act 外到达，需要冲刷）。 */
  settle(): Promise<void>
  unmount(): void
}

export function mount(element: ReactElement): Harness {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(element)
  })
  return {
    container,
    html: () => container.innerHTML,
    text: () => container.textContent ?? '',
    click(selector: string): void {
      const el = container.querySelector(selector)
      if (el === null) throw new Error('selector not found: ' + selector)
      act(() => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
    },
    clickText(label: string): void {
      const el = [...container.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(label))
      if (el === undefined) throw new Error('button with text not found: ' + label)
      act(() => {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      })
    },
    async settle(): Promise<void> {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    },
    unmount(): void {
      act(() => {
        root.unmount()
      })
      container.remove()
    },
  }
}
