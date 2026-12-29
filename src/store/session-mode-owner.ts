/**
 * 会话档位所有者解析（issue #97 抽出为共享 helper）。
 *
 * 自身有显式条目优先；否则沿 `session.header.parentSession` 上溯到首个显式祖先；
 * 缺 `agents` 服务/断链/成环回落自身（环用 Set 终止，fail-open）。
 * recall / tools / capture 三处共用本实现，避免语义漂移。
 */
export interface ModeOwnerLookup {
  /** 该会话是否有显式档位条目（区别于默认档回落）。 */
  hasEntry: (sessionId: string) => boolean;
  /** 按 id 取上游 agent（结构鸭子类型；缺失返回 undefined 即断链）。 */
  getAgent?: (sessionId: string) => unknown;
}

/**
 * 取父会话 id。subject 可以是 agent（`agent.session.header`）或 session
 * （`session.header`）；字段缺失/非字符串一律 undefined。
 */
export function parentSessionOf(subject: unknown): string | undefined {
  const s = subject as
    | {
        session?: { header?: { parentSession?: unknown } };
        header?: { parentSession?: unknown };
      }
    | undefined;
  const raw = s?.session?.header?.parentSession ?? s?.header?.parentSession;
  return typeof raw === 'string' && raw !== '' ? raw : undefined;
}

export function resolveModeOwner(
  sessionId: string,
  subject: unknown,
  lookup: ModeOwnerLookup,
): string {
  if (lookup.hasEntry(sessionId)) return sessionId;
  const seen = new Set<string>([sessionId]);
  let cur = parentSessionOf(subject);
  while (cur !== undefined && !seen.has(cur)) {
    if (lookup.hasEntry(cur)) return cur;
    seen.add(cur);
    cur = parentSessionOf(lookup.getAgent?.(cur));
  }
  return sessionId;
}
