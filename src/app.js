'use strict';
// S1 Daily Updates (owner: Martin Matta). Also hosts the shared login.
// The same Express app runs locally (server.js) and in AWS Lambda (lambda.js),
// behind API Gateway (browser traffic) and behind S1's internal load balancer
// (calls from other services and the SQS queue forwarder).
const express = require('express');
const { base, notFound, errorHandler } = require('./lib/web');

function buildApp() {
  const app = express();
  base(app);
  app.use(require('./routes/auth'));
  app.use(require('./routes/children'));
  app.use(require('./routes/updates'));
  app.use(require('./routes/internal'));
  app.use(notFound());
  app.use(errorHandler());
  return app;
}

module.exports = { buildApp };
