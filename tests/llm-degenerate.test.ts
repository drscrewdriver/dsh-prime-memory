/**
 * 退化护栏（R3）:蒸馏输出质量判据 + 一次性降级重试。
 *
 * 为什么这组断言必须存在：旧实现只把"空输出"当路由失败，**有内容但坍缩**会原样进
 * `JSON.parse` → 解析失败 → 整块蒸馏报废 → 同一批消息每轮重投（实测 memory.log:
 * `Unexpected token 'a', "ault\n\n\n..."`、满屏换行、单块 120288ms 空转）。
 *
 * 断言分两层：
 * 1. 判据是纯函数：单字/2 周期坍缩、满屏换行、截断 → 退化；正常中文与 JSON → 不误伤。
 * 2. 通道层：首轮退化 → 以 temperature 0 重发一次；仍退化 → 抛错（错误文本带判据数值）；
 *    重试成功写审计（措辞"退化重试后成功"，不静默）；换采样失败后才换路由。
 */
import { describe, expect, it } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { DegenerateOutputError, callLLM, describeDegenerate, isDegenerate } from '../src/llm.js';
import type { MemoryConfig } from '../src/config.js';
import type { MemoryLogger } from '../src/types.js';

/** 单字坍缩（p=1）。 */
const COLLAPSE_ONE_CHAR = '样'.repeat(40);
/** 2 周期坍缩（p=2）："`照样`" 这类词反复堆叠。 */
const COLLAPSE_TWO_CYCLE = '照样'.repeat(12);
/**
 * 满屏换行：真实 memory.log 里的 `ault\n\n\n...` 形态。尾部留一个词是刻意的：
 * 通道层返回前会 `.trim()`，纯尾随换行会被裁掉，只剩 "ault"（退化成 too-short）；
 * 真实故障里换行是夹在残片之间的。
 */
const NEWLINE_SOUP = 'ault' + '\n'.repeat(200) + 'tail';
/** 截断输出（模型被 maxTokens 掐断后的残片）。 */
const TRUNCATED = 'compro';
/** 正常中文段落。 */
const NORMAL_PARAGRAPH =
  '当温度设为 0 时，模型走贪心解码；这意味着同样的输入会得到同样的输出。蒸馏是结构化抽取任务，可复现性比多样性更重要。';
/** 正常 JSON 数组（L1 抽取的真实输出形态）。 */
const NORMAL_JSON =
  '[{"content":"张三在 2026-09-06 参加 GraphX 联调","type":"episodic","priority":60},' +
  '{"content":"李四复核了温度参数的默认值","type":"work_fact","priority":50}]';

describe('退化判据：纯函数', () => {
  it('G-1 单字坍缩 → true', () => {
    expect(isDegenerate(COLLAPSE_ONE_CHAR)).toBe(true);
    expect(describeDegenerate(COLLAPSE_ONE_CHAR).reason).toBe('repeat');
  });

  it('G-1b 2 周期坍缩（照样照样…）→ true（同 3-gram 并非相邻重复，只数 3-gram 会漏）', () => {
    expect(isDegenerate(COLLAPSE_TWO_CYCLE)).toBe(true);
    expect(describeDegenerate(COLLAPSE_TWO_CYCLE).reason).toBe('repeat');
  });

  it('G-2 满屏换行 → true', () => {
    expect(isDegenerate(NEWLINE_SOUP)).toBe(true);
    expect(describeDegenerate(NEWLINE_SOUP).reason).toBe('whitespace');
  });

  it('G-3 截断到 6 字符 → true', () => {
    expect(isDegenerate(TRUNCATED)).toBe(true);
    expect(describeDegenerate(TRUNCATED).reason).toBe('too-short');
  });

  it('G-4 正常中文段落 → false（不误伤）', () => {
    expect(isDegenerate(NORMAL_PARAGRAPH)).toBe(false);
  });

  it('G-5 正常 JSON 数组 → false', () => {
    expect(isDegenerate(NORMAL_JSON)).toBe(false);
  });

  it('格式性重复（Markdown 表格分隔行 / 长分隔线）→ false：只认内容坍缩，不认排版', () => {
    expect(isDegenerate('|---|'.repeat(8))).toBe(false);
    expect(isDegenerate('-'.repeat(40))).toBe(false);
    expect(isDegenerate('====='.repeat(8))).toBe(false);
  });
  it('最短合法 JSON（{} / []）不判退化：下游只要求可解析，不能误伤既有输出形态', () => {
    expect(isDegenerate('{}')).toBe(false);
    expect(isDegenerate('[]')).toBe(false);
    expect(isDegenerate('{"ok":true}')).toBe(false);
  });

  it('判据数值可读：detail 带阈值与实测值', () => {
    expect(describeDegenerate(COLLAPSE_ONE_CHAR).detail).toMatch(/周期 1 连续重复覆盖 \d+ 字符/);
    expect(describeDegenerate(NEWLINE_SOUP).detail).toMatch(/非空白占比 [\d.]+%/);
    expect(describeDegenerate(TRUNCATED).detail).toMatch(/有效字符 6/);
  });
});

// ── 通道层假宿主：每次 stream 消费下一个脚本，记录入参 ──
interface FakeHost {
  ctx: Context;
  args: Array<Record<string, unknown>>;
}

function fakeHost(texts: string[]): FakeHost {
  const args: Array<Record<string, unknown>> = [];
  let i = 0;
  const ctx = {
    llm: {
      async *stream(a: Record<string, unknown>) {
        args.push(a);
        const text = texts[Math.min(i, texts.length - 1)];
        i++;
        if (text === undefined) throw new Error('fake host: 脚本已耗尽');
        yield { type: 'block-end', block: { type: 'text', text } };
        yield { type: 'usage', usage: { outputTokens: 120, reasoningTokens: 0 } };
        yield { type: 'finish', reason: { kind: 'normal' } };
      },
    },
    get: () => undefined,
    effect: (fn: () => (() => void) | void) => {
      const d = fn();
      return typeof d === 'function' ? d : () => {};
    },
    on: () => () => {},
  } as unknown as Context;
  return { ctx, args };
}

function cfg(over: Partial<MemoryConfig['llm']> = {}): MemoryConfig {
  return {
    llm: {
      provider: 'p',
      model: 'm',
      mode: 'host',
      baseURL: '',
      apiKey: '',
      maxTokens: 65536,
      reasoningEffort: '',
      temperature: 0.3,
      maxInputChars: 100000,
      timeoutMs: 5000,
      ...over,
    },
  } as unknown as MemoryConfig;
}

function captureLogger(): { logger: MemoryLogger; warns: string[] } {
  const warns: string[] = [];
  return {
    warns,
    logger: { info: () => {}, warn: (m: string) => warns.push(m), error: (m: string) => warns.push(m) },
  };
}

describe('通道层：一次性降级重试', () => {
  it('G-6 首轮退化 → 以 temperature 0 重发一次，第二次成功则返回结果', async () => {
    const { ctx, args } = fakeHost([COLLAPSE_TWO_CYCLE, NORMAL_JSON]);
    const { logger, warns } = captureLogger();
    const out = await callLLM(ctx, cfg(), { system: 's', user: 'u', layer: 'extract', logger });
    expect(out).toBe(NORMAL_JSON);
    expect(args).toHaveLength(2);
    expect(args[0]!['temperature']).toBe(0.3);
    expect(args[1]!['temperature']).toBe(0);
    // G-8 重试成功必须留审计（措辞标"退化重试后成功"，不静默）
    expect(warns.some((w) => w.includes('退化重试后成功'))).toBe(true);
  });

  it('G-7 两轮都退化 → 抛错，错误文本含判据数值', async () => {
    const { ctx, args } = fakeHost([COLLAPSE_ONE_CHAR, NEWLINE_SOUP]);
    const { logger } = captureLogger();
    await expect(callLLM(ctx, cfg(), { system: 's', user: 'u', layer: 'extract', logger })).rejects.toBeInstanceOf(
      DegenerateOutputError,
    );
    expect(args).toHaveLength(2);
    // 抛出的错误带第二轮判据数值与首轮判据
    const err = await callLLM(fakeHost([COLLAPSE_ONE_CHAR, NEWLINE_SOUP]).ctx, cfg(), {
      system: 's',
      user: 'u',
      layer: 'extract',
      logger,
    }).catch((e: unknown) => e as Error);
    expect(err.message).toContain('退化');
    expect(err.message).toMatch(/非空白占比 [\d.]+%/);
    expect(err.message).toContain('首轮 repeat');
  });

  it('首轮已是 0 → 没有可换的采样，不重发，直接抛错', async () => {
    const { ctx, args } = fakeHost([COLLAPSE_ONE_CHAR]);
    const { logger, warns } = captureLogger();
    await expect(
      callLLM(ctx, cfg({ temperature: 0 }), { system: 's', user: 'u', layer: 'extract', logger }),
    ).rejects.toBeInstanceOf(DegenerateOutputError);
    expect(args).toHaveLength(1);
    expect(warns.some((w) => w.includes('无安全采样可换'))).toBe(true);
  });

  it('先同路由换采样，仍失败才换路由（回退链不被绕过）', async () => {
    const { ctx, args } = fakeHost([COLLAPSE_ONE_CHAR, COLLAPSE_TWO_CYCLE, NORMAL_JSON]);
    const { logger } = captureLogger();
    const out = await callLLM(
      ctx,
      cfg({ fallbacks: [{ provider: 'q', model: 'n' }] }),
      { system: 's', user: 'u', layer: 'extract', logger },
    );
    expect(out).toBe(NORMAL_JSON);
    expect(args.map((a) => a['provider'])).toEqual(['p', 'p', 'q']);
    expect(args[1]!['temperature']).toBe(0);
  });
});
