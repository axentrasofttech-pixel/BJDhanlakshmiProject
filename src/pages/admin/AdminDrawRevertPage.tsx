import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, RefreshCw, RotateCcw, X } from 'lucide-react';
import { levelLabel } from '../../utils/levelLabels';
import { useDrawsLocked, isDrawsLockedResponse } from '../../hooks/useDrawsLocked';

/**
 * Draw Revert page: one button per level ("Revert ALL <level> draws"). Each button reverts only its own
 * level, across every Diamond (Diamond = the 116-prize draw and the Thar). The revert itself is the
 * existing campaign-wide level reset (operationType LEVEL_RESET_ALL: winners -> revert history, batch
 * REVERTED, prize stock restored, audit log, under the global draw lock). Super admin only; the server
 * refuses it unless DRAW_BULK_RESET_ENABLED=true, and then the buttons are shown disabled.
 * DRAW LOCK (system_settings.draws_locked, DB-only): while locked the server answers 423 and this page
 * shows a banner and disables every Revert button.
 */

type DrawLevel = 'BSM' | 'ASM' | 'RSM' | 'ZSM';

const LEVELS: DrawLevel[] = ['BSM', 'ASM', 'RSM', 'ZSM'];

interface LevelButton {
  drawLevel: DrawLevel;
  confirmPhrase: string;
  batchesToRevert: number;
  winnersToRevert?: number;
}

const getAdminToken = () =>
  sessionStorage.getItem('admin_token') ||
  localStorage.getItem('admin_token') ||
  localStorage.getItem('token') ||
  localStorage.getItem('adminToken') ||
  '';

const fmt = (n: number) => Number(n || 0).toLocaleString('en-IN');
const plural = (n: number, one: string, many: string) => `${fmt(n)} ${n === 1 ? one : many}`;

/** Reason stored in the audit log for a revert started from this page. */
export const revertReasonFor = (level: DrawLevel) => `Revert ALL ${levelLabel(level)} from admin page`;

export function AdminDrawRevertPage() {
  const [buttons, setButtons] = useState<LevelButton[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [forbidden, setForbidden] = useState(false);
  const [confirmLevel, setConfirmLevel] = useState<DrawLevel | null>(null);
  const [executing, setExecuting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const { drawsLocked, refreshDrawsLocked } = useDrawsLocked();

  const authHeaders = useCallback((): Record<string, string> => {
    const token = getAdminToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, []);

  const loadCounts = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await fetch('/api/admin/draw-revert/level-reset-all/status', { headers: authHeaders() });
      const data = await res.json().catch(() => ({}));
      if (res.status === 403) {
        setForbidden(true);
        setButtons([]);
        setEnabled(false);
        return;
      }
      if (!res.ok || !data.success) throw new Error(data.message || 'Could not load the draw counts.');
      setForbidden(false);
      setEnabled(Boolean(data.enabled));
      setButtons(Array.isArray(data.buttons) ? data.buttons : []);
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load the draw counts.');
      setButtons([]);
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  useEffect(() => {
    loadCounts();
  }, [loadCounts]);

  const buttonFor = (lv: DrawLevel) => buttons.find((b) => b.drawLevel === lv) || null;
  const confirmBtn = confirmLevel ? buttonFor(confirmLevel) : null;

  const closeConfirm = () => {
    if (executing) return;
    setConfirmLevel(null);
    setActionError('');
  };

  const runRevert = async () => {
    if (!confirmLevel || !confirmBtn || executing) return;
    setExecuting(true);
    setActionError('');
    try {
      const res = await fetch('/api/admin/draw-revert/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          operationType: 'LEVEL_RESET_ALL',
          drawLevel: confirmLevel,
          reason: revertReasonFor(confirmLevel),
          // The server still checks the phrase; this page sends it for the operator (no typing)
          confirmPhrase: confirmBtn.confirmPhrase,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (isDrawsLockedResponse(res.status, data)) refreshDrawsLocked();
      if (!res.ok || !data.success) throw new Error(data.message || 'The revert failed. Nothing was reverted.');
      const draws = Number(data.revertedCount || 0);
      const winners = Number(data.totalWinnersReverted || 0);
      setSuccessMsg(
        `Reverted ${plural(draws, `${levelLabel(confirmLevel)} draw`, `${levelLabel(confirmLevel)} draws`)} (${plural(winners, 'winner', 'winners')}). Prize stock restored.`
      );
      setConfirmLevel(null);
      await loadCounts();
    } catch (err: any) {
      setActionError(err?.message || 'The revert failed. Nothing was reverted.');
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="space-y-5 pb-12">
      {/* Title */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#0B1F3A] text-[#C79A3B] flex items-center justify-center shrink-0">
            <RotateCcw className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-extrabold text-[#0B1F3A]">Draw Revert</h1>
            <p className="text-xs sm:text-sm text-slate-500">
              Revert every draw of one level. Winners move to the revert history and prize stock is restored.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={loadCounts}
          disabled={loading}
          className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {drawsLocked && (
        <div
          data-testid="draws-locked-banner"
          role="alert"
          className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center gap-2"
        >
          <Lock className="w-4 h-4 shrink-0" />
          <span>Draws are locked. Reverting is not possible. Contact the administrator.</span>
        </div>
      )}

      {forbidden && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0" />
          <span>Only the super admin can revert draws.</span>
        </div>
      )}

      {!forbidden && !loading && !loadError && !enabled && (
        <div
          data-testid="revert-switched-off"
          className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm font-semibold flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600" />
          <span>Reverting is switched off on this server.</span>
        </div>
      )}

      {loadError && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm flex items-center justify-between gap-3">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
            {loadError}
          </span>
          <button type="button" onClick={loadCounts} className="font-bold underline cursor-pointer">
            Retry
          </button>
        </div>
      )}

      {successMsg && (
        <div
          data-testid="revert-success"
          className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-semibold flex items-center justify-between gap-3"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            {successMsg}
          </span>
          <button type="button" onClick={() => setSuccessMsg('')} className="text-emerald-700 cursor-pointer" aria-label="Close">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* The 4 level buttons */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {LEVELS.map((lv) => {
          const b = buttonFor(lv);
          const draws = b?.batchesToRevert ?? 0;
          const winners = b?.winnersToRevert ?? 0;
          const disabled = forbidden || !enabled || Boolean(drawsLocked) || !b || draws === 0 || executing;
          return (
            <div key={lv} className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 flex flex-col gap-3">
              <button
                id={`revert-all-${lv.toLowerCase()}-btn`}
                type="button"
                disabled={disabled}
                onClick={() => {
                  setActionError('');
                  setConfirmLevel(lv);
                }}
                className="w-full min-h-[64px] px-4 py-3 rounded-xl font-extrabold text-sm sm:text-base inline-flex items-center justify-center gap-2 bg-[#0B1F3A] hover:bg-[#13305a] text-[#E2C47E] border border-[#C79A3B]/50 shadow-sm cursor-pointer disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400 disabled:border-slate-200 disabled:shadow-none"
              >
                <RotateCcw className="w-4 h-4 shrink-0" />
                <span>Revert ALL {levelLabel(lv)} draws</span>
              </button>
              <div className="text-center">
                <p data-testid={`revert-all-${lv.toLowerCase()}-count`} className="text-sm font-bold text-slate-800">
                  {loading && !b
                    ? 'Loading…'
                    : !b
                      ? '—'
                      : draws === 0
                        ? 'Nothing to revert'
                        : `${plural(draws, 'draw', 'draws')} · ${plural(winners, 'winner', 'winners')}`}
                </p>
                {lv === 'ZSM' && <p className="text-[11px] text-slate-500 mt-0.5">116-prize draw + Thar, every Diamond</p>}
              </div>
            </div>
          );
        })}
      </div>

      {/* Confirm popup */}
      {confirmLevel && confirmBtn && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="revert-confirm-title"
        >
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h2 id="revert-confirm-title" className="text-base sm:text-lg font-extrabold text-[#0B1F3A]">
                  {`Revert ${plural(confirmBtn.batchesToRevert, `${levelLabel(confirmLevel)} draw`, `${levelLabel(confirmLevel)} draws`)} (${plural(confirmBtn.winnersToRevert ?? 0, 'winner', 'winners')})?`}
                </h2>
                <p className="text-sm text-slate-600 mt-1">This can&rsquo;t be undone.</p>
              </div>
            </div>

            {actionError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-semibold">{actionError}</div>
            )}

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                type="button"
                onClick={closeConfirm}
                disabled={executing}
                className="px-4 py-2.5 rounded-xl text-sm font-bold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-60"
              >
                Cancel
              </button>
              <button
                id="revert-confirm-btn"
                type="button"
                onClick={runRevert}
                disabled={executing || Boolean(drawsLocked)}
                className="px-5 py-2.5 rounded-xl text-sm font-bold bg-rose-600 hover:bg-rose-700 text-white inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className={`w-4 h-4 ${executing ? 'animate-spin' : ''}`} />
                {executing ? 'Reverting…' : 'Revert'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
