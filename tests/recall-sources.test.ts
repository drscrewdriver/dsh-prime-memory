/**
 * recall.sources:自动召回的触发来源白名单。
 *  - 缺省只认 'user'(与改前逐字同语义);
 *  - 可追加如 'dsh-superagent',让 superagent 投递的消息也触发召回;
 *  - 本插件自己的注入帧 'plugin:memory' 永不触发(防自激);
 *  - schema 缺省值为 ['user']。
 */
import { describe, expect, it } from 'vitest';
import { memorySchema } from '../src/config.js';
import { DEFAULT_RECALL_SOURCES, hasRecallTrigger, normalizeRecallSources } from '../src/hooks/recall.js';

const msg = (kind?: string) => (kind === undefined ? { role: 'user' } : { role: 'user', source: { kind } });

describe('normalizeRecallSources', () => {
  it('缺省 / 空数组 / 全空白 → 回落 ["user"]', () => {
    expect([...normalizeRecallSources(undefined)]).toEqual(['user']);
    expect([...normalizeRecallSources([])]).toEqual(['user']);
    expect([...normalizeRecallSources(['  ', ''])]).toEqual(['user']);
    expect(DEFAULT_RECALL_SOURCES).toEqual(['user']);
  });

  it('trim + 去重 + 跳过非字符串', () => {
    expect([...normalizeRecallSources([' user ', 'user', 'dsh-superagent', 42 as unknown as string])]).toEqual([
      'user',
      'dsh-superagent',
    ]);
  });

  it('plugin:memory 被剔除;只剩它时回落 ["user"]', () => {
    expect([...normalizeRecallSources(['plugin:memory', 'dsh-superagent'])]).toEqual(['dsh-superagent']);
    expect([...normalizeRecallSources(['plugin:memory'])]).toEqual(['user']);
  });
});

describe('hasRecallTrigger', () => {
  const def = normalizeRecallSources(undefined);
  const withSa = normalizeRecallSources(['user', 'dsh-superagent']);

  it('缺省:只有 user 触发', () => {
    expect(hasRecallTrigger([msg('user')], def)).toBe(true);
    expect(hasRecallTrigger([msg('dsh-superagent')], def)).toBe(false);
    expect(hasRecallTrigger([msg('plugin:memory'), msg()], def)).toBe(false);
    expect(hasRecallTrigger([], def)).toBe(false);
  });

  it('追加 dsh-superagent 后其投递消息触发,user 照旧触发', () => {
    expect(hasRecallTrigger([msg('dsh-superagent')], withSa)).toBe(true);
    expect(hasRecallTrigger([msg('runtime-context'), msg('user')], withSa)).toBe(true);
    expect(hasRecallTrigger([msg('runtime-context')], withSa)).toBe(false);
  });

  it('形状异常不抛', () => {
    expect(hasRecallTrigger([null, undefined, 1, { source: { kind: 3 } }], withSa)).toBe(false);
  });
});

describe('schema', () => {
  it('recall.sources 缺省 ["user"],可覆盖', () => {
    expect(memorySchema({}).recall.sources).toEqual(['user']);
    expect(memorySchema({ recall: { sources: ['user', 'dsh-superagent'] } }).recall.sources).toEqual([
      'user',
      'dsh-superagent',
    ]);
  });
});
