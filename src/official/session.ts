/**
 * 官方会话服务网关（0.4 线）。
 *
 * 纪律：
 * 1. 全文检索走 `ctx.sessionSearch`（跨会话 `search` 每会话一个代表命中；会话内
 *    `searchSession`），正文读取走 `ctx.sessionQuery.readSession`；不读会话文件、
 *    不依赖外部采集插件、不直读其他插件的库。
 * 2. 官方读面返回原文。本网关在出口统一过 `redactSecrets`——调用方拿到的
 *    snippet/row.text 都已是脱敏文本。
 * 3. 服务缺席/能力关闭不是故障：capabilities() 如实报 false，调用方据此整段省略。
 */
import { redactSecrets } from '../util/redact.js';

export type OfficialSearchField =
  | 'title'
  | 'prompt'
  | 'response'
  | 'thinking'
  | 'tool-call'
  | 'tool-result';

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
  capabilities?(): { enabled?: boolean; indexedFields?: readonly string[]; maxLimit?: number };
  search?(
    query: { query: string; limit?: number },
    options?: { signal?: AbortSignal },
  ): Promise<OfficialSessionSearchResult>;
  searchSession?(
    query: { sessionId: string; query: string; limit?: number },
    options?: { signal?: AbortSignal },
  ): Promise<OfficialSessionSearchWithinResult>;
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

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function modelTextBlocks(event: Record<string, unknown>): string[] {
  const data = record(event['data']);
  if (data === undefined) return [];
  const message = record(data['message']);
  const collect = (content: unknown): string[] => {
    if (typeof content === 'string') return content === '' ? [] : [content];
    if (!Array.isArray(content)) return [];
    const out: string[] = [];
    for (const block of content) {
      const b = record(block);
      const text = b?.['text'];
      if (typeof text === 'string' && text !== '') out.push(text);
    }
    return out;
  };
  const fromMessage = collect(message?.['content']);
  const fromData = collect(data['content']);
  if (fromMessage.length > 0 && fromData.length > 0) {
    return fromMessage.join('\n') === fromData.join('\n') ? fromMessage : [...fromMessage, ...fromData];
  }
  return fromMessage.length > 0 ? fromMessage : fromData;
}

function redactText(text: string): string {
  return redactSecrets(text).text;
}

function eventToRow(
  event: Record<string, unknown>,
  turn: number,
  step: number,
): OfficialSessionRow | undefined {
  const type = event['type'];
  if (type !== 'user/message' && type !== 'assistant/message') return undefined;
  const seq = finiteNumber(event['seq']);
  if (seq === undefined) return undefined;
  const text = modelTextBlocks(event).join('\n');
  if (text === '') return undefined;
  return {
    seq,
    turn,
    step,
    kind: type,
    role: type === 'user/message' ? 'user' : 'assistant',
    time: finiteNumber(event['time']) ?? 0,
    text: redactText(text),
  };
}

/** 官方 `SessionLogSnapshot`（或兼容 `{events:[...]}`）→ 脱敏对话行。 */
export function extractSessionRows(snapshot: unknown): OfficialSessionRow[] {
  const snap = record(snapshot);
  const events = snap?.['events'];
  if (!Array.isArray(events)) return [];
  const rows: OfficialSessionRow[] = [];
  let turn = 0;
  let step = 0;
  for (const raw of events) {
    const event = record(raw);
    if (event === undefined) continue;
    if (event['type'] === 'step/start') {
      const data = record(event['data']);
      const nextTurn = finiteNumber(data?.['turn']);
      const nextStep = finiteNumber(data?.['step']);
      if (nextTurn !== undefined) turn = nextTurn;
      if (nextStep !== undefined) step = nextStep;
      continue;
    }
    const row = eventToRow(event, turn, step);
    if (row !== undefined) rows.push(row);
  }
  return rows;
}

export function getService(ctx: unknown, name: string): unknown {
  if (typeof ctx !== 'object' || ctx === null) return undefined;
  const rec = ctx as Record<string, unknown>;
  try {
    const direct = rec[name];
    if (direct !== undefined && direct !== null) return direct;
  } catch {
    /* 未声明 inject 的属性读会抛：落到 ctx.get */
  }
  const get = rec['get'];
  if (typeof get === 'function') {
    try {
      return (get as (key: string) => unknown).call(ctx, name);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export class OfficialSessionGateway {
  constructor(private readonly options: OfficialSessionGatewayOptions = {}) {}

  private searchService(): OfficialSessionSearchLike | undefined {
    try {
      return this.options.getSearch?.();
    } catch {
      return undefined;
    }
  }

  private queryService(): OfficialSessionQueryLike | undefined {
    try {
      return this.options.getQuery?.();
    } catch {
      return undefined;
    }
  }

  /** 能力检测：不抛，缺席/关闭/异常都落成 false + reason。 */
  capabilities(): OfficialSessionCapabilities {
    const search = this.searchService();
    const query = this.queryService();
    let searchOk = false;
    let reason: string | undefined;
    let indexedFields: readonly string[] = [];
    let maxLimit: number | undefined;
    if (search === undefined) {
      reason = '宿主未提供 sessionSearch 服务';
    } else if (typeof search.search !== 'function' || typeof search.searchSession !== 'function') {
      reason = 'sessionSearch 服务缺少检索方法';
    } else {
      try {
        const caps = search.capabilities?.();
        searchOk = caps?.enabled === true;
        indexedFields = Array.isArray(caps?.indexedFields) ? caps.indexedFields : [];
        maxLimit = finiteNumber(caps?.maxLimit);
        if (!searchOk) reason = reason ?? 'sessionSearch 未启用';
      } catch {
        reason = 'sessionSearch 能力检测异常';
      }
    }
    const read = typeof query?.readSession === 'function';
    const list = typeof query?.listSessions === 'function';
    if (!read) reason = reason ?? '宿主未提供 sessionQuery.readSession';
    return {
      search: searchOk,
      read,
      list,
      indexedFields,
      ...(maxLimit === undefined ? {} : { maxLimit }),
      ...(reason === undefined ? {} : { reason }),
    };
  }

  private mapCrossHits(result: OfficialSessionSearchResult | undefined): OfficialSearchHit[] {
    const items = Array.isArray(result?.items) ? result.items : [];
    const hits: OfficialSearchHit[] = [];
    let rank = 0;
    for (const item of items) {
      const match = record(item?.match);
      const sessionId = typeof item?.sessionId === 'string' ? item.sessionId : '';
      if (sessionId === '' || match === undefined) continue;
      const seq = finiteNumber(match['seq']);
      if (seq === undefined) continue;
      const field = typeof match['field'] === 'string' ? match['field'] : '';
      const snippet = typeof match['snippet'] === 'string' ? match['snippet'] : '';
      const time = finiteNumber(match['time']) ?? 0;
      hits.push({
        sessionId,
        seq,
        field,
        snippet: redactText(snippet),
        timeMs: time,
        rank: rank++,
      });
    }
    return hits;
  }

  /** 跨会话检索：官方每会话只给一个代表命中（最强 match）。 */
  async search(query: string, limit: number): Promise<OfficialSearchHit[]> {
    const service = this.searchService();
    if (service === undefined || typeof service.search !== 'function') {
      throw new Error('官方 sessionSearch 检索不可用');
    }
    const size = Math.max(1, Math.floor(limit));
    const result = await service.search({ query, limit: size });
    return this.mapCrossHits(result);
  }

  /** 当前会话内多命中检索（`sessionSearch.searchSession`）。 */
  async searchSession(sessionId: string, query: string, limit: number): Promise<OfficialSearchHit[]> {
    const service = this.searchService();
    if (service === undefined || typeof service.searchSession !== 'function') {
      throw new Error('官方 sessionSearch 会话内检索不可用');
    }
    const size = Math.max(1, Math.floor(limit));
    const result = await service.searchSession({ sessionId, query, limit: size });
    const items = Array.isArray(result?.items) ? result.items : [];
    const hits: OfficialSearchHit[] = [];
    let rank = 0;
    for (const raw of items) {
      const match = record(raw);
      if (match === undefined) continue;
      const seq = finiteNumber(match['seq']);
      if (seq === undefined) continue;
      const field = typeof match['field'] === 'string' ? match['field'] : '';
      const snippet = typeof match['snippet'] === 'string' ? match['snippet'] : '';
      const time = finiteNumber(match['time']) ?? 0;
      hits.push({
        sessionId,
        seq,
        field,
        snippet: redactText(snippet),
        timeMs: time,
        rank: rank++,
      });
    }
    return hits;
  }

  /** 读取并提取一个会话的脱敏对话行（只走官方 `sessionQuery.readSession`）。 */
  async readSession(sessionId: string): Promise<OfficialSessionRow[]> {
    const service = this.queryService();
    if (service === undefined || typeof service.readSession !== 'function') {
      throw new Error('官方 sessionQuery.readSession 不可用');
    }
    const snapshot = await service.readSession(sessionId);
    return extractSessionRows(snapshot);
  }

  /** 枚举官方会话摘要（按 createdAt 升序，便于上下文链按发生顺序衔接）。 */
  async listSessionSummaries(): Promise<OfficialSessionSummary[]> {
    const service = this.queryService();
    if (service === undefined || typeof service.listSessions !== 'function') {
      throw new Error('官方 sessionQuery.listSessions 不可用');
    }
    const raw = await service.listSessions();
    const out: OfficialSessionSummary[] = [];
    if (!Array.isArray(raw)) return out;
    for (const item of raw) {
      const rec = record(item);
      if (rec === undefined) continue;
      const header = record(rec['header']);
      const id = typeof header?.['id'] === 'string' ? header['id'] : typeof rec['id'] === 'string' ? rec['id'] : '';
      if (id === '') continue;
      const createdAt = finiteNumber(header?.['createdAt']) ?? finiteNumber(rec['createdAt']) ?? 0;
      out.push({ id, createdAt });
    }
    out.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    return out;
  }
}

/** 生产构造：每次调用重新取服务（宿主服务可能晚于本插件就绪）。 */
export function createOfficialSessionGateway(ctx: unknown): OfficialSessionGateway {
  return new OfficialSessionGateway({
    getSearch: () => getService(ctx, 'sessionSearch') as OfficialSessionSearchLike | undefined,
    getQuery: () => getService(ctx, 'sessionQuery') as OfficialSessionQueryLike | undefined,
  });
}
