import 'dotenv/config';
import jwt from 'jsonwebtoken';
import { Request, Response, NextFunction } from 'express';
import { levelLabel } from '../utils/levelLabels';

const rawJwtSecret = process.env.JWT_SECRET;
if (!rawJwtSecret || rawJwtSecret.length < 32) {
  throw new Error('FATAL: JWT_SECRET environment variable is required and must be at least 32 characters long.');
}
export const JWT_SECRET = rawJwtSecret;

function createRoleAuthMiddleware(allowedRoles: string[], forbiddenMessage: string) {
  return (req: any, res: any, next: any) => {
    const authHeader = req.headers?.['authorization'];
    const token =
      (authHeader && authHeader.split(' ')[1]) ||
      (typeof req.query?.token === 'string' ? req.query.token : undefined);

    if (!token) {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_MISSING',
        error: 'Unauthorized: Authentication token required',
        message: 'Unauthorized: Authentication token required',
      });
    }

    jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
      if (err) {
        if (err?.name === 'TokenExpiredError') {
          return res.status(401).json({
            success: false,
            code: 'TOKEN_EXPIRED',
            error: 'Unauthorized: Token has expired',
            message: 'Your session has expired. Please log in again.',
          });
        }
        return res.status(401).json({
          success: false,
          code: 'INVALID_TOKEN',
          error: 'Unauthorized: Invalid or expired token',
          message: 'Invalid or expired token',
        });
      }

      const role = (user?.role || '').toLowerCase();
      if (!allowedRoles.includes(role)) {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: forbiddenMessage,
          message: forbiddenMessage,
        });
      }

      req.user = user;
      next();
    });
  };
}

/**
 * Super Admin Authentication Middleware
 * Requires a valid Admin JWT token with role === 'admin'.
 * Returns HTTP 401 with code: 'TOKEN_EXPIRED' when expired.
 * Returns HTTP 401 with code: 'INVALID_TOKEN' when malformed or invalid.
 * Returns HTTP 401 with code: 'TOKEN_MISSING' when no token is provided.
 * Returns HTTP 403 with code: 'FORBIDDEN' when caller does not have admin role.
 */
export const authenticateToken = createRoleAuthMiddleware(['admin'], 'Forbidden: Admin role required');

/**
 * Workflow Draw Authentication Middleware
 * Requires an independent Draw Operator token (role === 'draw_operator').
 * Admin credentials alone must not substitute for Draw Operator authentication.
 */
export const authenticateDrawWorkflowToken = createRoleAuthMiddleware(
  ['draw_operator'],
  'Forbidden: Draw Operator authentication required'
);

/**
 * Admin or Hierarchy Safety-Net Authentication Middleware
 * Permits Admin and Hierarchy (ZSM, RSM, ASM, BSM) JWT tokens to reach
 * /api/admin/* route handlers, where each route enforces its own stricter
 * role check (e.g. authenticateToken, requireStrictSuperAdmin,
 * authenticateAdminOrZsm, authenticateHierarchyOrAdmin).
 */
export const authenticateAdminOrHierarchy = createRoleAuthMiddleware(
  ['admin', 'zsm', 'rsm', 'asm', 'bsm'],
  'Forbidden: Admin or hierarchy role required'
);

/**
 * Strict Super Admin Middleware
 * Requires full Admin login and explicitly rejects draw_operator tokens.
 */
export function requireStrictSuperAdmin(req: any, res: any, next: any) {
  authenticateToken(req, res, () => {
    if (req.user?.scope === 'draw_operator' || req.user?.isSuperAdmin === false) {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: 'Forbidden: Operation requires full Super Admin login.',
      });
    }
    next();
  });
}

/**
 * Broadcast Operator Authentication Middleware
 * Accepts authorized broadcast passcode 'START123' OR valid Admin Bearer token.
 */
export function authenticateAdminOrBroadcast(req: any, res: any, next: any) {
  const passcode = req.headers?.['x-broadcast-passcode'] || req.body?.passcode;
  if (passcode === 'START123') {
    req.user = { role: 'broadcast', username: 'Broadcast Operator' };
    return next();
  }

  const authHeader = req.headers?.['authorization'];
  const token =
    (authHeader && authHeader.split(' ')[1]) ||
    (typeof req.query?.token === 'string' ? req.query.token : undefined);

  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_MISSING',
      error: 'Unauthorized: Admin authentication token or broadcast passcode required',
      message: 'Unauthorized: Admin authentication token or broadcast passcode required',
    });
  }

  jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
    if (err) {
      if (err?.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          code: 'TOKEN_EXPIRED',
          error: 'Unauthorized: Token has expired',
          message: 'Your session has expired. Please log in again.',
        });
      }
      return res.status(401).json({
        success: false,
        code: 'INVALID_TOKEN',
        error: 'Unauthorized: Invalid or expired token',
        message: 'Invalid or expired token',
      });
    }

    const role = (user?.role || '').toLowerCase();
    if (role !== 'admin' && role !== 'draw_operator') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Forbidden: Admin role required',
        message: 'Forbidden: Admin role required',
      });
    }

    req.user = user;
    next();
  });
}

/**
 * Retailer Authentication Middleware Factory
 */
export function createRetailerAuthMiddleware(pool: any) {
  return async function authenticateRetailer(req: any, res: any, next: any) {
    const authHeader = req.headers?.['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    // 1. Bearer Token Verification
    if (token) {
      return jwt.verify(token, JWT_SECRET, async (err: any, user: any) => {
        if (err) {
          if (err?.name === 'TokenExpiredError') {
            return res.status(401).json({
              success: false,
              code: 'TOKEN_EXPIRED',
              error: 'Unauthorized: Token has expired',
              message: 'Your session has expired. Please log in again.',
            });
          }
          return res.status(401).json({
            success: false,
            code: 'INVALID_TOKEN',
            error: 'Unauthorized: Invalid or expired token',
            message: 'Invalid or expired token',
          });
        }

        const role = (user?.role || '').toLowerCase();
        if (role !== 'retailer') {
          return res.status(403).json({
            success: false,
            code: 'FORBIDDEN',
            message: 'Forbidden: Retailer role required',
          });
        }

        if (!pool) {
          req.retailer = user;
          req.retailerId = Number(user.id);
          return next();
        }

        try {
          const [rows]: any = await pool.query(
            'SELECT id, shop_name, owner_name, contact_no, pin, status, role FROM retailers WHERE id = ?',
            [user.id]
          );

          if (!rows || rows.length === 0) {
            return res.status(401).json({
              success: false,
              code: 'USER_NOT_FOUND',
              message: 'Unauthorized: Retailer account not found',
            });
          }

          const retailer = rows[0];
          if (retailer.status !== 'Active') {
            return res.status(403).json({
              success: false,
              code: 'ACCOUNT_DEACTIVATED',
              error: 'Your retailer account has been deactivated. Please contact the administrator.',
              message: 'Your retailer account has been deactivated. Please contact the administrator.',
            });
          }

          req.retailer = retailer;
          req.retailerId = Number(retailer.id);
          next();
        } catch (dbErr) {
          console.error('authenticateRetailer token db verification error:', dbErr);
          return res.status(500).json({
            success: false,
            message: 'Internal server error during retailer authentication',
          });
        }
      });
    }

    // 2. Session Fallback Verification
    const retailerId =
      req.headers?.['x-retailer-id'] ||
      req.query?.retailer_id ||
      (req.body && (req.body.retailer_id || req.body.retailerId));
    const contactNo = req.headers?.['x-retailer-contact'];
    const pin = req.headers?.['x-retailer-pin'];

    if (!retailerId) {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_MISSING',
        message: 'Unauthorized: Retailer authentication required',
      });
    }

    if (!pin && !contactNo) {
      return res.status(401).json({
        success: false,
        code: 'CREDENTIALS_REQUIRED',
        message: 'Unauthorized: Retailer session credentials required',
      });
    }

    if (!pool) {
      return res.status(500).json({ success: false, message: 'Database not initialized' });
    }

    try {
      const [rows]: any = await pool.query(
        'SELECT id, shop_name, owner_name, contact_no, pin, status, role FROM retailers WHERE id = ?',
        [retailerId]
      );

      if (!rows || rows.length === 0) {
        return res.status(401).json({
          success: false,
          code: 'USER_NOT_FOUND',
          message: 'Unauthorized: Retailer account not found',
        });
      }

      const retailer = rows[0];

      if (pin && String(retailer.pin).trim() !== String(pin).trim()) {
        return res.status(401).json({
          success: false,
          code: 'INVALID_CREDENTIALS',
          message: 'Unauthorized: Invalid retailer session credentials',
        });
      }

      if (contactNo && String(retailer.contact_no).trim() !== String(contactNo).trim()) {
        return res.status(401).json({
          success: false,
          code: 'INVALID_CREDENTIALS',
          message: 'Unauthorized: Invalid retailer session credentials',
        });
      }

      const role = (retailer.role || 'Retailer').toLowerCase();
      if (role !== 'retailer') {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          message: 'Forbidden: Retailer role required',
        });
      }

      if (retailer.status !== 'Active') {
        return res.status(403).json({
          success: false,
          code: 'ACCOUNT_DEACTIVATED',
          error: 'Your retailer account has been deactivated. Please contact the administrator.',
          message: 'Your retailer account has been deactivated. Please contact the administrator.',
        });
      }

      req.retailer = retailer;
      req.retailerId = Number(retailer.id);

      // Slide renewal token header
      const freshToken = jwt.sign(
        { id: retailer.id, role: 'retailer', contact_no: retailer.contact_no, shop_name: retailer.shop_name },
        JWT_SECRET,
        { expiresIn: '30d' }
      );
      res.setHeader('x-retailer-token', freshToken);
      res.setHeader('Access-Control-Expose-Headers', 'x-retailer-token');

      next();
    } catch (err: any) {
      console.error('authenticateRetailer session verification error:', err);
      return res.status(500).json({
        success: false,
        message: 'Internal server error during retailer authentication',
      });
    }
  };
}

/**
 * Admin or ZSM Authentication Middleware
 */
export function authenticateAdminOrZsm(req: any, res: any, next: any) {
  const authHeader = req.headers?.['authorization'];
  const token =
    (authHeader && authHeader.split(' ')[1]) ||
    (typeof req.query?.token === 'string' ? req.query.token : undefined);

  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_MISSING',
      error: 'Unauthorized: Authentication token required',
      message: 'Unauthorized: Authentication token required',
    });
  }

  jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
    if (err) {
      if (err?.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          code: 'TOKEN_EXPIRED',
          error: 'Unauthorized: Token has expired',
          message: 'Your session has expired. Please log in again.',
        });
      }
      return res.status(401).json({
        success: false,
        code: 'INVALID_TOKEN',
        error: 'Unauthorized: Invalid or expired token',
        message: 'Invalid or expired token',
      });
    }

    const role = (user?.role || '').toLowerCase();
    if (role !== 'admin' && role !== 'zsm') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: `Forbidden: Admin or ${levelLabel('ZSM')} role required`,
        message: `Forbidden: Admin or ${levelLabel('ZSM')} role required`,
      });
    }

    req.user = user;
    next();
  });
}

/**
 * Admin Coupons Authorization Middleware
 */
export function requireAdminAuth(req: any, res: any, next: any) {
  const authHeader = req.headers?.['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_MISSING',
      error: 'Unauthorized: Authentication token required',
      message: 'Unauthorized: Authentication token required',
    });
  }

  jwt.verify(token, JWT_SECRET, (err: any, user: any) => {
    if (err) {
      if (err?.name === 'TokenExpiredError') {
        return res.status(401).json({
          success: false,
          code: 'TOKEN_EXPIRED',
          error: 'Unauthorized: Token has expired',
          message: 'Your session has expired. Please log in again.',
        });
      }
      return res.status(401).json({
        success: false,
        code: 'INVALID_TOKEN',
        error: 'Unauthorized: Invalid or expired token',
        message: 'Invalid or expired token',
      });
    }

    const role = (user?.role || '').toLowerCase();
    if (role !== 'admin' && role !== 'draw_operator') {
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        error: 'Forbidden: Admin role required',
        message: 'Forbidden: Admin role required',
      });
    }

    req.user = user;
    return next();
  });
}

/**
 * Strict Retailer Bearer-JWT Authentication Middleware.
 * Extracts retailer identity strictly from a verified Bearer JWT (`role === 'retailer'`)
 * and live `retailers` table lookup — NEVER falls back to query/body/header `retailer_id`.
 */
export function createStrictRetailerAuthMiddleware(pool: any) {
  return (req: any, res: any, next: any) => {
    const authHeader = req.headers?.['authorization'];
    const token = authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';

    if (!token) {
      return res.status(401).json({
        success: false,
        code: 'TOKEN_MISSING',
        error: 'Unauthorized: Authentication token required',
        message: 'Unauthorized: Authentication token required',
      });
    }

    jwt.verify(token, JWT_SECRET, async (err: any, decoded: any) => {
      if (err) {
        const isExpired = err?.name === 'TokenExpiredError';
        return res.status(401).json({
          success: false,
          code: isExpired ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
          error: isExpired ? 'Unauthorized: Token has expired' : 'Unauthorized: Invalid or expired token',
          message: isExpired ? 'Your session has expired. Please log in again.' : 'Invalid or expired token',
        });
      }

      const role = String(decoded?.role || '').toLowerCase();
      if (role !== 'retailer') {
        return res.status(403).json({
          success: false,
          code: 'FORBIDDEN',
          error: 'Forbidden: Retailer role required',
          message: 'Forbidden: Retailer role required',
        });
      }

      const tokenRetailerId = Number(decoded?.id);
      if (!Number.isInteger(tokenRetailerId) || tokenRetailerId <= 0) {
        return res.status(401).json({
          success: false,
          code: 'INVALID_TOKEN',
          error: 'Unauthorized: Invalid retailer token payload',
          message: 'Invalid retailer token payload',
        });
      }

      try {
        const [rows]: any = await pool.query(
          'SELECT id, shop_name, owner_name, contact_no, status, role FROM retailers WHERE id = ? LIMIT 1',
          [tokenRetailerId]
        );
        if (!rows || rows.length === 0) {
          return res.status(401).json({
            success: false,
            code: 'USER_NOT_FOUND',
            error: 'Unauthorized: Retailer account not found',
            message: 'Unauthorized: Retailer account not found',
          });
        }

        const retailer = rows[0];
        if (String(retailer.status || '') !== 'Active') {
          return res.status(403).json({
            success: false,
            code: 'ACCOUNT_DEACTIVATED',
            error: 'Your retailer account has been deactivated. Please contact the administrator.',
            message: 'Your retailer account has been deactivated. Please contact the administrator.',
          });
        }

        req.retailer = retailer;
        req.retailerId = Number(retailer.id);
        return next();
      } catch (dbErr) {
        console.error('createStrictRetailerAuthMiddleware error:', dbErr);
        return res.status(500).json({
          success: false,
          error: 'Internal server error during retailer authentication',
          message: 'Internal server error during retailer authentication',
        });
      }
    });
  };
}
