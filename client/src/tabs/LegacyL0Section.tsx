/**
 * 旧冻结 L0 清理入口（显式维护动作）。
 * 只清 l0_conversations / l0_fts / l0_vec 三表并 VACUUM，不触碰 L1/L2/L3、图谱与外部同步表。
 * 先统计（只读）→ 干跑预览 → NModal 二次确认（服务端还要高权限模式）才真正执行。
 */
import { tr } from '../i18n.js';
import { useEffect, useState } from 'react';
import { NButton, NModal } from '../ui/primitives.js';
import type { RpcFn } from '../rpc.js';
import type { DshMemoryResponseMap } from '../../../src/contract.js';

type Stats = DshMemoryResponseMap['dsh-memory/legacy-l0-stats'];
type Retire = DshMemoryResponseMap['dsh-memory/legacy-l0-retire'];

export function LegacyL0Section(props: { rpc: RpcFn }) {
  const { rpc } = props;
  const [stats, setStats] = useState<Stats | null>(null);
  const [preview, setPreview] = useState<Retire | null>(null);
  const [result, setResult] = useState<Retire | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStats = () => {
    rpc('dsh-memory/legacy-l0-stats', {})
      .then((r) => {
        if (r && r.ok) setStats(r.value);
      })
      .catch(() => {});
  };
  useEffect(() => { loadStats(); }, []);

  const run = async (dryRun: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await rpc('dsh-memory/legacy-l0-retire', { dryRun });
      if (!r || !r.ok) {
        setError(r && !r.ok ? r.error?.message ?? tr('端点无响应') : tr('端点无响应'));
        return;
      }
      const v = r.value as Retire;
      if (dryRun) setPreview(v);
      else {
        setResult(v);
        setPreview(null);
        loadStats();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setConfirmOpen(false);
    }
  };

  const base = preview ?? result;
  const line = base
    ? base.dryRun
      ? tr('待清理 {p1} 条消息 · FTS {p2} 行 · 向量 {p3} 行；估算可回收 {p4} 字节（未删除任何东西）', {
          p1: base.conversations,
          p2: base.fts,
          p3: base.vec,
          p4: base.estimatedBytes,
        })
      : base.error
        ? tr('清理失败：{p1}', { p1: base.error })
        : tr('已清理旧 L0：回收 {p1} 字节（库 {p2} → {p3} 字节）', {
            p1: base.reclaimedBytes,
            p2: base.dbBytesBefore,
            p3: base.dbBytesAfter,
          })
    : stats
      ? tr('当前旧 L0：{p1} 条消息 · FTS {p2} 行 · 向量 {p3} 行', {
          p1: stats.conversations,
          p2: stats.fts,
          p3: stats.vec,
        })
      : tr('正在读取…');

  return (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>{tr('旧 L0 清理')}</div>
      <div style={{ fontSize: 12, color: 'var(--dsh-mem-text-3)', margin: '4px 0 8px' }}>
        {tr('清理旧冻结 L0 正文三表（l0_conversations / l0_fts / l0_vec），不触碰 L1/L2/L3、图谱与外部同步表。')}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <NButton disabled={busy} onClick={() => { void run(true); }}>
          {tr('清理预览（干跑）')}
        </NButton>
        <NButton
          disabled={busy || preview === null || preview.conversations + preview.fts + preview.vec === 0}
          onClick={() => setConfirmOpen(true)}
        >
          {tr('清理旧 L0')}
        </NButton>
      </div>
      <div style={{ fontSize: 12, color: error ? 'var(--dsh-mem-danger)' : 'var(--dsh-mem-text-3)', marginTop: 6 }}>
        {error !== null ? tr('失败：{p1}', { p1: error }) : line}
      </div>
      {confirmOpen ? (
        <NModal
          open={true}
          onClose={() => setConfirmOpen(false)}
          title={tr('确认清理旧 L0？')}
          footer={[
            <NButton key="cancel" onClick={() => setConfirmOpen(false)}>{tr('取消')}</NButton>,
            <NButton key="confirm" variant="primary" disabled={busy} onClick={() => { void run(false); }}>
              {tr('确认清理旧 L0')}
            </NButton>,
          ]}
        >
          <div>
            {tr('将清空旧冻结 L0 的三个正文表并 VACUUM 回收空间，不可恢复；L1/L2/L3 记忆、图谱与外部同步表不受影响。')}
          </div>
        </NModal>
      ) : null}
    </div>
  );
}
