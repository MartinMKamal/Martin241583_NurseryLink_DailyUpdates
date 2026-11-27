'use strict';
// AWS Lambda entry point for S1. serverless-http turns both API Gateway (REST)
// events and Application Load Balancer events into normal Express requests.
const serverless = require('serverless-http');
const { buildApp } = require('./src/app');

let handler;

exports.handler = async (event, context) => {
  context.callbackWaitsForEmptyEventLoop = false;
  if (!handler) {
    handler = serverless(buildApp(), {
      request(req, ev) { req.lambdaEvent = ev; },
    });
  }
  return handler(event, context);
};
