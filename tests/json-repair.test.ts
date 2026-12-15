import { describe, expect, it } from 'vitest';
import { parseJsonTolerant, preprocessLLMJson, repairJson, salvageTopLevelElements } from '../src/util/json-repair.js';

describe('json-repair: 容错解析三级链', () => {
  it('strict 档零改动：合法 JSON 原样返回、notes 为空', () => {
    const r = parseJsonTolerant<{ a: number }>('{"a":1}');
    expect(r.level).toBe('strict');
    expect(r.value).toEqual({ a: 1 });
    expect(r.notes).toEqual([]);
  });

  it('repaired 档只动语法：尾逗号与串内换行被修好，字段值不变', () => {
    const r = parseJsonTolerant<{ a: number; t: string }>('{"a":1,"t":"第一行\n第二行",}');
    expect(r.level).toBe('repaired');
    expect(r.value).toEqual({ a: 1, t: '第一行\n第二行' });
    expect(r.notes.join(' ')).toContain('尾逗号');
  });

  it('preprocessLLMJson 剥掉围栏与前后散文，只留 JSON 主体', () => {
    expect(preprocessLLMJson('好的如下：\n```json\n[{"a":1}]\n```\n请查收'))
      .toBe('[{"a":1}]');
  });

  it('salvaged 档保住坏点之前的完整元素并记下丢弃数', () => {
    const salv = salvageTopLevelElements('[{"a":1},{"b":2},{"c":}]');
    expect(salv?.items).toEqual([{ a: 1 }, { b: 2 }]);
    expect(salv?.dropped).toBe(1);
    expect(salvageTopLevelElements('{"a":1}')).toBeNull();
  });

  it('repairJson 对截断的尾部补闭合括号与字符串，且带上可追溯的 note', () => {
    const braces = repairJson('{"a":[1,2');
    expect(braces?.out).toBe('{"a":[1,2]}');
    const str = repairJson('{"a":"未闭合');
    expect(str?.out).toBe('{"a":"未闭合"}');
    expect(str?.notes.join(' ')).toContain('未终止');
  });
});
