'use strict';
// Internal route, reachable ONLY through S1's internal load balancer (it has no
// API Gateway route, so the browser can never call it) and only with the internal
// key. The SQS queue's messages arrive here through the queue forwarder:
//   S3 -> SNS topic -> SQS queue -> forwarder -> S1 load balancer -> S1 Lambda instances
// AbsenceReported flags any draft for that child on those dates; AbsenceCancelled
// removes the flag. Each event is handled once only (processed_events).
const express = require('express');
const db = require('../lib/db');
const logger = require('../lib/logger');
const v = require('../lib/validate');
const { wrap } = require('../lib/web');
const { requireInternal } = require('../lib/auth');

const router = express.Router();

router.post('/internal/absence-events', requireInternal(), v.body({
  type: { type: 'enum', values: ['AbsenceReported', 'AbsenceCancelled'], required: true },
  version: { type: 'int', required: true, min: 1, max: 1 },
  eventId: { type: 'uuid', required: true },
  occurredAt: { type: 'datetime', required: true },
  absence: {
    type: 'object', required: true, fields: {
      id: { type: 'uuid', required: true },
      childId: { type: 'uuid', required: true },
      classId: { type: 'uuid', required: true },
      startDate: { type: 'date', required: true },
      endDate: { type: 'date', required: true },
      status: { type: 'enum', values: ['Reported', 'Acknowledged', 'Cancelled'], required: true },
    },
  },
}), wrap(async (req, res) => {
  const { type, eventId, absence } = req.body;
  const result = await db.tx(async (t) => {
    const first = await t.query('INSERT INTO processed_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING event_id', [eventId]);
    if (!first.rowCount) return { duplicate: true, changed: 0 };
    const flag = type === 'AbsenceReported';
    const r = await t.query(
      `UPDATE daily_updates SET absence_flag = $4, updated_at = now()
        WHERE child_id = $1 AND update_date BETWEEN $2 AND $3 AND status = 'Draft'`,
      [absence.childId, absence.startDate, absence.endDate, flag],
    );
    return { duplicate: false, changed: r.rowCount };
  });
  logger.info('ABSENCE_EVENT_HANDLED', { requestId: req.requestId, eventId, type, ...result });
  res.json(result);
}));

module.exports = router;
