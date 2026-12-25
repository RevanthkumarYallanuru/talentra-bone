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

    // Strictly validate optional client role/scope headers against user's verified RoleAssignments.
    // Account scope and Organisation scope remain strictly distinct and non-interchangeable.
    const reqRole = typeof req.headers['x-active-role'] === 'string' ? req.headers['x-active-role'].trim().toUpperCase() : null;
    const reqOrgId = typeof req.headers['x-organisation-id'] === 'string' && Number.isInteger(Number(req.headers['x-organisation-id']))
      ? Number(req.headers['x-organisation-id'])
      : null;
    const reqAccId = typeof req.headers['x-account-id'] === 'string' && Number.isInteger(Number(req.headers['x-account-id']))
      ? Number(req.headers['x-account-id'])
      : null;

    if (reqRole || reqOrgId || reqAccId) {
      const matched = auth.roles.find((r) => {
        if (reqRole && r.roleCode !== reqRole) return false;
        if (reqOrgId && r.organisationId !== reqOrgId) return false;
        if (reqAccId && r.accountId !== reqAccId) return false;
        return true;
      });
      if (matched) {
        auth.roleCode = matched.roleCode;
        auth.accountId = matched.accountId;
        auth.organisationId = matched.organisationId;
        auth.organisationType = matched.organisationType ?? null;
      }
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
