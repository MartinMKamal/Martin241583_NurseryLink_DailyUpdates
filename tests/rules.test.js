'use strict';
// Unit tests for S1 business rules. Run with: npm test (no AWS or database needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/services/rules');
const dates = require('../src/lib/dates');

test('nap end must be after nap start', () => {
  assert.equal(rules.napIsValid('13:00', '14:30'), true);
  assert.equal(rules.napIsValid('14:30', '13:00'), false);
  assert.equal(rules.napIsValid('13:00', '13:00'), false);
  assert.equal(rules.napIsValid(null, null), true);
  assert.equal(rules.napIsValid('13:00', null), false);
});

test('password policy: 10+ chars, upper, lower and a number', () => {
  assert.equal(rules.passwordMeetsPolicy('Nursery2026x'), true);
  assert.equal(rules.passwordMeetsPolicy('short1A'), false);
  assert.equal(rules.passwordMeetsPolicy('alllowercase123'), false);
  assert.equal(rules.passwordMeetsPolicy('NoNumbersHere'), false);
});

test('published update can be corrected only on the same day', () => {
  assert.equal(rules.canCorrect('2026-12-01', '2026-12-01'), true);
  assert.equal(rules.canCorrect('2026-11-30', '2026-12-01'), false);
});

test('edit history hides notes but lists changed fields', () => {
  const before = { meals: { breakfast: 'all', lunch: 'some', snack: 'none' }, napStart: '13:00', napEnd: '14:00', activities: ['paint'], mood: 'happy', notes: 'a' };
  const after = { ...before, mood: 'tired', notes: 'b' };
  const changes = rules.diffUpdate(before, after);
  assert.deepEqual(changes.map((c) => c.field), ['mood', 'notes']);
  assert.equal(changes[1].from, '(hidden)');
});

test('weekly summary: meals finished, average nap, mood trend', () => {
  const s = rules.weeklySummary([
    { date: '2026-12-02', meals: { breakfast: 'all', lunch: 'all', snack: 'none' }, napStart: '13:00', napEnd: '14:00', mood: 'calm' },
    { date: '2026-12-01', meals: { breakfast: 'all', lunch: 'some', snack: 'all' }, napStart: '13:00', napEnd: '14:30', mood: 'happy' },
  ]);
  assert.equal(s.mealsFinishedPercent, 67);
  assert.equal(s.averageNapMinutes, 75);
  assert.deepEqual(s.moodTrend.map((m) => m.date), ['2026-12-01', '2026-12-02']);
});

test('completion percentage and missing list', () => {
  const r = rules.completion([{ childId: 'a' }, { childId: 'b' }, { childId: 'c' }, { childId: 'd' }], ['a', 'c', 'x']);
  assert.equal(r.recorded, 2);
  assert.equal(r.completion, 50);
  assert.deepEqual(r.missing.map((m) => m.childId), ['b', 'd']);
});

test('fallback: Friday and Saturday are closed', () => {
  assert.equal(rules.fallbackIsOpen('2026-12-04', dates.isWeeklyOff), false); // Friday
  assert.equal(rules.fallbackIsOpen('2026-12-05', dates.isWeeklyOff), false); // Saturday
  assert.equal(rules.fallbackIsOpen('2026-12-06', dates.isWeeklyOff), true); // Sunday
});

test('ISO week range is Monday to Sunday', () => {
  assert.deepEqual(dates.isoWeekRange('2026-W49'), { from: '2026-11-30', to: '2026-12-06' });
});
