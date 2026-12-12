import { Router, Response } from 'express';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { validateBody } from '../middleware/validate.js';
import { requireAuth, AuthUser } from '../middleware/auth.js';
import { rateLimit } from '../middleware/rateLimit.js';

const signupLimiter = rateLimit({ name: 'signup', windowMs: 60_000, limit: 10, by: 'ip' });
const loginLimiter = rateLimit({ name: 'login', windowMs: 60_000, limit: 10, by: 'ip' });
export const authRouter = Router();

const signupSchema = z.object({
  email: z
    .string()
    .trim()
    .email('Invalid email address')
    .transform((val) => val.toLowerCase()),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128, 'Password must be at most 128 characters'),
});

const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .email('Invalid email address')
    .transform((val) => val.toLowerCase()),
  password: z.string().min(1, 'Password is required'),
});

function setAuthCookie(res: Response, user: AuthUser): void {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }

  const token = jwt.sign({ id: user.id, email: user.email }, secret, {
    expiresIn: '7d',
  });

  res.cookie('token', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

authRouter.post('/signup', signupLimiter, validateBody(signupSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body as z.infer<typeof signupSchema>;
    const passwordHash = await argon2.hash(password);

    const { rows } = await pool.query<{
      id: string;
      email: string;
      created_at: string;
    }>(
      `INSERT INTO users (email, password_hash)
       VALUES ($1, $2)
       RETURNING id, email, created_at`,
      [email, passwordHash],
    );

    const user = rows[0];
    setAuthCookie(res, { id: user.id, email: user.email });
    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', loginLimiter, validateBody(loginSchema), async (req, res, next) => {
  try {
    const { email, password } = req.body as z.infer<typeof loginSchema>;

    const { rows } = await pool.query<{
      id: string;
      email: string;
      password_hash: string;
      created_at: string;
    }>(
      `SELECT id, email, password_hash, created_at
       FROM users
       WHERE email = $1`,
      [email],
    );

    const user = rows[0];
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const valid = await argon2.verify(user.password_hash, password);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    setAuthCookie(res, { id: user.id, email: user.email });
    res.json({
      user: {
        id: user.id,
        email: user.email,
        created_at: user.created_at,
      },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie('token', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  });
  res.json({ message: 'Logged out' });
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const { rows } = await pool.query<{
      id: string;
      email: string;
      created_at: string;
    }>(
      `SELECT id, email, created_at
       FROM users
       WHERE id = $1`,
      [req.user!.id],
    );

    if (rows.length === 0) {
      res.status(401).json({ error: 'User not found' });
      return;
    }

    res.json({ user: rows[0] });
  } catch (err) {
    next(err);
  }
});