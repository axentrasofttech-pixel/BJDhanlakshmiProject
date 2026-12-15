import React, { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import {
  UserRole,
  getActiveSession,
  parseJwtPayload,
  clearAuthStorage,
  setSessionExpiredMessage,
  resolveLoginUrl,
  DEFAULT_SESSION_EXPIRED_MESSAGE,
} from '../../utils/authSession';

interface ProtectedRouteProps {
  role: UserRole;
  children: React.ReactNode;
}

function validateRouteSession(
  role: UserRole,
  mutateStorage: boolean
): { valid: boolean; reason: 'ok' | 'missing' | 'expired' | 'invalid' } {
  const session = getActiveSession(role);

  if (role === 'ADMIN') {
    if (!session.token) {
      if (mutateStorage && session.user) {
        clearAuthStorage('ADMIN');
      }
      return { valid: false, reason: 'missing' };
    }
    const payload = parseJwtPayload(session.token);
    if (!payload || typeof payload !== 'object') {
      if (mutateStorage) {
        clearAuthStorage('ADMIN');
      }
      return { valid: false, reason: 'invalid' };
    }
    if (session.isExpired) {
      if (mutateStorage) {
        clearAuthStorage('ADMIN');
        setSessionExpiredMessage(DEFAULT_SESSION_EXPIRED_MESSAGE);
      }
      return { valid: false, reason: 'expired' };
    }
    const jwtRole = String(payload.role || '').toLowerCase();
    if (
      jwtRole !== 'admin' ||
      payload.scope === 'draw_operator' ||
      payload.isSuperAdmin === false
    ) {
      if (mutateStorage) {
        clearAuthStorage('ADMIN');
      }
      return { valid: false, reason: 'invalid' };
    }
    return { valid: true, reason: 'ok' };
  }

  if (!session.token && !session.user) {
    return { valid: false, reason: 'missing' };
  }
  if (session.token && session.isExpired) {
    if (mutateStorage) {
      clearAuthStorage(role);
      setSessionExpiredMessage(DEFAULT_SESSION_EXPIRED_MESSAGE);
    }
    return { valid: false, reason: 'expired' };
  }
  return { valid: true, reason: 'ok' };
}

export default function ProtectedRoute({ role, children }: ProtectedRouteProps) {
  const location = useLocation();
  const [sessionValid, setSessionValid] = useState<boolean>(() => validateRouteSession(role, true).valid);

  useEffect(() => {
    const check = validateRouteSession(role, true);
    setSessionValid(check.valid);

    const handleSessionExpired = (e: Event) => {
      const customEvent = e as CustomEvent;
      if (!customEvent.detail?.role || customEvent.detail.role === role) {
        setSessionValid(false);
      }
    };

    window.addEventListener('auth:session-expired', handleSessionExpired);
    return () => {
      window.removeEventListener('auth:session-expired', handleSessionExpired);
    };
  }, [role, location.pathname]);

  if (!sessionValid || !validateRouteSession(role, false).valid) {
    const loginUrl = resolveLoginUrl(role);
    return <Navigate to={loginUrl} replace state={{ from: location.pathname }} />;
  }

  return <>{children}</>;
}
