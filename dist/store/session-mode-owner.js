/**
 * 取父会话 id。subject 可以是 agent（`agent.session.header`）或 session
 * （`session.header`）；字段缺失/非字符串一律 undefined。
 */
export function parentSessionOf(subject) {
    const s = subject;
    const raw = s?.session?.header?.parentSession ?? s?.header?.parentSession;
    return typeof raw === 'string' && raw !== '' ? raw : undefined;
}
export function resolveModeOwner(sessionId, subject, lookup) {
    if (lookup.hasEntry(sessionId))
        return sessionId;
    const seen = new Set([sessionId]);
    let cur = parentSessionOf(subject);
    while (cur !== undefined && !seen.has(cur)) {
        if (lookup.hasEntry(cur))
            return cur;
        seen.add(cur);
        cur = parentSessionOf(lookup.getAgent?.(cur));
    }
    return sessionId;
}
