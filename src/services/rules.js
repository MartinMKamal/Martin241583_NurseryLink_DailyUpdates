'use strict';
// S1 Daily Updates: business rules as pure functions (unit tested in tests/).
const { timeToMinutes } = require('../lib/dates');

const MEAL_VALUES = ['all', 'some', 'none'];
const MOODS = ['happy', 'calm', 'tired', 'upset'];
const MAX_LOGIN_FAILURES = 10;      // per email in 10 minutes -> ACCOUNT_LOCKED
const MAX_LOGIN_ATTEMPTS_PER_IP = 30; // per address in 10 minutes -> RATE_LIMITED
const LOGIN_WINDOW_SECONDS = 600;

// Nap end must be after nap start (both or neither).
function napIsValid(start, end) {
  if (!start && !end) return true;
  if (!start || !end) return false;
  return timeToMinutes(end) > timeToMinutes(start);
}

// Cognito password policy, checked early so the user gets a clear message.
function passwordMeetsPolicy(p) {
  return typeof p === 'string' && p.length >= 10 && p.length <= 128 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);
}

// A published update can be corrected only until the end of that day (Cairo time).
function canCorrect(updateDate, today) { return updateDate === today; }

// What changed between two versions, for the edit history. Notes are never stored
// in clear text in the history: only the fact that they changed.
function diffUpdate(before, after) {
  const changes = [];
  const fields = ['meals', 'napStart', 'napEnd', 'activities', 'mood'];
  for (const f of fields) {
    const a = JSON.stringify(before[f] ?? null);
    const b = JSON.stringify(after[f] ?? null);
    if (a !== b) changes.push({ field: f, from: before[f] ?? null, to: after[f] ?? null });
  }
  if ((before.notes || '') !== (after.notes || '')) changes.push({ field: 'notes', from: '(hidden)', to: '(hidden)' });
  return changes;
}

// Weekly summary calculated from published records.
function weeklySummary(records) {
  let mealEntries = 0;
  let finished = 0;
  let napTotal = 0;
  let napCount = 0;
  const moodTrend = [];
  for (const r of [...records].sort((x, y) => (x.date < y.date ? -1 : 1))) {
    for (const v of Object.values(r.meals || {})) { mealEntries += 1; if (v === 'all') finished += 1; }
    if (r.napStart && r.napEnd) { napTotal += timeToMinutes(r.napEnd) - timeToMinutes(r.napStart); napCount += 1; }
    moodTrend.push({ date: r.date, mood: r.mood });
  }
  return {
    days: records.length,
    mealsFinishedPercent: mealEntries ? Math.round((finished / mealEntries) * 100) : 0,
    averageNapMinutes: napCount ? Math.round(napTotal / napCount) : 0,
    moodTrend,
  };
}

// Checklist: who is still missing an update and the class completion percentage.
function completion(expected, recordedChildIds) {
  const recorded = new Set(recordedChildIds);
  const missing = expected.filter((c) => !recorded.has(c.childId));
  const done = expected.length - missing.length;
  return {
    expected: expected.length,
    recorded: done,
    completion: expected.length ? Math.round((done / expected.length) * 100) : 100,
    missing,
  };
}

// Fallback when S2 cannot be reached: only the weekly days off are known.
function fallbackIsOpen(date, isWeeklyOff) { return !isWeeklyOff(date); }

module.exports = {
  MEAL_VALUES, MOODS, MAX_LOGIN_FAILURES, MAX_LOGIN_ATTEMPTS_PER_IP, LOGIN_WINDOW_SECONDS,
  napIsValid, passwordMeetsPolicy, canCorrect, diffUpdate, weeklySummary, completion, fallbackIsOpen,
};
