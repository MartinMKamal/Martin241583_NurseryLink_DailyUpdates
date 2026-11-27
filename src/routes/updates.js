'use strict';
// S1 Daily Updates: the three main functions and the other functions.
//  F1 Record a child's day (accepted only if the child is in the teacher's class,
//     the nursery is open (asks S2) and the child is not reported absent (asks S3);
//     one record per child per day; nap end after nap start).
//  F2 Draft -> Published workflow, same day corrections with an edit history.
//  F3 Missing updates checklist and class completion (uses S3 expected attendance).
//  Other: parent timeline with a date filter and the weekly summary.
const express = require('express');
const db = require('../lib/db');
const kms = require('../lib/kms');
const logger = require('../lib/logger');
const v = require('../lib/validate');
const { wrap } = require('../lib/web');
const { requireAuth, requireRole, assertChildAccess, assertClassAccess } = require('../lib/auth');
const { badRequest, conflict, notFound, dependencyFailed } = require('../lib/errors');
const dates = require('../lib/dates');
const rules = require('../services/rules');
const peers = require('../services/peers');

const router = express.Router();
const auth = requireAuth();
const teacher = requireRole('teacher');

const mealRule = { type: 'enum', values: rules.MEAL_VALUES, required: true };
const contentSchema = {
  meals: { type: 'object', required: true, fields: { breakfast: mealRule, lunch: mealRule, snack: mealRule } },
  napStart: { type: 'time' },
  napEnd: { type: 'time' },
  activities: { type: 'array', max: 10, items: { type: 'string', required: true, min: 1, max: 40 } },
  mood: { type: 'enum', values: rules.MOODS, required: true },
  notes: { type: 'string', max: 500 },
};
const SELECT_UPDATE = `SELECT id, child_id, class_id, update_date, status, meals, nap_start, nap_end, activities, mood,
  notes_ciphertext, absence_check, absence_flag, published_at, updated_at FROM daily_updates`;

async function toApi(row) {
  return {
    id: row.id,
    childId: row.child_id,
    classId: row.class_id,
    date: row.update_date,
    status: row.status,
    meals: row.meals,
    napStart: row.nap_start ? row.nap_start.slice(0, 5) : null,
    napEnd: row.nap_end ? row.nap_end.slice(0, 5) : null,
    activities: row.activities || [],
    mood: row.mood,
    notes: await kms.decrypt(row.notes_ciphertext),
    absenceCheck: row.absence_check,
    absenceFlag: row.absence_flag,
    publishedAt: row.published_at,
    updatedAt: row.updated_at,
  };
}

async function loadOwnUpdate(req, id) {
  const row = await db.one(`${SELECT_UPDATE} WHERE id = $1`, [id]);
  if (!row) throw notFound('Update not found.');
  await assertChildAccess(req, row.child_id);
  return row;
}

// ---------- F1: record a child's day ----------
router.post('/api/updates', auth, teacher,
  v.body({ childId: { type: 'uuid', required: true }, date: { type: 'date' }, ...contentSchema }),
  wrap(async (req, res) => {
    const b = req.body;
    const today = dates.cairoToday();
    if (b.date && b.date !== today) throw badRequest('VALIDATION_FAILED', 'Updates can only be recorded for today.', [{ field: 'date', issue: 'must be today' }]);
    if (!rules.napIsValid(b.napStart, b.napEnd)) throw badRequest('NAP_END_BEFORE_START', 'Nap end must be after nap start, and both must be given.');
    const classId = await assertChildAccess(req, b.childId);

    const open = await peers.isNurseryOpen(req, classId, today);
    if (!open.open) throw conflict('NURSERY_CLOSED', 'The nursery is closed today.');
    if (await db.one('SELECT 1 FROM daily_updates WHERE child_id = $1 AND update_date = $2', [b.childId, today])) {
      throw conflict('UPDATE_EXISTS', 'This child already has an update for today.');
    }
    const absence = await peers.absenceOn(req, b.childId, today);
    if (absence && absence.absent) throw conflict('CHILD_ABSENT', 'This child is reported absent today.');

    const row = await db.one(
      `INSERT INTO daily_updates (child_id, class_id, update_date, meals, nap_start, nap_end, activities, mood, notes_ciphertext, absence_check, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id, child_id, class_id, update_date, status, meals, nap_start, nap_end, activities, mood, notes_ciphertext, absence_check, absence_flag, published_at, updated_at`,
      [b.childId, classId, today, JSON.stringify(b.meals), b.napStart || null, b.napEnd || null, JSON.stringify(b.activities || []),
        b.mood, await kms.encrypt(b.notes), absence ? 'verified' : 'unverified', req.user.id],
    );
    await logger.audit('UPDATE_CREATED', req, { updateId: row.id, childId: b.childId });
    const body = { update: await toApi(row) };
    if (!absence) body.warning = 'The attendance service did not answer. The update was saved as a draft and will be checked again before publishing.';
    res.status(201).json(body);
  }));

// ---------- F2: edit or correct (edit history kept for corrections) ----------
router.put('/api/updates/:id', auth, teacher, v.params({ id: { type: 'uuid', required: true } }), v.body(contentSchema),
  wrap(async (req, res) => {
    const b = req.body;
    if (!rules.napIsValid(b.napStart, b.napEnd)) throw badRequest('NAP_END_BEFORE_START', 'Nap end must be after nap start, and both must be given.');
    const row = await loadOwnUpdate(req, req.params.id);
    const before = await toApi(row);
    if (row.status === 'Published' && !rules.canCorrect(row.update_date, dates.cairoToday())) {
      throw conflict('CORRECTION_WINDOW_CLOSED', 'A published update can only be corrected on the same day.');
    }
    const after = { meals: b.meals, napStart: b.napStart || null, napEnd: b.napEnd || null, activities: b.activities || [], mood: b.mood, notes: b.notes || null };
    const changes = rules.diffUpdate(before, after);
    const updated = await db.tx(async (t) => {
      const r = await t.query(
        `UPDATE daily_updates SET meals=$2, nap_start=$3, nap_end=$4, activities=$5, mood=$6, notes_ciphertext=$7, updated_at=now()
          WHERE id=$1 RETURNING id, child_id, class_id, update_date, status, meals, nap_start, nap_end, activities, mood, notes_ciphertext, absence_check, absence_flag, published_at, updated_at`,
        [row.id, JSON.stringify(after.meals), after.napStart, after.napEnd, JSON.stringify(after.activities), after.mood, await kms.encrypt(after.notes)],
      );
      if (row.status === 'Published' && changes.length) {
        await t.query('INSERT INTO update_edits (update_id, edited_by, changes) VALUES ($1,$2,$3)', [row.id, req.user.id, JSON.stringify(changes)]);
      }
      return r.rows[0];
    });
    await logger.audit(row.status === 'Published' ? 'UPDATE_CORRECTED' : 'UPDATE_EDITED', req, { updateId: row.id, changed: changes.map((c) => c.field) });
    res.json({ update: await toApi(updated), changes });
  }));

// Publish one draft. Unverified drafts are checked with S3 again first.
router.post('/api/updates/:id/publish', auth, teacher, v.params({ id: { type: 'uuid', required: true } }), wrap(async (req, res) => {
  const row = await loadOwnUpdate(req, req.params.id);
  if (row.status === 'Published') throw conflict('ALREADY_PUBLISHED', 'This update is already published.');
  if (row.absence_flag) throw conflict('CHILD_ABSENT', 'This child was reported absent for this day, so the draft cannot be published.');
  if (row.absence_check === 'unverified') {
    const absence = await peers.absenceOn(req, row.child_id, row.update_date);
    if (!absence) throw dependencyFailed('The attendance service did not answer, so this draft cannot be checked yet.');
    if (absence.absent) {
      await db.query('UPDATE daily_updates SET absence_flag = true, absence_check = $2 WHERE id = $1', [row.id, 'verified']);
      throw conflict('CHILD_ABSENT', 'This child is reported absent for this day.');
    }
  }
  const updated = await db.one(
    `UPDATE daily_updates SET status='Published', absence_check='verified', published_at=now(), updated_at=now()
      WHERE id=$1 AND status='Draft'
      RETURNING id, child_id, class_id, update_date, status, meals, nap_start, nap_end, activities, mood, notes_ciphertext, absence_check, absence_flag, published_at, updated_at`,
    [row.id],
  );
  if (!updated) throw conflict('ALREADY_PUBLISHED', 'This update is already published.');
  await logger.audit('UPDATE_PUBLISHED', req, { updateId: row.id });
  res.json({ update: await toApi(updated) });
}));

// Publish every ready draft of the class for a date.
router.post('/api/classes/:classId/updates/publish', auth, teacher,
  v.params({ classId: { type: 'uuid', required: true } }), v.body({ date: { type: 'date', required: true } }),
  wrap(async (req, res) => {
    await assertClassAccess(req, req.params.classId, { teacherOnly: true });
    const r = await db.query(
      `UPDATE daily_updates SET status='Published', published_at=now(), updated_at=now()
        WHERE class_id=$1 AND update_date=$2 AND status='Draft' AND absence_flag=false AND absence_check='verified'`,
      [req.params.classId, req.body.date],
    );
    const left = await db.one(
      "SELECT COUNT(*)::int AS n FROM daily_updates WHERE class_id=$1 AND update_date=$2 AND status='Draft'", [req.params.classId, req.body.date],
    );
    await logger.audit('CLASS_UPDATES_PUBLISHED', req, { classId: req.params.classId, date: req.body.date, published: r.rowCount });
    res.json({ published: r.rowCount, skipped: left.n });
  }));

router.delete('/api/updates/:id', auth, teacher, v.params({ id: { type: 'uuid', required: true } }), wrap(async (req, res) => {
  const row = await loadOwnUpdate(req, req.params.id);
  if (row.status !== 'Draft') throw conflict('ALREADY_PUBLISHED', 'Only drafts can be deleted.');
  await db.query("DELETE FROM daily_updates WHERE id=$1 AND status='Draft'", [row.id]);
  await logger.audit('UPDATE_DELETED', req, { updateId: row.id });
  res.status(204).end();
}));

router.get('/api/updates/:id/edits', auth, teacher, v.params({ id: { type: 'uuid', required: true } }), wrap(async (req, res) => {
  const row = await loadOwnUpdate(req, req.params.id);
  const edits = await db.many(
    `SELECT e.edited_at AS "editedAt", u.name AS "editedBy", e.changes
       FROM update_edits e JOIN users u ON u.id = e.edited_by WHERE e.update_id = $1 ORDER BY e.edited_at DESC`, [row.id],
  );
  res.json({ items: edits });
}));

module.exports = router;
