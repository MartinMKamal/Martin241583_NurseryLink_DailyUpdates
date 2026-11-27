'use strict';
// S1 queue forwarder. An SQS queue never delivers messages by itself, so this
// small Lambda takes each message from S1's absence events queue and hands it to
// S1's internal load balancer, which spreads it across the S1 Lambda instances:
//   SQS queue -> forwarder -> S1 load balancer -> S1 Lambda instances
// A message that fails is retried; after 3 tries SQS moves it to the dead letter queue.
const { internalKey } = require('./src/lib/config');

exports.handler = async (event) => {
  const key = await internalKey();
  const failures = [];
  for (const record of event.Records || []) {
    try {
      const res = await fetch(`${process.env.S1_URL}/internal/absence-events`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-key': key, 'x-request-id': record.messageId },
        body: record.body,
        signal: AbortSignal.timeout(5000),
      });
      if (res.status >= 500) throw new Error(`S1 returned ${res.status}`);
      if (res.status >= 400) {
        // A malformed message will never succeed: log it and let it go to the DLQ after retries.
        throw new Error(`S1 rejected the message (${res.status})`);
      }
      console.log(JSON.stringify({ level: 'info', service: 'forwarder', event: 'ABSENCE_EVENT_FORWARDED', messageId: record.messageId }));
    } catch (e) {
      console.log(JSON.stringify({ level: 'warn', service: 'forwarder', event: 'FORWARD_FAILED', messageId: record.messageId, reason: e.message }));
      failures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures: failures };
};
