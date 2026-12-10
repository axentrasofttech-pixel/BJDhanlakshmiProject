import React, { useState } from 'react';
import { AlertCircle, RotateCw, Trophy } from 'lucide-react';
import { DRAW_OPERATOR_SESSION_KEYS, isJwtExpired, parseJwtPayload, getActiveSession } from '../../utils/authSession';

/** Set by "Lock": the draw screens ask for the draw key again in this tab, even for a logged-in admin. */
export const DRAW_SCREEN_LOCKED_KEY = 'draw_screen_locked';

/** The draw-key session of this tab (sessionStorage: it ends when the tab closes). */
export function getDrawOperatorToken(): string {
  if (typeof window === 'undefined') return '';
  const t = sessionStorage.getItem('draw_operator_token') || '';
  return t && !isJwtExpired(t) ? t : '';
}

export function clearDrawOperatorSession(): void {
  for (const k of DRAW_OPERATOR_SESSION_KEYS) sessionStorage.removeItem(k);
}

/** The admin login of this browser (unexpired JWT with role admin), or ''. */
export function getAdminSessionJwt(): string {
  if (typeof window === 'undefined') return '';
  const s = getActiveSession('ADMIN');
  if (!s.token || s.isExpired) return '';
  return String(parseJwtPayload(s.token)?.role || '').toLowerCase() === 'admin' ? s.token : '';
}

/** A logged-in admin skips the draw key, unless this tab was locked ("Lock"). */
export function getAdminDrawToken(): string {
  if (typeof window === 'undefined') return '';
  if (sessionStorage.getItem(DRAW_SCREEN_LOCKED_KEY) === '1') return '';
  return getAdminSessionJwt();
}

export function lockDrawScreen(): void {
  clearDrawOperatorSession();
  sessionStorage.setItem(DRAW_SCREEN_LOCKED_KEY, '1');
}

interface Props {
  /** Called with the operator returned by the server after a correct draw key (the token is already stored). */
  onVerified: (operator: any, token: string) => void;
  subtitle?: string;
  /** Message shown before the first try (e.g. "Draw access has expired"). */
  notice?: string;
}

/**
 * Draw key (DRAW_OPERATOR_PASSCODE) screen of /admin/draws and /live-screen. The server limits tries
 * (5 per 15 min per IP) and issues a 12 h draw_operator token, kept in sessionStorage only.
 */
export default function DrawPasscodeScreen({ onVerified, subtitle = 'Lucky Draw · Operator Access', notice = '' }: Props) {
  const [keyInput, setKeyInput] = useState('');
  const [authError, setAuthError] = useState(notice);
  const [authLoading, setAuthLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    const trimmed = keyInput.trim();
    if (!trimmed) {
      setAuthError('Please enter the draw access key.');
      return;
    }
    setAuthLoading(true);
    try {
      const res = await fetch('/api/draw/workflow/authenticate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.operator || !data.token) {
        setAuthError(data.message || 'Invalid draw key. Please enter the authorized passcode.');
        return;
      }
      sessionStorage.setItem('draw_access_verified', 'true');
      sessionStorage.setItem('workflow_operator', JSON.stringify(data.operator));
      sessionStorage.setItem('draw_operator_token', data.token);
      sessionStorage.removeItem(DRAW_SCREEN_LOCKED_KEY);
      setKeyInput('');
      onVerified(data.operator, data.token);
    } catch (err: any) {
      setAuthError(err?.message || 'Unable to verify draw key.');
    } finally {
      setAuthLoading(false);
    }
  };

  return (
    <div className="dl-stage dl-stage-bg w-full h-[100dvh] overflow-hidden text-white flex items-center justify-center p-3 sm:p-4" data-level="ASM" data-testid="draw-passcode-screen">
      <div className="dl-modal dl-modal-fit dl-enter w-full max-w-lg p-8 sm:p-10">
        <div className="text-center mb-8">
          <div className="dl-medallion w-20 h-20 mx-auto mb-5">
            <Trophy className="w-10 h-10" />
          </div>
          <span className="dl-eyebrow block mb-2">{subtitle}</span>
          <h1 className="dl-display dl-gold-text" style={{ fontSize: 'var(--dl-fs-lg)', letterSpacing: '0.04em' }}>
            DHANLAKSHMI MAHAEVENTS
          </h1>
        </div>

        <form onSubmit={submit} className="space-y-4">
          <div>
            <input
              type="password"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="Enter draw key"
              autoComplete="off"
              className="dl-select text-center tracking-[0.3em] placeholder:tracking-normal placeholder:text-[var(--dl-text-lo)]"
              style={{ fontFamily: 'var(--dl-font-mono)', fontSize: 'var(--dl-fs-md)', cursor: 'text', padding: '16px' }}
              autoFocus
            />
          </div>

          {authError && (
            <div
              className="dl-alert items-center"
              data-testid="draw-passcode-error"
              style={{ color: 'var(--dl-danger)', background: 'var(--dl-danger-soft)', border: '1px solid rgba(243,145,145,0.4)' }}
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{authError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={authLoading}
            className="dl-btn-gold w-full py-4 px-6 cursor-pointer flex items-center justify-center gap-2"
            style={{ fontSize: 'var(--dl-fs-sm)' }}
          >
            {authLoading ? (
              <>
                <RotateCw className="w-4 h-4 animate-spin" />
                <span>VERIFYING...</span>
              </>
            ) : (
              <span>ENTER DRAW</span>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
