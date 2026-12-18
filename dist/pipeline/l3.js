import { callLLM, resolveLayerTokens } from '../llm.js';
import { buildPersonaPrompt } from '../prompts/persona.js';
import { detectMessageLanguage, isOutputLanguage, majorityOutputLanguage, } from '../language.js';
export async function runPersona(ctx, cfg, scenes, persona, state, logger, family, 
/** 任务8:触发本轮蒸馏的会话 id(可选,来自 runner 的 runTurn 作用域)。无值不传。 */
sessionId, 
/** 输出语言信号：本轮新记忆戳 / 会话粘住值。 */
options) {
    if (!cfg.l3.enabled)
        return { generated: false, reason: 'l3 disabled' };
    // ── 触发判定 ──
    const existingPersona = await persona.read();
    let reason;
    if (state.personaRequestedReason) {
        reason = `主动请求: ${state.personaRequestedReason}`;
    }
    else if (options?.force === true) {
        reason = '存量语言重蒸馏标脏: 按目标语言刷新画像';
    }
    else if (!state.hasPersona || !existingPersona) {
        reason = '冷启动/恢复:首次生成或画像缺失';
    }
    else if (state.memoriesSinceL3 >= cfg.l3.interval) {
        reason = `达到阈值: ${state.memoriesSinceL3} >= ${cfg.l3.interval}`;
    }
    else {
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
    if (options?.force === true && changed.length === 0)
        changed = all;
    if (changed.length === 0 && state.hasPersona) {
        logger.debug?.('[memory] L3 触发但无变化场景,跳过');
        return { generated: false, reason: 'no changed scenes' };
    }
    const changedContents = [];
    const changedRaw = [];
    for (const s of changed) {
        const content = await scenes.read(s.path);
        if (content) {
            changedContents.push(`### 场景: ${s.path}\n\`\`\`markdown\n${content}\n\`\`\``);
            changedRaw.push(content);
        }
    }
    // 语言优先级：显式 → 本轮新记忆/变化场景的语言信号多数 → sessionId 粘住 → zh。
    const explicit = cfg.language?.output;
    let lang;
    if (explicit !== 'auto' && isOutputLanguage(explicit)) {
        lang = explicit;
    }
    else if (isOutputLanguage(options?.forceLang)) {
        lang = options.forceLang;
    }
    else {
        const stamps = (options?.newMemories ?? []).map((m) => m.metadata?.dsh_output_lang);
        const sceneLangs = changedRaw.map((content) => detectMessageLanguage(content));
        // 新记忆戳是强信号；没有新记忆戳时才看变化场景的语言信号。
        const majority = majorityOutputLanguage(stamps) ?? majorityOutputLanguage(sceneLangs);
        const sticky = options?.sticky ??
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
    logger.info(`[memory] L3 画像蒸馏完成(family=${family},${reason}):${body.length} 字符,场景 ${changed.length}/${all.length} 个`);
    return { generated: true, reason };
}
/** 剥掉可能的 ```markdown 围栏。 */
function unwrapFence(text) {
    let s = text.trim();
    if (s.startsWith('```')) {
        s = s.replace(/^```[a-zA-Z]*\n?/, '').replace(/```$/, '').trim();
    }
    return s;
}
