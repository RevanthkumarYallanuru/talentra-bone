import type { Request, Response, NextFunction } from 'express';
import { resolveUserAuth } from '../services/authService.js';
import { ApiError } from '../types/auth.js';

export const SESSION_COOKIE_NAME = 'talentra_session';

export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : null;
    const token = bearer || req.cookies?.[SESSION_COOKIE_NAME];

    if (!token) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Authentication required.'));
    }

    const auth = await resolveUserAuth(token);
    if (!auth) {
      return next(new ApiError(401, 'SESSION_INVALID', 'Session is invalid or expired.'));
    }

    req.auth = auth;

    // Enforce forced password change: block everything except change-password & logout
    if (
      auth.mustChangePassword &&
      !req.path.endsWith('/change-password') &&
      !req.path.endsWith('/logout') &&
      !req.path.endsWith('/me')
    ) {
      return next(
        new ApiError(
          403,
          'PASSWORD_CHANGE_REQUIRED',
          'You must change your temporary password before accessing the platform.'
        )
      );
    }

    return next();
  } catch (err) {
    return next(err);
  }
}

export function requirePermission(permissionCode: string) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Authentication required.'));
    }
    if (!req.auth.permissions.includes(permissionCode)) {
      return next(
        new ApiError(403, 'FORBIDDEN', `Missing required permission: ${permissionCode}`)
      );
    }
    return next();
  };
}

export function requireRole(...allowedRoles: string[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Authentication required.'));
    }
    const userRoleCodes = req.auth.roles?.length
      ? req.auth.roles.map((r) => r.roleCode)
      : [req.auth.roleCode];
    const hasAllowed = userRoleCodes.some((rc) => allowedRoles.includes(rc));
    if (!hasAllowed) {
      return next(
        new ApiError(403, 'FORBIDDEN', 'Role is not authorized for this resource.')
      );
    }
    return next();
  };
}
