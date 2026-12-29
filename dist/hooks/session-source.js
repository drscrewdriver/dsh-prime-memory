/** 与 `memorySchema.capture.sources` 的默认值逐字一致（schema 默认值改动须同步这里）。 */
export const DEFAULT_CAPTURE_SOURCE_POLICY = {
    subagent: 'exclude',
    excludeAgentPresets: [],
};
export function isSubagentHeader(h) {
    return h?.origin === 'subagent' || (typeof h?.delegationDepth === 'number' && h.delegationDepth > 0);
}
export function shouldExcludeBySource(h, p) {
    if (!h)
        return false;
    if (isSubagentHeader(h) && p.subagent === 'exclude')
        return true;
    return (typeof h.agentPreset === 'string' &&
        h.agentPreset !== '' &&
        p.excludeAgentPresets.includes(h.agentPreset));
}
