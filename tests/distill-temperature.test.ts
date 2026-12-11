/**
 * 蒸馏采样温度（distillTemperature）全链波及测试。
 *
 * 为什么这组断言必须存在：温度是"能不能出可解析 JSON"的生死线——退化端点上
 * 0.3 输出满屏重复坍缩文本、JSON 解析必失败，0 输出正常。这条链上有几个
 * 容易写错、且写错后**静默**的判据：
 *
 * 1. 静态默认必须是 0（旧值 0.3 就是故障源本身）；
 * 2. `0` 是合法温度，不能在任何一层被 truthiness 判据吃掉（`if (t)` / `t || 默认`）；
 * 3. 哨兵必须是 -1 而不是 0，否则"跟随配置"和"我要 0"无法区分；
 * 4. live 覆盖只在 >= 0 时注入，-1 必须原样回落静态值。
 */
import { describe, expect, it } from 'vitest';
import { effectiveCfg } from '../src/pipeline/runner.js';
import { resolveSettings } from '../src/settings.js';
import type { MemoryLiveSettings } from '../src/contract.js';
import type { MemoryConfig } from '../src/config.js';
import type { LiveSettingsHandle } from '../src/settings.js';

function liveHandle(over: Partial<MemoryLiveSettings> = {}): LiveSettingsHandle {
  const s = {
    enabled: true, capture: true, distill: true, recall: true,
    reasoningEffort: '', distillProvider: '', distillModel: '', distillChain: [],
    distillBudgets: { extract: 0, dedup: 0, l2: 0, l3: 0, graph: 0 }, distillMaxInputChars: 0,
    distillTemperature: -1,
    distillLayerChains: { l1: [], l2: [], l3: [] }, distillMode: '', directBaseURL: '', directApiKey: '',
    embedRemoteBaseURL: '', embedRemoteApiKey: '', embedRemoteModel: '', embedRemoteDimensions: 0, embedRemoteInputType: '', memoryMutate: false,
    ...over,
  } as MemoryLiveSettings;
  return { supported: true, get: () => s, update: async (patch) => { Object.assign(s, patch); } };
}

function cfgView(over: Partial<MemoryConfig['llm']> = {}): MemoryConfig {
  return {
    llm: {
      provider: '', model: '', mode: 'host', baseURL: '', apiKey: '',
      maxTokens: 65536, reasoningEffort: '', temperature: 0,
      maxInputChars: 200_000, timeoutMs: 120_000,
      ...over,
    },
  } as unknown as MemoryConfig;
}

describe('蒸馏温度：静态默认', () => {
  it('memorySchema 的 llm.temperature 默认为 0（不是 0.3）', async () => {
    const { memorySchema } = await import('../src/config.js');
    const parsed = memorySchema({}) as { llm: { temperature: number } };
    expect(parsed.llm.temperature).toBe(0);
  });

  it('live 节缺该键时读到 -1（跟随），不是 0', () => {
    expect(resolveSettings({}).distillTemperature).toBe(-1);
  });

  it('live 节写 0 时读回 0（0 不被当成"未设置"吃掉）', () => {
    expect(resolveSettings({ distillTemperature: 0 }).distillTemperature).toBe(0);
  });

  it('live 节写 0.3 时读回 0.3（小数不被 Math.floor 压平）', () => {
    expect(resolveSettings({ distillTemperature: 0.3 }).distillTemperature).toBe(0.3);
  });
});

describe('蒸馏温度：effectiveCfg 注入', () => {
  it('live = -1（跟随）时保留静态值', () => {
    const cfg = cfgView({ temperature: 0.7 });
    const eff = effectiveCfg(cfg, liveHandle({ distillTemperature: -1 }));
    expect(eff.llm.temperature).toBe(0.7);
  });

  it('live = 0 时注入 0（0 不被 truthiness 吃掉，这是本特性的核心断言）', () => {
    const cfg = cfgView({ temperature: 0.9 });
    const eff = effectiveCfg(cfg, liveHandle({ distillTemperature: 0 }));
    expect(eff.llm.temperature).toBe(0);
  });

  it('live = 0.3 时注入 0.3', () => {
    const eff = effectiveCfg(cfgView(), liveHandle({ distillTemperature: 0.3 }));
    expect(eff.llm.temperature).toBe(0.3);
  });

  it('live 未提供该键（老配置）时保留静态值', () => {
    const s = { enabled: true, capture: true, distill: true, recall: true } as MemoryLiveSettings;
    const eff = effectiveCfg(cfgView({ temperature: 0.5 }), { supported: true, get: () => s, update: async () => {} });
    expect(eff.llm.temperature).toBe(0.5);
  });

  it('只配温度（其余覆盖全空）也要走到注入分支', () => {
    // 回归面：effectiveCfg 的早退守卫若用 truthiness 判 tempOv，tempOv=0 会被
    // 当成"没配"而整个函数提前返回，温度覆盖被静默丢弃（静态 0.9 原样漏出去）。
    const eff = effectiveCfg(cfgView({ temperature: 0.9 }), liveHandle({ distillTemperature: 0 }));
    expect(eff.llm.temperature).toBe(0);
  });
});

describe('蒸馏温度：读侧归一', () => {
  it('接受 0 / 0.3 / 2 / -1 原值', () => {
    for (const v of [0, 0.3, 2, -1]) {
      expect(resolveSettings({ distillTemperature: v }).distillTemperature).toBe(v);
    }
  });

  it('非数值回落到 -1（跟随），不静默变成 0', () => {
    for (const v of [Number.NaN, 'x', null, undefined]) {
      expect(resolveSettings({ distillTemperature: v }).distillTemperature).toBe(-1);
    }
  });

  it('越界值钳到 [-1, 2]', () => {
    expect(resolveSettings({ distillTemperature: 5 }).distillTemperature).toBe(2);
    expect(resolveSettings({ distillTemperature: -9 }).distillTemperature).toBe(-1);
  });
});
