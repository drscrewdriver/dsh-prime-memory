/**
 * issue #97 会话来源判定纯函数矩阵：
 * 子代理只认 origin==='subagent' 或 delegationDepth>0；fork（parentSession+isSeeded）不算；
 * 缺 header / 空字段 fail-open；agentPreset 名单命中排除；inherit 不排除子代理但名单仍生效。
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CAPTURE_SOURCE_POLICY,
  isSubagentHeader,
  shouldExcludeBySource,
  type CaptureSourcePolicy,
} from '../src/hooks/session-source.js';

const EXCLUDE: CaptureSourcePolicy = { subagent: 'exclude', excludeAgentPresets: [] };
const INHERIT: CaptureSourcePolicy = { subagent: 'inherit', excludeAgentPresets: [] };

describe('isSubagentHeader', () => {
  it('origin=subagent 或 delegationDepth>0 判定为子代理', () => {
    expect(isSubagentHeader({ origin: 'subagent' })).toBe(true);
    expect(isSubagentHeader({ delegationDepth: 1 })).toBe(true);
    expect(isSubagentHeader({ origin: 'subagent', delegationDepth: 2 })).toBe(true);
  });
  it('fork（parentSession+isSeeded）与普通根会话、depth=0、其它 origin 都不算子代理', () => {
    expect(isSubagentHeader({ parentSession: 'p', isSeeded: true })).toBe(false);
    expect(isSubagentHeader({ origin: 'user', delegationDepth: 0 })).toBe(false);
    expect(isSubagentHeader({ origin: 'main' })).toBe(false);
    expect(isSubagentHeader({})).toBe(false);
    expect(isSubagentHeader(undefined)).toBe(false);
  });
});

describe('shouldExcludeBySource', () => {
  it('默认 exclude：子代理被排除，普通/ fork 不排除', () => {
    expect(shouldExcludeBySource({ origin: 'subagent' }, EXCLUDE)).toBe(true);
    expect(shouldExcludeBySource({ delegationDepth: 3 }, EXCLUDE)).toBe(true);
    expect(shouldExcludeBySource({ header: undefined } as never, EXCLUDE)).toBe(false);
    expect(shouldExcludeBySource({}, EXCLUDE)).toBe(false);
    expect(shouldExcludeBySource({ parentSession: 'p', isSeeded: true }, EXCLUDE)).toBe(false);
    expect(shouldExcludeBySource(undefined, EXCLUDE)).toBe(false);
  });
  it('subagent=inherit：子代理不因来源被排除（交由父链 owner 解析）', () => {
    expect(shouldExcludeBySource({ origin: 'subagent' }, INHERIT)).toBe(false);
    expect(shouldExcludeBySource({ delegationDepth: 1 }, INHERIT)).toBe(false);
  });
  it('agentPreset 名单命中一律排除（exclude/inherit 都生效），未命中或空串不误伤', () => {
    const p: CaptureSourcePolicy = { subagent: 'inherit', excludeAgentPresets: ['cron-job', 'headless'] };
    expect(shouldExcludeBySource({ agentPreset: 'cron-job' }, p)).toBe(true);
    expect(shouldExcludeBySource({ origin: 'subagent', agentPreset: 'headless' }, p)).toBe(true);
    expect(shouldExcludeBySource({ agentPreset: 'chat' }, p)).toBe(false);
    expect(shouldExcludeBySource({}, p)).toBe(false);
    expect(shouldExcludeBySource({ agentPreset: '' }, { subagent: 'exclude', excludeAgentPresets: [''] })).toBe(false);
    expect(shouldExcludeBySource({ agentPreset: 'cron-job' }, EXCLUDE)).toBe(false);
  });
  it('默认策略字面量：subagent=exclude、excludeAgentPresets=[]', () => {
    expect(DEFAULT_CAPTURE_SOURCE_POLICY).toEqual({ subagent: 'exclude', excludeAgentPresets: [] });
  });
});
