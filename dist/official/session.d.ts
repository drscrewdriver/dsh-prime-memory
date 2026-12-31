export type OfficialSearchField = 'title' | 'prompt' | 'response' | 'thinking' | 'tool-call' | 'tool-result';
export interface OfficialSearchMatch {
    field: OfficialSearchField | string;
    seq: number | null;
    time: number;
    snippet: string;
}
export interface OfficialSessionSearchHit {
    sessionId: string;
    title?: string;
    match: OfficialSearchMatch;
}
export interface OfficialSessionSearchResult {
    items?: readonly OfficialSessionSearchHit[];
    hasMore?: boolean;
    complete?: boolean;
}
export interface OfficialSessionSearchWithinResult {
    sessionId?: string;
    items?: readonly OfficialSearchMatch[];
    hasMore?: boolean;
    complete?: boolean;
}
export interface OfficialSessionSearchLike {
    capabilities?(): {
        enabled?: boolean;
        indexedFields?: readonly string[];
        maxLimit?: number;
    };
    search?(query: {
        query: string;
        limit?: number;
    }, options?: {
        signal?: AbortSignal;
    }): Promise<OfficialSessionSearchResult>;
    searchSession?(query: {
        sessionId: string;
        query: string;
        limit?: number;
    }, options?: {
        signal?: AbortSignal;
    }): Promise<OfficialSessionSearchWithinResult>;
}
export interface OfficialSessionQueryLike {
    listSessions?(signal?: AbortSignal): Promise<unknown>;
    readSession?(sessionId: string): Promise<unknown>;
}
/** 官方检索命中 → 本网关统一的候选原料（已脱敏，rank 0 = 最强）。 */
export interface OfficialSearchHit {
    sessionId: string;
    seq: number;
    field: string;
    snippet: string;
    timeMs: number;
    rank: number;
}
/** `readSession` 原始事件提取出的对话行。 */
export interface OfficialSessionRow {
    seq: number;
    turn: number;
    step: number;
    kind: string;
    role: string;
    time: number;
    /** 已脱敏的模型可见文本。 */
    text: string;
}
export interface OfficialSessionSummary {
    id: string;
    createdAt: number;
}
export interface OfficialSessionCapabilities {
    search: boolean;
    read: boolean;
    list: boolean;
    indexedFields: readonly string[];
    maxLimit?: number;
    reason?: string;
}
export interface OfficialSessionGatewayOptions {
    getSearch?: () => OfficialSessionSearchLike | undefined;
    getQuery?: () => OfficialSessionQueryLike | undefined;
}
/** 官方 `SessionLogSnapshot`（或兼容 `{events:[...]}`）→ 脱敏对话行。 */
export declare function extractSessionRows(snapshot: unknown): OfficialSessionRow[];
export declare function getService(ctx: unknown, name: string): unknown;
export declare class OfficialSessionGateway {
    private readonly options;
    constructor(options?: OfficialSessionGatewayOptions);
    private searchService;
    private queryService;
    /** 能力检测：不抛，缺席/关闭/异常都落成 false + reason。 */
    capabilities(): OfficialSessionCapabilities;
    private mapCrossHits;
    /** 跨会话检索：官方每会话只给一个代表命中（最强 match）。 */
    search(query: string, limit: number): Promise<OfficialSearchHit[]>;
    /** 当前会话内多命中检索（`sessionSearch.searchSession`）。 */
    searchSession(sessionId: string, query: string, limit: number): Promise<OfficialSearchHit[]>;
    /** 读取并提取一个会话的脱敏对话行（只走官方 `sessionQuery.readSession`）。 */
    readSession(sessionId: string): Promise<OfficialSessionRow[]>;
    /** 枚举官方会话摘要（按 createdAt 升序，便于上下文链按发生顺序衔接）。 */
    listSessionSummaries(): Promise<OfficialSessionSummary[]>;
}
/** 生产构造：每次调用重新取服务（宿主服务可能晚于本插件就绪）。 */
export declare function createOfficialSessionGateway(ctx: unknown): OfficialSessionGateway;
