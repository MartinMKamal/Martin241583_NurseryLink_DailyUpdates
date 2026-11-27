'use strict';
// S1's calls to the other services. Every call goes to the CALLED service's
// internal load balancer (S2_URL, S3_URL), with the user's token and request id,
// a 3 second limit and a fallback.
const { call, reportFailure, DependencyError } = require('../lib/http');
const { env } = require('../lib/config');
const { isWeeklyOff } = require('../lib/dates');

// Is the nursery open on this date? Asks S2 (the closed days rule for the system).
// Fallback: only Friday and Saturday are treated as closed.
async function isNurseryOpen(req, classId, date) {
  try {
    const r = await call(env('S2_URL'), `/api/classes/${classId}/calendar/closed?from=${date}&to=${date}`, {
      token: req.token, requestId: req.requestId, target: 'S2 closed days',
    });
    if (r.status !== 200 || !r.body) throw new DependencyError('S2 closed days', `returned ${r.status}`, r.status);
    return { open: r.body.closed.length === 0, source: 'S2' };
  } catch (e) {
    await reportFailure(req, e, 'weekly days off only');
    return { open: !isWeeklyOff(date), source: 'fallback' };
  }
}

// Is the child reported absent on this date? Asks S3. Returns null if S3 is down.
async function absenceOn(req, childId, date) {
  try {
    const r = await call(env('S3_URL'), `/api/children/${childId}/absence?date=${date}`, {
      token: req.token, requestId: req.requestId, target: 'S3 absence check',
    });
    if (r.status !== 200 || !r.body) throw new DependencyError('S3 absence check', `returned ${r.status}`, r.status);
    return r.body;
  } catch (e) {
    await reportFailure(req, e, 'saved as draft, checked again before publishing');
    return null;
  }
}

// Expected children for a class and date. Asks S3. Returns null if S3 is down.
async function expectedAttendance(req, classId, date) {
  try {
    const r = await call(env('S3_URL'), `/api/classes/${classId}/attendance?date=${date}`, {
      token: req.token, requestId: req.requestId, target: 'S3 expected attendance',
    });
    if (r.status !== 200 || !r.body) throw new DependencyError('S3 expected attendance', `returned ${r.status}`, r.status);
    return r.body;
  } catch (e) {
    await reportFailure(req, e, 'all enrolled children treated as expected');
    return null;
  }
}

module.exports = { isNurseryOpen, absenceOn, expectedAttendance };
