'use strict';
// S1 hosts the shared login for the whole system: register, login, refresh,
// logout and current user. Register and login are protected by Turnstile and by
// login attempt counters kept in ElastiCache (fallback: security_events in Neon).
const express = require('express');
const db = require('../lib/db');
const cache = require('../lib/cache');
const logger = require('../lib/logger');
const v = require('../lib/validate');
const { wrap } = require('../lib/web');
const { requireAuth, verifyAccessToken } = require('../lib/auth');
const { AppError, badRequest, forbidden, conflict, tooMany, unauthenticated, dependencyFailed } = require('../lib/errors');
const rules = require('../services/rules');
const cognito = require('../services/cognito');
const turnstile = require('../services/turnstile');

const router = express.Router();
const lower = (s) => String(s || '').trim().toLowerCase();

async function checkBot(req, token) {
  let ok;
  try { ok = await turnstile.verify(token, req.clientIp); } catch (e) {
    await logger.security('DEPENDENCY_FAILED', req, { target: 'Cloudflare Turnstile', reason: e.message });
    throw dependencyFailed('The bot check is not available right now. Please try again.');
  }
  if (!ok) {
    await logger.security('BOT_CHECK_FAILED', req, {});
    throw forbidden('BOT_CHECK_FAILED', 'The bot check failed. Please try again.');
  }
}

router.post('/api/auth/register', v.body({
  name: { type: 'string', required: true, min: 2, max: 80 },
  email: { type: 'email', required: true },
  phone: { type: 'string', required: true, pattern: /^01\d{9}$/ },
  password: { type: 'string', required: true, min: 10, max: 128 },
  childCode: { type: 'string', required: true, pattern: /^[A-Za-z0-9]{6}$/ },
  turnstileToken: { type: 'string', required: true, max: 2048 },
}), wrap(async (req, res) => {
  const { name, phone, password } = req.body;
  const email = lower(req.body.email);
  const childCode = req.body.childCode.toUpperCase();
  await checkBot(req, req.body.turnstileToken);
  if (!rules.passwordMeetsPolicy(password)) {
    throw badRequest('PASSWORD_POLICY', 'The password needs 10 to 128 characters with upper case, lower case and a number.');
  }
  const child = await db.one(
    `SELECT c.id, c.name, c.class_id, (SELECT COUNT(*)::int FROM parent_child pc WHERE pc.child_id = c.id) AS parents
       FROM children c WHERE c.child_code = $1`, [childCode],
  );
  if (!child || child.parents >= 2) throw badRequest('CHILD_CODE_INVALID', 'This child code is not valid.');
  if (await db.one('SELECT 1 FROM users WHERE email = $1', [email])) throw conflict('EMAIL_TAKEN', 'An account with this email already exists.');

  let userId;
  try {
    userId = await cognito.createParent(email, password, name.trim());
  } catch (e) {
    if (e.name === 'UsernameExistsException') throw conflict('EMAIL_TAKEN', 'An account with this email already exists.');
    if (e.name === 'InvalidPasswordException') throw badRequest('PASSWORD_POLICY', 'The password does not meet the password policy.');
    throw e;
  }
  try {
    await db.tx(async (t) => {
      await t.query('INSERT INTO users (id, email, name, phone, role) VALUES ($1,$2,$3,$4,$5)', [userId, email, name.trim(), phone, 'parent']);
      await t.query('INSERT INTO parent_child (parent_id, child_id) VALUES ($1,$2)', [userId, child.id]);
    });
  } catch (e) {
    await cognito.deleteUser(email).catch(() => {});
    throw e;
  }
  await logger.audit('PARENT_REGISTERED', req, { userId, childId: child.id });
  res.status(201).json({ user: { id: userId, name: name.trim(), email, role: 'parent' } });
}));

router.post('/api/auth/login', v.body({
  email: { type: 'email', required: true },
  password: { type: 'string', required: true, max: 128 },
  turnstileToken: { type: 'string', required: true, max: 2048 },
}), wrap(async (req, res) => {
  const email = lower(req.body.email);
  await checkBot(req, req.body.turnstileToken);

  // Rate limit per address (ElastiCache counter).
  const ipCount = req.clientIp ? await cache.incr(`login:ip:${req.clientIp}`, rules.LOGIN_WINDOW_SECONDS) : null;
  if (ipCount !== null && ipCount > rules.MAX_LOGIN_ATTEMPTS_PER_IP) {
    await logger.security('RATE_LIMITED', req, { reason: 'too many login attempts from this address' });
    throw tooMany('RATE_LIMITED', 'Too many attempts. Please wait a few minutes.');
  }
  // Lockout per account: ElastiCache first, Neon security_events as the fallback.
  let failures = await cache.get(`login:fail:${email}`);
  if (failures === null) {
    const r = await db.one(
      `SELECT COUNT(*)::int AS n FROM security_events
        WHERE event_type = 'LOGIN_FAILED' AND detail->>'email' = $1 AND occurred_at > now() - interval '10 minutes'`, [email],
    );
    failures = r ? r.n : 0;
  }
  if (failures >= rules.MAX_LOGIN_FAILURES) {
    await logger.security('RATE_LIMITED', req, { reason: 'account locked after repeated failures', email });
    throw tooMany('ACCOUNT_LOCKED', 'Too many failed logins. Please wait 10 minutes.');
  }

  let result;
  try {
    result = await cognito.login(email, req.body.password);
  } catch (e) {
    if (['NotAuthorizedException', 'UserNotFoundException'].includes(e.name)) {
      await cache.incr(`login:fail:${email}`, rules.LOGIN_WINDOW_SECONDS);
      await logger.security('LOGIN_FAILED', req, { email });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'The email or password is wrong.');
    }
    throw e;
  }
  if (!result || !result.AccessToken) throw unauthenticated('Login could not be completed.');
  await cache.del(`login:fail:${email}`);
  const payload = await verifyAccessToken(result.AccessToken);
  const user = await db.one('SELECT id, name, role FROM users WHERE id = $1', [payload.sub]);
  if (!user) throw unauthenticated('Account not found.');
  if (user.role === 'teacher') {
    const c = await db.one('SELECT id FROM classes WHERE teacher_id = $1 LIMIT 1', [user.id]);
    user.classId = c ? c.id : null;
  }
  await logger.audit('LOGIN_SUCCEEDED', { requestId: req.requestId, user }, {});
  res.json({ accessToken: result.AccessToken, refreshToken: result.RefreshToken, expiresIn: result.ExpiresIn, user });
}));

router.post('/api/auth/refresh', v.body({ refreshToken: { type: 'string', required: true, max: 8192 } }), wrap(async (req, res) => {
  let result;
  try { result = await cognito.refresh(req.body.refreshToken); } catch (e) {
    await logger.security('TOKEN_REJECTED', req, { reason: 'refresh failed' });
    throw unauthenticated('Your session has ended. Please log in again.');
  }
  res.json({ accessToken: result.AccessToken, expiresIn: result.ExpiresIn });
}));

router.post('/api/auth/logout', requireAuth(), wrap(async (req, res) => {
  const u = await db.one('SELECT email FROM users WHERE id = $1', [req.user.id]);
  if (u) await cognito.signOutEverywhere(u.email);
  await logger.audit('LOGGED_OUT', req, {});
  res.status(204).end();
}));

router.get('/api/auth/me', requireAuth(), wrap(async (req, res) => {
  const u = await db.one('SELECT id, name, email, role FROM users WHERE id = $1', [req.user.id]);
  let children;
  if (u.role === 'parent') {
    children = await db.many(
      `SELECT c.id, c.name, c.class_id AS "classId", cl.name AS "className"
         FROM parent_child pc JOIN children c ON c.id = pc.child_id JOIN classes cl ON cl.id = c.class_id
        WHERE pc.parent_id = $1 ORDER BY c.name`, [u.id],
    );
  } else {
    children = await db.many('SELECT id, name, class_id AS "classId" FROM children WHERE class_id = $1 ORDER BY name', [req.user.classId]);
  }
  const cls = req.user.classId ? await db.one('SELECT id, name FROM classes WHERE id = $1', [req.user.classId]) : null;
  res.json({ ...u, classId: req.user.classId || null, className: cls ? cls.name : null, children });
}));

module.exports = router;
