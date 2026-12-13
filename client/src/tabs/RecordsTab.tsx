/** Tab：L1 记忆浏览器（搜索/筛选/分页 + 展开详情 + 高权限**退场(软删)** + 已退场区恢复）。 */
import { tr } from '../i18n.js';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ListRecordsRequest, RetiredRecordView, UiRecord } from '../../../src/contract.js';
import { fmtTime, registerTypeCatalog, tagClass, typeCatalogIds, typeLabel } from '../format.js';
import { MarkdownBody } from '../ui/MarkdownBody.js';
import type { RpcFn } from '../rpc.js';
import { S } from '../styles.js';
import { NSel, type NSelOption } from '../ui/NSel.js';
import { NButton, NInput } from '../ui/primitives.js';

interface QueryConds {
  query: string;
  type: string;
  scene: string;
  halls: string[];
  /** Room 过滤(自生长 slug tag;空 = 不过滤)。 */
  tag: string;
  /** 孤儿记忆:只看没有任何 Room 绑定的记录(与 tag 互斥)。 */
  untagged: boolean;
  /** 退场筛查:''=全部(混排+徽标) / 'active'=仅活跃 / 'retired'=仅已退场。 */
  retired: '' | 'active' | 'retired';
}

/** 退场筛查 → 契约三态布尔('' 不传 = 全部)。 */
function retiredSelOf(r: '' | 'active' | 'retired'): boolean | undefined {
  if (r === 'active') return false;
  if (r === 'retired') return true;
  return undefined;
}

// 两族混合视图：筛选器选项来自服务端下发的词表目录（task_1.5，不再手抄类型串；
// 首屏未到/旧服务端时从已加载记录的 type 派生，照 wingCatalog 的既有降级范式）。

// Hall 属性通道筛选项(R8 单一事实源):随 list-records 首屏由服务端下发(8 角 + general 跨域),
// client 不再手抄词表。下发缺失(旧服务端)时降级为从已加载记录的 wing 值派生选项(只显示已有标签)。

/** records-delete 单次上限（契约：ids ≤200）。 */
const DELETE_LIMIT = 200;

export function RecordsTab(props: { rpc: RpcFn }) {
  const rpc = props.rpc;
  const limit = 50;

  const [items, setItems] = useState<UiRecord[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [sceneOptions, setSceneOptions] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // 勾选待删集合（批量删除用）；换页/搜索重置
  const [sel, setSel] = useState<Set<string>>(new Set());
  // 写删权限门（memoryMutate）：开启后模型获得写删工具、面板可删除记忆
  const [hiPriv, setHiPriv] = useState(false);
  const [hiPrivBusy, setHiPrivBusy] = useState(false);

  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [sceneFilter, setSceneFilter] = useState('');
  const [hallFilter, setHallFilter] = useState<string[]>([]);
  // Room 过滤(标签自生长分类):点分类 chip 即按该 tag 筛选记录
  const [tagFilter, setTagFilter] = useState('');
  // 孤儿记忆(无 Room 绑定)筛选:与 tagFilter 互斥
  const [untaggedOnly, setUntaggedOnly] = useState(false);
  const [orphanCount, setOrphanCount] = useState(0);
  // 退场筛查:''=全部(混排+徽标) / 'active'=仅活跃 / 'retired'=仅已退场
  const [retiredFilter, setRetiredFilter] = useState<'' | 'active' | 'retired'>('');
  // Wing 词表(服务端下发,R8);null = 未下发(降级:从已加载记录派生)
  const [wingCatalog, setHallCatalog] = useState<Array<{ id: string; label: string }> | null>(null);

  // 上一次实际生效的查询条件（「加载更多」按它续页）
  const [last, setLast] = useState<QueryConds>({ query: '', type: '', scene: '', halls: [], tag: '', untagged: false, retired: '' });

  // 请求序号：快速搜索/翻页时旧响应过期即弃，避免慢响应覆盖新结果
  const seqRef = useRef(0);

  const fetchPage = useCallback(
    (conds: QueryConds, offset: number, append: boolean) => {
      setLoading(true);
      setError(null);
      const token = ++seqRef.current;
      const payload: ListRecordsRequest = { limit, offset };
      if (conds.query) payload.query = conds.query;
      if (conds.type) payload.type = conds.type;
      if (conds.scene) payload.scene = conds.scene;
      if (conds.halls.length > 0) payload.halls = conds.halls;
      if (conds.tag) payload.tag = conds.tag;
      if (conds.untagged) payload.untagged = true;
      const retiredSel = retiredSelOf(conds.retired);
      if (retiredSel !== undefined) payload.retired = retiredSel;
      rpc('dsh-memory/list-records', payload)
        .then((r) => {
          if (token !== seqRef.current) return;
          setLoading(false);
          if (!r || !r.ok) {
            setError(r && r.error ? r.error.message : 'RPC error');
            return;
          }
          const v = r.value;
          setItems((prev) => (append ? prev.concat(v.items) : v.items));
          if (v.usageSummary) setUsageSummary(v.usageSummary);
          // 换页（非追加）时勾选集作废：列表内容已不是原来那批
          if (!append) setSel(new Set());
          setHasMore(!!v.hasMore);
          setTotal(v.total === undefined || v.total === null ? null : v.total);
          setTruncated(!!v.truncated);
          if (v.scenes) setSceneOptions(v.scenes);
          if (v.wingCatalog) setHallCatalog(v.wingCatalog);
          if (v.typeCatalog) registerTypeCatalog(v.typeCatalog);
        })
        .catch((e: unknown) => {
          if (token !== seqRef.current) return;
          setLoading(false);
          setError(String((e && (e as Error).message) || e));
        });
    },
    [rpc],
  );

  const search = () => {
    const conds = { query: query.trim(), type: typeFilter, scene: sceneFilter, halls: hallFilter, tag: tagFilter, untagged: untaggedOnly, retired: retiredFilter };
    setLast(conds);
    fetchPage(conds, 0, false);
  };

  /** 切换退场筛查(全部/仅活跃/仅退场)并立即重查第一页。 */
  const applyRetiredFilter = (next: '' | 'active' | 'retired') => {
    setRetiredFilter(next);
    const conds = { query: query.trim(), type: typeFilter, scene: sceneFilter, halls: hallFilter, tag: tagFilter, untagged: untaggedOnly, retired: next };
    setLast(conds);
    fetchPage(conds, 0, false);
  };

  // 孤儿计数(Room 标签/分类浏览已分离至 Hall 页;此处只留"无绑定"视图)
  const loadRooms = useCallback(() => {
    rpc('dsh-memory/rooms-get', {})
      .then((r) => {
        if (r && r.ok) setOrphanCount(r.value.orphanCount ?? 0);
      })
      .catch(() => {
        /* 端点不可用时静默,不影响列表主功能 */
      });
  }, [rpc]);

  useEffect(() => {
    fetchPage({ query: '', type: '', scene: '', halls: [], tag: '', untagged: false, retired: '' }, 0, false);
    loadRooms();
  }, [fetchPage, loadRooms]);

  // 读当前写删门状态（settings-get 的 key 均脱敏，memoryMutate 布尔原样）
  const loadHiPriv = useCallback(() => {
    rpc('dsh-memory/settings-get', {})
      .then((r) => {
        if (r && r.ok && r.value) setHiPriv(!!r.value.settings.memoryMutate);
      })
      .catch(() => {});
  }, [rpc]);
  useEffect(() => {
    loadHiPriv();
  }, [loadHiPriv]);

  const toggleHiPriv = () => {
    const next = !hiPriv;
    if (next && !window.confirm(tr("开启高权限模式：模型获得写入/删除记忆工具，记忆库可删除指定记忆。确定开启？"))) return;
    setHiPrivBusy(true);
    rpc('dsh-memory/settings-set', { memoryMutate: next })
      .then((r) => {
        if (r && r.ok) setHiPriv(next);
        else if (r) setError(r.error ? r.error.message : tr("切换高权限模式失败"));
        setHiPrivBusy(false);
        loadHiPriv();
      })
      .catch((e: unknown) => {
        setHiPrivBusy(false);
        setError(String((e && (e as Error).message) || e));
      });
  };

  const toggleSel = (id: string) => {
    setSel((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  /** 批量退场勾选记忆（records-delete = **软删**，ids 数组一次 ≤200）。
   *  写删门关闭时不动手：给提示引导先开高权限模式。 */
  const deleteSelected = () => {
    const ids = Array.from(sel);
    if (ids.length === 0) return;
    if (!hiPriv) {
      setError(tr("高权限模式未开启：请在右上「高权限：关」或概览页开关中开启后，再退场记忆。"));
      return;
    }
    if (ids.length > DELETE_LIMIT) {
      setError(tr("一次最多退场") + DELETE_LIMIT + tr("条（当前勾选") + ids.length + tr("条），请分批操作。"));
      return;
    }
    if (!window.confirm(tr("退场勾选的") + ids.length + tr("条记忆？ 它们会移出检索面（不再被召回），但记录仍保留 —— 可在下方「已退场」区恢复。"))) return;
    rpc('dsh-memory/records-delete', { ids })
      .then((r) => {
        if (r && r.ok) {
          setSel(new Set());
          if (expandedId && ids.indexOf(expandedId) >= 0) setExpandedId(null);
          // 去动态（用户裁决）：删除后不再自动重发上一条查询（删除后检索面短暂
          // 变慢，自动重查会让面板停在「加载中」且输入体验劣化）。列表只在表单
          // 提交（搜索/回车/清空快捷键/筛选钮/刷新）时变化，这里只做本地移除。
          const removed = (r.value as { deleted?: number } | undefined)?.deleted ?? ids.length;
          setItems((prev) => prev.filter((m) => !ids.includes(m.id)));
          setTotal((t) => (t === null ? null : Math.max(0, t - removed)));
          if (showRetired) loadRetired();
        } else if (r) setError(r.error ? r.error.message : tr("退场失败"));
      })
      .catch((e: unknown) => setError(String((e && (e as Error).message) || e)));
  };

  /** 单条退场（软删，可恢复；host 侧同样有 memoryMutate 门兜底）。 */
  const deleteRecord = (id: string) => {
    if (!window.confirm(tr("退场该条记忆？ 它会移出检索面（不再被召回），但记录仍保留 —— 可在下方「已退场」区恢复。"))) return;
    rpc('dsh-memory/records-delete', { ids: [id] })
      .then((r) => {
        if (r && r.ok) {
          setSel((prev) => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
          if (expandedId === id) setExpandedId(null);
          // 去动态：同批量删除，本地移除即可，不自动重发查询。
          setItems((prev) => prev.filter((m) => m.id !== id));
          setTotal((t) => (t === null ? null : Math.max(0, t - 1)));
          if (showRetired) loadRetired();
        } else if (r) setError(r.error ? r.error.message : tr("退场失败"));
      })
      .catch((e: unknown) => setError(String((e && (e as Error).message) || e)));
  };

  /** 已退场（软删）记录：可恢复。默认折叠，展开时才拉取——不让它拖慢正常浏览。 */
  const [retired, setRetired] = useState<RetiredRecordView[]>([]);
  const [retiredTotal, setRetiredTotal] = useState(0);
  const [showRetired, setShowRetired] = useState(false);
  const [retiredBusy, setRetiredBusy] = useState(false);

  const loadRetired = useCallback(() => {
    setRetiredBusy(true);
    rpc('dsh-memory/records-retired', { limit: 100, offset: 0 })
      .then((r) => {
        if (r && r.ok) {
          setRetired(r.value.items);
          setRetiredTotal(r.value.total);
        } else if (r) setError(r.error ? r.error.message : tr("已退场列表加载失败"));
      })
      .catch((e: unknown) => setError(String((e && (e as Error).message) || e)))
      .finally(() => setRetiredBusy(false));
  }, [rpc]);

  useEffect(() => {
    if (showRetired) loadRetired();
  }, [showRetired, loadRetired]);

  /** 恢复：送回检索面（向量不可用时仅回关键词检索，不视为失败）。 */
  const restoreRecords = (ids: string[]) => {
    if (ids.length === 0) return;
    setRetiredBusy(true);
    rpc('dsh-memory/records-restore', { ids })
      .then((r) => {
        if (r && r.ok) {
          loadRetired();
          // 去动态：不自动重发主列表查询；混排视图里可见的行就地翻回活跃态，
          // 全量刷新交给下一次表单提交（搜索/回车/刷新按钮）。
          const restored = new Set(ids);
          setItems((prev) =>
            prev.map((m) => (restored.has(m.id) ? { ...m, retired: false, retiredReason: undefined } : m)),
          );
        } else if (r) setError(r.error ? r.error.message : tr("恢复失败"));
      })
      .catch((e: unknown) => setError(String((e && (e as Error).message) || e)))
      .finally(() => setRetiredBusy(false));
  };

  const RETIRE_REASON_LABEL: Record<string, string> = {
    conflict: tr("裁决退场"),
    superseded: tr("被取代"),
    manual: tr("人工退场"),
    obsolete: tr("声明过时"),
    unknown: tr("已退场"),
  };

  const countText = total !== null ? tr("共") + total + tr("条") : items.length + tr("条") + (hasMore ? '+' : '');
  // 召回使用汇总(首屏响应附带;进 topN 才算 used)
  const [usageSummary, setUsageSummary] = useState<{ tracked: number; attempted: number; used: number; rate: number } | null>(null);
  const selCount = sel.size;

  return (
    <div>
      <div style={S.toolbar}>
        <NInput
          style={{ flex: 1, minWidth: 160 }}
          placeholder={tr("搜索记忆内容（BM25 关键词）…")}
          value={query}
          onChange={(e: { target: { value: string } }) => {
            setQuery(e.target.value);
          }}
          onKeyDown={(e: ReactKeyboardEvent) => {
            if (e.key === 'Enter') search();
            // 清空快捷键（用户裁决）：Esc / Ctrl+Backspace 清空关键词并回到全量列表。
            // 清空即一次空查询提交——列表仍只在表单提交动作时变化（去动态）。
            else if (e.key === 'Escape' || (e.key === 'Backspace' && (e.ctrlKey || e.metaKey))) {
              if (query.length > 0) {
                e.preventDefault();
                setQuery('');
                const conds = { query: '', type: typeFilter, scene: sceneFilter, halls: hallFilter, tag: tagFilter, untagged: untaggedOnly, retired: retiredFilter };
                setLast(conds);
                fetchPage(conds, 0, false);
              }
            }
          }}
        />
        <NSel
          style={{ maxWidth: 200 }}
          options={([{ id: '', label: tr("全部类型") }] as NSelOption[]).concat(
            (typeCatalogIds().length > 0 ? typeCatalogIds() : [...new Set(items.map((m) => m.type))]).map((t) => {
              return { id: t, label: typeLabel(t) };
            }),
          )}
          value={typeFilter}
          onChange={setTypeFilter}
        />
        <NSel
          style={{ maxWidth: 220 }}
          options={([{ id: '', label: tr("全部情境") }] as NSelOption[]).concat(
            sceneOptions.map((s) => {
              return { id: s, label: s.length > 24 ? s.slice(0, 24) + '…' : s };
            }),
          )}
          value={sceneFilter}
          onChange={setSceneFilter}
        />
        <WingMultiSelect
          options={
            wingCatalog ??
            Array.from(new Set(items.map((m) => m.hall).filter((h): h is string => !!h))).map((id) => ({ id, label: id }))
          }
          selected={hallFilter}
          onChange={setHallFilter}
        />
        <NButton onClick={search}>{tr("搜索")}</NButton>
        <NButton
          style={{
            color: hiPriv ? 'var(--dsh-mem-danger)' : undefined,
            border: hiPriv ? '1px solid var(--dsh-mem-danger)' : undefined,
          }}
          disabled={hiPrivBusy}
          title={hiPriv ? tr("关闭高权限模式（收回模型写删工具与删除权限）") : tr("开启高权限模式以写删记忆")}
          onClick={toggleHiPriv}
        >
          {hiPriv ? tr("高权限：开") : tr("高权限：关")}
        </NButton>
      </div>
      {/* ── 孤儿筛选(Room 标签/分类管理已分离至 Hall 页) ── */}
      <div style={{ marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="button"
          title={untaggedOnly ? tr("取消孤儿筛选") : tr("只看没有任何 Room 绑定的记忆")}
          onClick={() => {
            const next = !untaggedOnly;
            setUntaggedOnly(next);
            if (next) setTagFilter('');
            // issue #64:chip 上的 N 是 `orphanCount` = **活跃**孤儿数(`untaggedL1Count()`),
            // 而列表缺省「全部」会把退场孤儿也算进来 → 点开后 total 与 chip 对不上。
            // 点开即切「仅活跃」,让 N = 列表 total 当场成立。
            const retiredNext = next ? 'active' : retiredFilter;
            if (next) setRetiredFilter('active');
            const conds = { query: query.trim(), type: typeFilter, scene: sceneFilter, halls: hallFilter, tag: next ? '' : tagFilter, untagged: next, retired: retiredNext };
            setLast(conds);
            fetchPage(conds, 0, false);
          }}
          style={{
            cursor: 'pointer', fontSize: 12, padding: '2px 8px', borderRadius: 999,
            border: untaggedOnly ? '1px solid var(--dsh-mem-accent)' : '1px solid var(--dsh-mem-border)',
            background: untaggedOnly ? 'var(--dsh-mem-bg-inset)' : 'transparent',
            color: untaggedOnly ? 'var(--dsh-mem-accent)' : 'var(--dsh-mem-text-2)',
          }}
        >
          {tr("无绑定 ·") + orphanCount}
        </button>
        {(tagFilter || untaggedOnly) && (
          <span style={S.muted}>
            {tr("筛选中:")}{untaggedOnly ? tr("无绑定") : tagFilter}
            <button
              type="button"
              title={tr("清除 Room/孤儿筛选")}
              onClick={() => {
                setTagFilter('');
                setUntaggedOnly(false);
                const conds = { query: query.trim(), type: typeFilter, scene: sceneFilter, halls: hallFilter, tag: '', untagged: false, retired: retiredFilter };
                setLast(conds);
                fetchPage(conds, 0, false);
              }}
              style={{ cursor: 'pointer', marginLeft: 6, background: 'transparent', border: 'none', color: 'var(--dsh-mem-accent)', fontSize: 12 }}
            >
              {tr("×清除")} </button>
          </span>
        )}
        <button
          type="button"
          title={tr("导出无 Room 绑定的孤儿清单 CSV(含候选)")}
          onClick={() => {
            rpc('dsh-memory/rooms-export', { kind: 'orphans' })
              .then((r) => {
                if (!r || !r.ok || !r.value?.csv) return;
                const blob = new Blob([r.value.csv as string], { type: 'text/csv;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'dsh-memory-room-orphans.csv';
                a.click();
                URL.revokeObjectURL(url);
              })
              .catch(() => undefined);
          }}
          style={{
            cursor: 'pointer', fontSize: 12, padding: '2px 8px', borderRadius: 6,
            border: '1px solid var(--dsh-mem-border)', background: 'transparent',
            color: 'var(--dsh-mem-text-2)',
          }}
        >
          {tr("导出孤儿")} </button>
        <span style={S.muted}>{tr("Room 标签/分类管理:见「Hall」「Room」标签页。")}</span>
      </div>
      <div style={{ ...S.flexRow, marginBottom: 10 }}>
        <span style={S.muted}>{loading ? tr("加载中…") : countText}</span>
        {usageSummary ? (
          <span style={S.muted} title={tr("老化权重效果口径:参与召回尝试的记忆中,进 topN(被注入上下文)的比例")}>{tr("召回使用") + usageSummary.used + '/' + usageSummary.attempted + '(' + usageSummary.rate + '%)'}</span>
        ) : null}
        {/* 退场筛查:三态分开看——软删记录不隐藏(可恢复),但混排时可一键分流 */}
        <span style={S.muted}>{tr("退场筛查")}</span>
        {([['', tr("全部")], ['active', tr("仅活跃")], ['retired', tr("仅退场")]] as const).map(([val, label]) => {
          const on = retiredFilter === val;
          return (
            <button
              key={val}
              type="button"
              title={
                val === ''
                  ? tr("活跃与已退场混排（已退场的带徽标）")
                  : val === 'active'
                    ? tr("只看未退场的记忆")
                    : tr("只看已退场（软删）的记忆，可在此恢复")
              }
              onClick={() => applyRetiredFilter(val)}
              style={{
                cursor: 'pointer',
                fontSize: 12,
                padding: '2px 10px',
                borderRadius: 999,
                border: on ? '1px solid var(--dsh-mem-accent)' : '1px solid var(--dsh-mem-border)',
                background: on ? 'var(--dsh-mem-bg-inset)' : 'transparent',
                color: on ? 'var(--dsh-mem-accent)' : 'var(--dsh-mem-text-2)',
              }}
            >
              {label}
            </button>
          );
        })}
        {/* 批量删除：勾选后成组调 records-delete；写删门关闭时点击给提示 */}
        <NButton
          style={selCount > 0 ? { color: 'var(--dsh-mem-danger)' } : undefined}
          disabled={selCount === 0}
          title={hiPriv ? tr("删除勾选的记忆（一次最多") + DELETE_LIMIT + tr("条）") : tr("高权限模式未开启，删除不可用")}
          onClick={deleteSelected}
        >
          {tr("删除选中") + (selCount > 0 ? '（' + selCount + '）' : '')}
        </NButton>
        {selCount > 0 ? (
          <NButton
            onClick={() => {
              setSel(new Set());
            }}
          >
            {tr("清空选择")} </NButton>
        ) : null}
        <div style={S.grow} />
        <NButton
          onClick={() => {
            fetchPage(last, 0, false);
            loadRooms();
          }}
        >
          {tr("刷新")} </NButton>
      </div>
      {!hiPriv ? <div style={S.hint}>{tr("提示：删除记忆需先开启高权限模式（右上开关或概览页「高权限模式」），关闭时删除按钮不可用。")}</div> : null}
      {error ? <div style={S.error}>{error}</div> : null}
      {truncated ? (
        <div style={S.hint}>{tr("搜索分页已达检索上限（200 条），更早的结果未显示。请用更精确的关键词或类型/情境过滤。")}</div>
      ) : null}
      {items.length === 0 && !loading && !error ? (
        <p style={S.intro}>{tr("暂无记忆。对话几轮后，蒸馏管线会自动抽取记忆。")}</p>
      ) : (
        items.map((m) => {
          const open = expandedId === m.id;
          const checked = sel.has(m.id);
          return (
            <div
              key={m.id}
              className="dsh-mem-card dsh-mem-card-hover"
              style={{ ...S.card, cursor: 'pointer', ...(checked ? { borderLeft: '3px solid var(--dsh-mem-danger)' } : null), ...(m.retired ? { opacity: 0.62 } : null) }}
              onClick={() => {
                setExpandedId(open ? null : m.id);
              }}
            >
              <div style={S.cardHead}>
                {/* 勾选框（阻止冒泡：点勾选不触发展开/收起） */}
                <input
                  type="checkbox"
                  checked={checked}
                  style={{ margin: 0, cursor: 'pointer', flexShrink: 0 }}
                  title={tr("勾选以批量删除")}
                  onClick={(e: { stopPropagation(): void }) => {
                    e.stopPropagation();
                  }}
                  onChange={() => {
                    toggleSel(m.id);
                  }}
                />
                <span className={tagClass(m.type)}>{typeLabel(m.type)}</span>
                {m.hall ? (
                  <span className="dsh-mem-tag dsh-mem-tag-work-fact">
                    {"Wing · " + (wingCatalog?.find((h) => h.id === m.hall)?.label || m.hall)}
                  </span>
                ) : null}
                {m.retired ? (
                  <span
                    title={tr("该记忆已退场（软删）：移出检索面但仍可恢复，并未真正删除")}
                    style={{
                      fontSize: 11,
                      padding: '1px 6px',
                      borderRadius: 999,
                      border: '1px solid var(--dsh-mem-danger)',
                      color: 'var(--dsh-mem-danger)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tr("已退场") + (m.retiredReason ? ' · ' + tr(RETIRE_REASON_LABEL[m.retiredReason] || m.retiredReason) : '')}
                  </span>
                ) : null}
                <span style={S.muted}>{tr("优先级") + m.priority}</span>
                {m.maturity ? (
                  <span
                    title={tr("成熟度（优先级 + 被用次数 + 新鲜度合成）：") + m.maturity}
                    style={{
                      fontSize: 11,
                      padding: '1px 6px',
                      borderRadius: 999,
                      whiteSpace: 'nowrap',
                      border: '1px solid var(--dsh-mem-border)',
                      color: 'var(--dsh-mem-text-2)',
                    }}
                  >
                    {m.maturity === 'high' ? tr("成熟·高") : m.maturity === 'mid' ? tr("成熟·中") : tr("成熟·低")}
                  </span>
                ) : null}
                {m.agingWeight != null ? (
                  <span
                    style={{
                      fontSize: 11, padding: '1px 6px', borderRadius: 999, whiteSpace: 'nowrap',
                      border: '1px solid ' + (m.agingWeight <= 0.6 ? 'var(--dsh-mem-danger)' : 'var(--dsh-mem-border)'),
                      color: m.agingWeight <= 0.6 ? 'var(--dsh-mem-danger)' : 'var(--dsh-mem-text-2)',
                    }}
                    title={tr("老化权重") + Math.round(m.agingWeight * 100) + tr("%(读路径衰减系数 max(0.5, 0.5^(Δ天/半衰期)));越低越老")}
                  >
                    {tr("老化") + Math.round(m.agingWeight * 100) + '%'}
                  </span>
                ) : null}
                {m.usage ? (
                  <span
                    style={S.muted}
                    title={tr("召回使用") + m.usage.used + '/' + m.usage.attempts + tr("(进 topN 才算 used)")
                      + (m.usage.lastUsedAt ? tr(";最近使用") + fmtTime(new Date(m.usage.lastUsedAt).toISOString()) : '')
                      + (m.usage.lastAttemptAt ? tr(";最近尝试") + fmtTime(new Date(m.usage.lastAttemptAt).toISOString()) : '')}
                  >
                    {tr("用") + m.usage.used + '/' + m.usage.attempts}
                  </span>
                ) : null}
                {/* 名称（md 投射相）：投射文件名取它；缺省 = 还没名字（投射回落 mem-<id8>）。
                    放在卡头是为了核对“这条记忆对应哪个投射文件”，不是额外的存储字段。 */}
                <span
                  title={m.name && m.name.length > 0
                    ? tr("名称（名称蒸馏产物；投射文件的命名取它）：") + m.name
                    : tr("尚未命名（名称蒸馏未产出）；投射回落 mem-") + m.id.slice(-8)}
                  style={{
                    fontSize: 11,
                    padding: '1px 6px',
                    borderRadius: 999,
                    whiteSpace: 'nowrap',
                    maxWidth: 220,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    border: '1px solid ' + (m.name && m.name.length > 0 ? 'var(--dsh-mem-border)' : 'var(--dsh-mem-danger)'),
                    color: m.name && m.name.length > 0 ? 'var(--dsh-mem-text-2)' : 'var(--dsh-mem-danger)',
                  }}
                >
                  {tr("名称") + (m.name && m.name.length > 0 ? m.name : tr("未命名"))}
                </span>
                {/* 作用范围（§E）：用户默认 = global（任何工作区可见）；工作区 = 仅归属工作区可见。 */}
                <span
                  title={m.scope === 'workspace'
                    ? tr("作用范围：指定工作区（仅归属工作区可见）") + (m.workspaceId ? '：' + m.workspaceId : '')
                    : tr("作用范围：用户默认（global，任何工作区可见）")}
                  style={{
                    fontSize: 11,
                    padding: '1px 6px',
                    borderRadius: 999,
                    whiteSpace: 'nowrap',
                    border: '1px solid var(--dsh-mem-border)',
                    color: 'var(--dsh-mem-text-2)',
                  }}
                >
                  {m.scope === 'workspace' ? tr("工作区") : tr("用户默认")}
                </span>
                {m.score !== null && m.score !== undefined ? (
                  <span style={S.muted}>{tr("相关度") + Number(m.score).toFixed(2)}</span>
                ) : null}
                <div style={S.grow} />
                <span style={S.muted}>{fmtTime(m.updatedAt)}</span>
                {m.retired ? (
                  <NButton
                    style={{ padding: '0 7px', minWidth: 26, height: 26, fontSize: 12, color: 'var(--dsh-mem-accent)' }}
                    title={tr("恢复该记忆到检索面（可撤销退场）")}
                    onClick={(e: { stopPropagation(): void }) => {
                      e.stopPropagation();
                      restoreRecords([m.id]);
                    }}
                  >
                    {tr("恢复")} </NButton>
                ) : hiPriv ? (
                  <NButton
                    style={{ padding: '0 7px', minWidth: 26, height: 26, fontSize: 12, color: 'var(--dsh-mem-danger)' }}
                    title={tr("删除该记忆（高权限）")}
                    onClick={(e: { stopPropagation(): void }) => {
                      e.stopPropagation();
                      deleteRecord(m.id);
                    }}
                  >
                    ✕
                  </NButton>
                ) : null}
              </div>
              <div style={S.content}><MarkdownBody text={m.content} /></div>
              {open ? (
                <div style={S.detail}>
                  {'id: ' +
                    m.id +
                    '\n' +
                    tr("名称:") +
                    (m.name && m.name.length > 0 ? m.name : tr("（未命名，投射回落 mem-") + m.id.slice(-8) + '）') +
                    '\n' +
                    tr("情境:") +
                    (m.scene || '-') +
                    '\n' +
                    // 关键词：预留的检索轴（待关键词蒸馏上线）。当前无产出方 ⇒ 通常为空；
                    // “空白字段”本身就是如实陈述，所以照显示，不做隐藏。
                    tr("关键词:") +
                    (m.keywords && m.keywords.length > 0 ? m.keywords.join('，') : tr("（暂无 · 预留检索轴）")) +
                    '\n' +
                    tr("作用范围:") +
                    (m.scope === 'workspace'
                      ? tr("指定工作区") + (m.workspaceId ? '：' + m.workspaceId : tr("（未记录路径）"))
                      : tr("用户默认（global，任何工作区可见）")) +
                    '\n' +
                    tr("版本: v") +
                    m.version +
                    tr("（去重合并次数") +
                    m.version +
                    '）\n' +
                    tr("创建:") +
                    fmtTime(m.createdAt) +
                    '\n' +
                    tr("活跃时间:") +
                    (m.timestamps && m.timestamps.length > 0 ? m.timestamps.map(fmtTime).join(' → ') : '-') +
                    '\n' +
                    (m.sourceAnchors && m.sourceAnchors.length > 0
                      ? tr("来源锚点:") + m.sourceAnchors.join(', ')
                      : tr("来源锚点: -"))}
                </div>
              ) : null}
            </div>
          );
        })
      )}
      {/* 已退场（软删）区：与活动记忆**分开呈现**——"退场了"与"根本没这条"必须能分辨 */}
      <div style={{ ...S.flexRow, marginTop: 12 }}>
        <NButton onClick={() => setShowRetired((v) => !v)}>
          {(showRetired ? tr("收起") : tr("展开")) + tr("「已退场」（可恢复）")}
        </NButton>
        {showRetired && retiredBusy ? <span style={S.muted}>{tr("加载中…")}</span> : null}
        {showRetired && !retiredBusy && retiredTotal > 0 ? (
          <span style={S.muted}>{tr("共") + retiredTotal + tr("条可恢复")}</span>
        ) : null}
      </div>
      {showRetired ? (
        <div style={{ marginTop: 8 }}>
          {retired.length === 0 ? (
            <p style={S.hint}>{retiredBusy ? ' ' : tr("没有已退场的记忆。")}</p>
          ) : (
            <div>
              {retired.map((m) => (
                <div key={m.id} className="dsh-mem-card" style={S.card}>
                  <div style={S.cardHead}>
                    <span style={S.muted}>{tr(RETIRE_REASON_LABEL[m.retiredReason] || m.retiredReason)}</span>
                    {m.verdict ? <span style={S.muted}>{tr("结论") + m.verdict}</span> : null}
                    <div style={S.grow} />
                    <span style={S.muted}>{fmtTime(m.retiredAt)}</span>
                    <NButton disabled={retiredBusy} title={tr("恢复到检索面")} onClick={() => restoreRecords([m.id])}>
                      {tr("恢复")} </NButton>
                  </div>
                  <div style={S.content}><MarkdownBody text={m.content} /></div>
                </div>
              ))}
              {retiredTotal > retired.length ? (
                <p style={S.hint}>{tr("共") + retiredTotal + tr("条，此处显示") + retired.length + tr("条")}</p>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
      {hasMore ? (
        <div style={S.flexRow}>
          <div style={S.grow} />
          <NButton
            disabled={loading}
            onClick={() => {
              if (!loading) fetchPage(last, items.length, true);
            }}
          >
            {loading ? tr("加载中…") : tr("加载更多")}
          </NButton>
        </div>
      ) : null}
      {/* 外部存档节（N8）：导出/对账两个真动作 + 一枚标着“待 P2”的同步位。 */}
      {/* 外部存档节已拉到概览页（ArchiveSection）：与重建/反刍同属运维动作。 */}
    </div>
  );
}


/** Hall 筛选多选下拉（R13 查询侧多选；选项 = 服务端下发的词表，缺失时降级为已有标签）。
 *  触发钮沿用 .dsh-mem-select 观感；面板复用 .dsh-mem-pop 材质，行内勾选即时切换。 */
function WingMultiSelect(props: {
  options: Array<{ id: string; label: string }>;
  selected: string[];
  onChange(next: string[]): void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const labelOf = (id: string) => props.options.find((o) => o.id === id)?.label ?? id;
  const summary =
    props.selected.length === 0
      ? tr("全部 Wing")
      : props.selected.length <= 2
        ? props.selected.map(labelOf).join(' + ')
        : tr("{p1} 等 {p2} 域", { p1: labelOf(props.selected[0]!), p2: props.selected.length });
  const toggle = (id: string) => {
    props.onChange(props.selected.includes(id) ? props.selected.filter((x) => x !== id) : [...props.selected, id]);
  };
  return (
    <div ref={wrapRef} style={{ position: 'relative', maxWidth: 150 }}>
      <button
        type="button"
        className="dsh-mem-select"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="dsh-mem-select-label" title={summary}>
          {summary}
        </span>
        <span className={'dsh-mem-sel-chev' + (open ? ' dsh-mem-sel-chev-open' : '')} />
      </button>
      {open ? (
        <div className="dsh-mem-pop" role="listbox" style={{ left: 0, right: 'auto', minWidth: 150 }}>
          {props.options.length === 0 ? <div className="dsh-mem-pop-empty">{tr("暂无可筛 Hall")}</div> : null}
          {props.options.map((o) => {
            const active = props.selected.includes(o.id);
            return (
              <button key={o.id} type="button" className="dsh-mem-pop-opt" onClick={() => toggle(o.id)} aria-selected={active}>
                <span className="dsh-mem-pop-check">{active ? '✓' : ''}</span>
                <span className="dsh-mem-pop-label">{o.label}</span>
              </button>
            );
          })}
          {props.selected.length > 0 ? (
            <button type="button" className="dsh-mem-pop-opt" onClick={() => props.onChange([])}>
              <span className="dsh-mem-pop-check" />
              <span className="dsh-mem-pop-label">{tr("清除筛选")}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
