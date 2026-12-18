/**
 * L3 画像蒸馏:把变化场景交给 LLM,直接产出 persona-<family>.md 完整内容。
 * 触发条件(persona-trigger):L2 主动请求 / 冷启动 / 恢复 / 间隔阈值。
 */
import type { Context } from '@deepseek-ai/cordis';
import type { MemoryConfig } from '../config.js';
import { callLLM, resolveLayerTokens } from '../llm.js';
import { buildPersonaPrompt } from '../prompts/persona.js';
import {
  detectMessageLanguage,
  isOutputLanguage,
  majorityOutputLanguage,
  type OutputLanguage,
} from '../language.js';
import type { PersonaStore } from '../store/persona.js';
import type { SceneStore } from '../store/scenes.js';
import type { MemoryState } from '../store/state.js';
import type { MemoryFamily, MemoryLogger, MemoryRecord } from '../types.js';

export interface PersonaResult {
  generated: boolean;
  reason: string;
}

export interface PersonaRunOptions {
  /** 本轮新写入的 L1 记录（用它们的输出语言戳投票）。 */
  newMemories?: readonly MemoryRecord[];
  /** 会话粘住值；直接注入时优先于 outputLangOf。 */
  sticky?: OutputLanguage;
  /** 按 sessionId 读取会话粘住值。 */
  outputLangOf?: (sessionId: string) => OutputLanguage | undefined;
  /** 存量语言重蒸馏标脏：绕过阈值强制刷新画像。 */
  force?: boolean;
  /** 标脏携带的目标语言（优先于记录/场景投票，但显式配置语言仍最优先）。 */
  forceLang?: OutputLanguage;
}

export async function runPersona(
  ctx: Context,
  cfg: MemoryConfig,
  scenes: SceneStore,
  persona: PersonaStore,
  state: MemoryState,
  logger: MemoryLogger,
  family: MemoryFamily,
  /** 任务8:触发本轮蒸馏的会话 id(可选,来自 runner 的 runTurn 作用域)。无值不传。 */
  sessionId?: string,
  /** 输出语言信号：本轮新记忆戳 / 会话粘住值。 */
  options?: PersonaRunOptions,
): Promise<PersonaResult> {
  if (!cfg.l3.enabled) return { generated: false, reason: 'l3 disabled' };

  // ── 触发判定 ──
  const existingPersona = await persona.read();
  let reason: string;
  if (state.personaRequestedReason) {
    reason = `主动请求: ${state.personaRequestedReason}`;
  } else if (options?.force === true) {
    reason = '存量语言重蒸馏标脏: 按目标语言刷新画像';
  } else if (!state.hasPersona || !existingPersona) {
    reason = '冷启动/恢复:首次生成或画像缺失';
  } else if (state.memoriesSinceL3 >= cfg.l3.interval) {
    reason = `达到阈值: ${state.memoriesSinceL3} >= ${cfg.l3.interval}`;
  } else {
    logger.debug?.(`[memory] L3 未触发(自上次蒸馏以来 ${state.memoriesSinceL3}/${cfg.l3.interval} 条新记忆)`);
    return { generated: false, reason: 'no trigger' };
  }

  // ── 收集变化场景(自上次蒸馏以来 updated 变化 / 首次则全部) ──
  const all = await scenes.list();
  let changed = state.hasPersona
    ? all.filter((s) => {
        const t = Date.parse(s.updated);
        return !Number.isNaN(t) && t > state.lastL3At;
      })
    : all;
  if (options?.force === true && changed.length === 0) changed = all;

  if (changed.length === 0 && state.hasPersona) {
    logger.debug?.('[memory] L3 触发但无变化场景,跳过');
    return { generated: false, reason: 'no changed scenes' };
  }

  const changedContents: string[] = [];
  const changedRaw: string[] = [];
  for (const s of changed) {
    const content = await scenes.read(s.path);
    if (content) {
      changedContents.push(`### 场景: ${s.path}\n\`\`\`markdown\n${content}\n\`\`\``);
      changedRaw.push(content);
    }
  }

  // 语言优先级：显式 → 本轮新记忆/变化场景的语言信号多数 → sessionId 粘住 → zh。
  const explicit = cfg.language?.output;
  let lang: OutputLanguage;
  if (explicit !== 'auto' && isOutputLanguage(explicit)) {
    lang = explicit;
  } else if (isOutputLanguage(options?.forceLang)) {
    lang = options.forceLang;
  } else {
    const stamps = (options?.newMemories ?? []).map((m) => m.metadata?.dsh_output_lang);
    const sceneLangs = changedRaw.map((content) => detectMessageLanguage(content));
    // 新记忆戳是强信号；没有新记忆戳时才看变化场景的语言信号。
    const majority = majorityOutputLanguage(stamps) ?? majorityOutputLanguage(sceneLangs);
    const sticky =
      options?.sticky ??
      (sessionId !== undefined && sessionId !== '' ? options?.outputLangOf?.(sessionId) : undefined);
    lang = majority ?? (isOutputLanguage(sticky) ? sticky : 'zh');
  }

  const { systemPrompt, userPrompt } = buildPersonaPrompt({
    mode: existingPersona ? 'incremental' : 'first',
    family,
    currentTime: new Date().toISOString(),
    totalProcessed: state.totalExtracted,
    sceneCount: all.length,
    changedSceneCount: changed.length,
    changedScenesContent: changedContents.join('\n\n'),
    existingPersona,
    triggerInfo: reason,
    lang,
  });

  const raw = await callLLM(ctx, cfg, {
    system: systemPrompt,
    user: userPrompt,
    maxTokens: resolveLayerTokens(cfg, 'l3'),
    layer: 'l3',
    ...(sessionId !== undefined && sessionId !== '' ? { sessionId } : {}),
    logger,
  });
  const body = unwrapFence(raw);
  if (!body) {
    logger.error(`[memory] L3 输出为空,原始输出前 400 字符: ${raw.slice(0, 400)}`);
    throw new Error('L3 输出为空');
  }

  await persona.write(body);
  state.hasPersona = true;
  state.lastL3At = Date.now();
  state.memoriesSinceL3 = 0;
  state.personaRequestedReason = undefined;
  state.l3Dirty = false;

  logger.info(
    `[memory] L3 画像蒸馏完成(family=${family},${reason}):${body.length} 字符,场景 ${changed.length}/${all.length} 个`,
  );
  return { generated: true, reason };
}

/** 剥掉可能的 ```markdown 围栏。 */
function unwrapFence(text: string): string {
  let s = text.trim();
  if (s.startsWith('```')) {
    s = s.replace(/^```[a-zA-Z]*\n?/, '').replace(/```$/, '').trim();
  }
  return s;
}
