import { Router } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import {
  loginWithPassword,
  registerCandidate,
  resolveUserAuth,
  changePasswordAndRotateSessions,
  logoutSession,
} from '../services/authService.js';
import { requireAuth, SESSION_COOKIE_NAME } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const authRouter = Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many authentication attempts. Try again later.' },
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(12, 'Password must be at least 12 characters'),
  displayName: z.string().min(2).max(120),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(12, 'New password must be at least 12 characters'),
});

const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.COOKIE_SECURE === 'true',
  maxAge: Number(process.env.SESSION_TTL_HOURS || 12) * 3600 * 1000,
};

authRouter.post('/login', authLimiter, async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid input');
    }
    const { rawToken, auth } = await loginWithPassword(
      parsed.data.email,
      parsed.data.password,
      req.ip,
      req.headers['user-agent']
    );
    res.cookie(SESSION_COOKIE_NAME, rawToken, cookieOptions);
    res.json({ user: auth });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/register', authLimiter, async (req, res, next) => {
  try {
    // Mandatory Rule 5: Recruiters cannot register candidate accounts on their behalf
    const bearer = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.slice(7).trim()
      : null;
    const token = bearer || req.cookies?.[SESSION_COOKIE_NAME];
    if (token) {
      const caller = await resolveUserAuth(token);
      if (caller) {
        const callerRoles = caller.roles?.length ? caller.roles.map((r) => r.roleCode) : [caller.roleCode];
        if (callerRoles.includes('RECRUITER')) {
          throw new ApiError(
            403,
            'RECRUITER_CANNOT_REGISTER_CANDIDATE',
            'Recruiters are not permitted to register candidate accounts.'
          );
        }
      }
    }

    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid input');
    }
    // Public registration strictly creates CANDIDATE accounts only
    const result = await registerCandidate(
      parsed.data.email,
      parsed.data.password,
      parsed.data.displayName
    );
    res.status(201).json({
      message: 'Candidate account created.',
      user: { id: result.userId, email: result.email, role: 'CANDIDATE' },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.auth });
});

authRouter.post('/change-password', requireAuth, async (req, res, next) => {
  try {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid input');
    }
    await changePasswordAndRotateSessions(
      req.auth!,
      parsed.data.currentPassword,
      parsed.data.newPassword
    );
    res.json({ message: 'Password updated successfully. Other active sessions revoked.' });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', requireAuth, async (req, res, next) => {
  try {
    await logoutSession(req.auth!.sessionId, req.auth!.userId);
    res.clearCookie(SESSION_COOKIE_NAME);
    res.json({ message: 'Logged out.' });
  } catch (err) {
    next(err);
  }
});
