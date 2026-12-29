/**
 * 会话来源准入纯函数（issue #97）。
 *
 * 子代理只认宿主 SessionHeader 的 `origin === 'subagent'` 或 `delegationDepth > 0`；
 * **不得仅凭 `parentSession` 判定**——用户 fork 也有 `parentSession` 且带 `isSeeded`。
 * 未知/缺失 header 一律 fail-open（不排除）；自动化/headless 无稳定来源标记，只按
 * 显式 `agentPreset` 名单排除（不猜测）。
 */
export type SubagentPolicy = 'exclude' | 'inherit';

export interface CaptureSourcePolicy {
  /** 带子代理标记的会话：默认 exclude（不捕获）；inherit 沿父链取最近显式档位。 */
  subagent: SubagentPolicy;
  /** 命中 SessionHeader.agentPreset 的会话一律排除（自动化/headless 的显式名单）。 */
  excludeAgentPresets: string[];
}

/** 与 `memorySchema.capture.sources` 的默认值逐字一致（schema 默认值改动须同步这里）。 */
export const DEFAULT_CAPTURE_SOURCE_POLICY: CaptureSourcePolicy = {
  subagent: 'exclude',
  excludeAgentPresets: [],
};

export interface SessionSourceHeader {
  origin?: string;
  delegationDepth?: number;
  parentSession?: string;
  isSeeded?: boolean;
  agentPreset?: string;
}

export function isSubagentHeader(h: SessionSourceHeader | undefined): boolean {
  return h?.origin === 'subagent' || (typeof h?.delegationDepth === 'number' && h.delegationDepth > 0);
}

export function shouldExcludeBySource(
  h: SessionSourceHeader | undefined,
  p: CaptureSourcePolicy,
): boolean {
  if (!h) return false;
  if (isSubagentHeader(h) && p.subagent === 'exclude') return true;
  return (
    typeof h.agentPreset === 'string' &&
    h.agentPreset !== '' &&
    p.excludeAgentPresets.includes(h.agentPreset)
  );
}
