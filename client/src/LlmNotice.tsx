/**
 * 记忆蒸馏使用 LLM 能力（费用提示 + 本地端点建议 + 可联动插件）——设置面**第一区块**。
 *
 * 原则（2026-11-25 用户裁定）：凡用到 LLM 的处理，费用提示与本地端点建议永远排
 * 在设置面第一位、且在 N 条使用建议里排第一条；样式美化（引导）排其次。
 *
 * 2027-01 用户裁定（本次改版）：
 * 1. **可翻页**：一张红卡片拆成「费用事实 → 端点建议 → 可联动插件」三页，页脚翻页，
 *    页码如实显示，翻到末页才出现主按钮「我已知晓」；
 * 2. **末页不再用红色**：可联动插件是「锦上添花」的推荐，不是故障；红边只留给费用/端点
 *    两页（判定语义四值档位：无据不当异常，推荐更不该冒充告警）；
 * 3. **消失条件唯一**：只有点「我已知晓」才消失（写 flag 持久化）。不做自动收起、
 *    不做定时淡出；`panel.tsx` 的「重新查看引导」会清掉此 flag 让它重新出现。
 *
 * 数据源：`dsh-memory/llm-providers` 的 channel 块（DirectChannelView）。只读展示，
 * 不做写入——写入口仍在「概览 → 蒸馏通道」（ChannelEditor）。
 *
 * 可联动插件一栏同样**只展示不执行**：桌面版 profile 由宿主独占管理，代改 package.json
 * 是高危动作（并发重写/BOM 有历史事故），所以给文案 + 一键复制，由用户自己跑。
 */
import { tr } from './i18n.js';
import { useState, type CSSProperties, type ReactElement } from 'react';
import type { DirectChannelView } from '../../src/contract.js';

/** 「我已知晓」持久化键（与引导跳过标记分开：引导可重看，费用提示是另一件事）。 */
export const LLM_NOTICE_FLAG = 'dsh.llm-notice.prime-memory.hidden.v1';

const STY: Record<string, CSSProperties> = {
  box: {
    margin: '10px 0 12px',
    padding: '12px 14px',
    border: '1px solid var(--dsh-mem-border)',
    borderLeft: '4px solid var(--dsh-mem-danger)',
    borderRadius: 8,
    background: 'var(--dsh-mem-bg-inset)',
  },
  /** 推荐页：中性色（不用红/橙），与「告警」在视觉上分层。 */
  boxNeutral: { borderLeftColor: 'var(--dsh-mem-text-3)' },
  head: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '0 0 6px' },
  title: { margin: 0, fontSize: 13.5, fontWeight: 650, color: 'var(--dsh-mem-text-1)' },
  pager: { marginLeft: 'auto', fontSize: 11, color: 'var(--dsh-mem-text-3)' },
  note: { margin: '4px 0', fontSize: 11, color: 'var(--dsh-mem-text-3)', lineHeight: 1.55 },
  warn: { margin: '6px 0 0', fontSize: 11, color: 'var(--dsh-mem-danger)', lineHeight: 1.55 },
  row: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 8,
    margin: '6px 0',
    padding: '6px 8px',
    borderRadius: 6,
    background: 'var(--dsh-mem-bg-card)',
    border: '1px solid var(--dsh-mem-border)',
  },
  pkg: {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: 11.5,
    color: 'var(--dsh-mem-text-1)',
    whiteSpace: 'nowrap',
  },
  foot: { display: 'flex', alignItems: 'center', gap: 8, margin: '10px 0 0' },
  dots: { display: 'flex', gap: 5, marginRight: 'auto' },
  dot: { width: 6, height: 6, borderRadius: '50%', background: 'var(--dsh-mem-border-strong)' },
  dotOn: { background: 'var(--dsh-mem-text-1)' },
  btn: {
    appearance: 'none',
    font: 'inherit',
    fontSize: 11,
    padding: '3px 10px',
    borderRadius: 999,
    border: '1px solid rgba(127,127,127,.45)',
    background: 'transparent',
    cursor: 'pointer',
    color: 'inherit',
  },
  btnPrimary: {
    background: 'var(--dsh-mem-text-1)',
    color: 'var(--dsh-mem-bg-card)',
    borderColor: 'transparent',
    fontWeight: 600,
  },
};

/** 解析当前蒸馏通道的一句话现状（未就绪时给「读取中」，不编造）。 */
function routeLabel(channel: DirectChannelView | null): { text: string; host: boolean } {
  if (channel === null) return { text: tr('读取中…'), host: false }
  if (channel.effective === 'direct') {
    const base = channel.runtime === 'direct'
      ? channel.runtimeBaseURL
      : channel.deployedBaseURL || channel.runtimeBaseURL
    const ready = channel.directReady ? '' : tr('（端点未配置齐，蒸馏可能回落）')
    const prefix = channel.runtime === 'direct' ? '' : `${tr('跟随部署 ·')} `
    return { text: `${prefix}${tr('直连端点 {p1}', { p1: base || '—' })}${ready}`, host: false }
  }
  const prefix = channel.runtime === 'host' ? '' : `${tr('跟随部署 ·')} `
  return { text: `${prefix}${tr('宿主模型（与对话共用 provider/model，消耗对话配额）')}`, host: true }
}

/**
 * 可联动插件清单：只列**代码里真有接口**的三家（不凑数、不拿生态邻接冒充联动）。
 *
 * 依据（可逐条核到源码）：
 * - `dsh-reference-session-collector`：本仓 package.json 的 dependencies，缺了蒸馏/召回静默为空；
 * - `dsh-brief-sidebar`：`src/projection/{recall,slots}.ts` 注释写明消费方是它；
 * - `dsh-spirit`：`src/audit/persona-terms.ts` 单向只读消费它的人格词表。
 */
function companions(): Array<{ pkg: string; role: string }> {
  return [
    {
      pkg: 'dsh-reference-session-collector',
      role: tr('必需：本插件的 npm 依赖，跨会话检索的数据源；缺失时蒸馏与召回会静默为空（上方 DRSC 横幅有逐步手工安装指引）。'),
    },
    {
      pkg: 'dsh-brief-sidebar',
      role: tr('可选：消费本插件的投影（召回列表、记忆槽位），把记忆显示在侧栏。'),
    },
    {
      pkg: 'dsh-spirit',
      role: tr('可选：本插件只读消费它的人格词表（人物维度）；装了它，画像/词表才完整。'),
    },
  ];
}

function readHidden(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(LLM_NOTICE_FLAG) === '1'
  } catch {
    return false
  }
}

/** 清 flag = 允许再次展示（「重新查看引导」走这里）。 */
export function resetLlmNotice(): void {
  try {
    localStorage?.removeItem(LLM_NOTICE_FLAG)
  } catch {
    /* ignore */
  }
}

interface Page {
  title: string
  danger: boolean
  render: () => ReactElement
}

export function LlmCostNotice(props: { channel: DirectChannelView | null }) {
  const route = routeLabel(props.channel)
  const [hidden, setHidden] = useState(() => readHidden())
  const [page, setPage] = useState(0)
  const [copied, setCopied] = useState('')
  if (hidden) return null

  const pages: Page[] = [
    {
      title: tr('记忆蒸馏使用 LLM 能力'),
      danger: true,
      render: () => (
        <>
          <p style={STY.note}>
            {tr('蒸馏（L1 抽取 / 场景摘要 / 画像）与全记忆重建全部异步执行，不阻塞对话；关闭「蒸馏」开关时不会调用任何 LLM。已指定本地/局域网 OpenAI 兼容端点（Ollama、LM Studio、自建 llama.cpp、vLLM、SGLang、Strata、Ninfer 等）后绝不跟随宿主；只有「跟随部署配置 / 复用宿主」才与对话共用 provider/model——宿主若是高价 API，蒸馏费用会随之上升，请谨慎。默认不建议跟随：请显式指定本地蒸馏端点。')}
          </p>
          <p style={STY.note}>{tr('蒸馏通道：{p1}', { p1: route.text })}</p>
          {route.host ? (
            <p style={STY.warn} role="note">
              {tr('⚠ 当前走宿主/部署通道：蒸馏与对话共用 provider/model，高价 API 下每轮抽取都会增加费用；请改为「直连端点」本地服务。')}
            </p>
          ) : null}
        </>
      ),
    },
    {
      title: tr('端点选择：显式直连，别跟随'),
      danger: true,
      render: () => (
        <>
          <p style={STY.note}>
            {tr('「跟随」只是缺省回退，不是推荐配置；默认建议不跟随——在「概览 → 蒸馏通道」显式选择「直连端点」。')}
          </p>
          <p style={STY.note}>
            {tr('直连后把全局链与 L1/L2/L3 层链钉到小模型：蒸馏每轮都在跑，链路钉错模型比开关本身更费钱。')}
          </p>
        </>
      ),
    },
    {
      title: tr('可联动插件（可选，装不装都不影响基本记忆）'),
      danger: false,
      render: () => (
        <>
          <p style={STY.note}>
            {tr('下面三家与本插件有真实的代码级接口（不是生态邻接）。只想先跑通基本记忆就跳过本页；要联动再按需手工装。')}
          </p>
          {companions().map((c) => (
            <div key={c.pkg} style={STY.row}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={STY.pkg}>{c.pkg}</div>
                <div style={STY.note}>{c.role}</div>
              </div>
              <button
                type="button"
                style={STY.btn}
                onClick={() => {
                  // 复制的只是包名：版本以 npm latest 为准，不在这里钉死（钉死会过期误导）。
                  try {
                    void navigator.clipboard?.writeText(c.pkg)
                    setCopied(c.pkg)
                  } catch {
                    setCopied('')
                  }
                }}
              >
                {copied === c.pkg ? tr('已复制') : tr('复制')}
              </button>
            </div>
          ))}
          <p style={STY.note}>
            {tr('桌面版请手工编辑 ~/.dsh/profiles/desktop/package.json（dependencies 与 dsh.profile.bundles 各加一行），再在该目录 pnpm install 并重启 DSH。本插件不代改 profile：那是高危动作，只给文案与复制。')}
          </p>
        </>
      ),
    },
  ]

  const total = pages.length
  const index = Math.min(page, total - 1)
  const current = pages[index]!
  const last = index >= total - 1

  return (
    <section
      style={current.danger ? STY.box : { ...STY.box, ...STY.boxNeutral }}
      aria-label={current.title}
    >
      <div style={STY.head}>
        <h3 style={STY.title}>{current.title}</h3>
        <span style={STY.pager}>{tr('第 {p1} / {p2} 页', { p1: index + 1, p2: total })}</span>
      </div>
      {current.render()}
      <div style={STY.foot}>
        <div style={STY.dots} aria-hidden="true">
          {pages.map((p, i) => (
            <span key={p.title} style={i === index ? { ...STY.dot, ...STY.dotOn } : STY.dot} />
          ))}
        </div>
        {index > 0 ? (
          <button type="button" style={STY.btn} onClick={() => setPage(index - 1)}>
            {tr('上一页')}
          </button>
        ) : null}
        {last ? (
          <button
            type="button"
            style={{ ...STY.btn, ...STY.btnPrimary }}
            onClick={() => {
              // 唯一消失路径：点击即写 flag（隐私模式写不进去也不阻断本次隐藏）。
              try {
                localStorage?.setItem(LLM_NOTICE_FLAG, '1')
              } catch {
                /* 写入失败可忽略：本次仍 setHidden */
              }
              setHidden(true)
            }}
          >
            {tr('我已知晓')}
          </button>
        ) : (
          <button type="button" style={{ ...STY.btn, ...STY.btnPrimary }} onClick={() => setPage(index + 1)}>
            {tr('下一页')}
          </button>
        )}
      </div>
    </section>
  )
}
