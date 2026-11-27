'use strict';
// Children: a parent links another child with the child code the nursery gave them
// (at most 2 parents per child); parents list their own children, teachers their class.
const express = require('express');
const db = require('../lib/db');
const logger = require('../lib/logger');
const v = require('../lib/validate');
const { wrap } = require('../lib/web');
const { requireAuth, requireRole } = require('../lib/auth');
const { badRequest, conflict } = require('../lib/errors');

const router = express.Router();

router.post('/api/children/link', requireAuth(), requireRole('parent'),
  v.body({ childCode: { type: 'string', required: true, pattern: /^[A-Za-z0-9]{6}$/ } }),
  wrap(async (req, res) => {
    const code = req.body.childCode.toUpperCase();
    const child = await db.one(
      `SELECT c.id, c.name, c.class_id AS "classId",
              (SELECT COUNT(*)::int FROM parent_child pc WHERE pc.child_id = c.id) AS parents,
              EXISTS (SELECT 1 FROM parent_child pc WHERE pc.child_id = c.id AND pc.parent_id = $2) AS mine
         FROM children c WHERE c.child_code = $1`, [code, req.user.id],
    );
    if (!child) throw badRequest('CHILD_CODE_INVALID', 'This child code is not valid.');
    if (child.mine) throw conflict('ALREADY_LINKED', 'This child is already linked to your account.');
    if (child.parents >= 2) throw badRequest('CHILD_CODE_INVALID', 'This child code is not valid.');
    await db.query('INSERT INTO parent_child (parent_id, child_id) VALUES ($1,$2)', [req.user.id, child.id]);
    await logger.audit('CHILD_LINKED', req, { childId: child.id });
    res.status(201).json({ child: { id: child.id, name: child.name, classId: child.classId } });
  }));

router.get('/api/children', requireAuth(), wrap(async (req, res) => {
  const rows = req.user.role === 'parent'
    ? await db.many(
      `SELECT c.id, c.name, c.date_of_birth AS "dateOfBirth", c.class_id AS "classId"
         FROM parent_child pc JOIN children c ON c.id = pc.child_id WHERE pc.parent_id = $1 ORDER BY c.name`, [req.user.id],
    )
    : await db.many(
      'SELECT id, name, date_of_birth AS "dateOfBirth", class_id AS "classId" FROM children WHERE class_id = $1 ORDER BY name',
      [req.user.classId],
    );
  res.json({ items: rows });
}));

module.exports = router;
