'use strict';
// API Gateway Lambda authorizer (TOKEN type), owned by S1.
// Checks the Cognito access token against the user pool's public keys (JWKS)
// before ANY protected route runs. Missing or invalid -> API Gateway returns 401.
// Runs with its own IAM role that can only write its logs: it reaches no secret
// and no data, because it is the most exposed function.
const { verifyAccessToken } = require('./src/lib/auth');

function policy(principalId, effect, methodArn, context) {
  // Allow every route of this API stage, so a cached result works for all routes.
  const [arnBase, apiId, stage] = [methodArn.split(':').slice(0, 5).join(':'), ...methodArn.split(':')[5].split('/').slice(0, 2)];
  return {
    principalId,
    policyDocument: {
      Version: '2012-10-17',
      Statement: [{ Action: 'execute-api:Invoke', Effect: effect, Resource: `${arnBase}:${apiId}/${stage}/*` }],
    },
    context,
  };
}

exports.handler = async (event) => {
  const header = event.authorizationToken || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw new Error('Unauthorized');
  try {
    const payload = await verifyAccessToken(token);
    console.log(JSON.stringify({ level: 'info', service: 'authorizer', event: 'TOKEN_ACCEPTED', userId: payload.sub }));
    return policy(payload.sub, 'Allow', event.methodArn, { userId: payload.sub });
  } catch (e) {
    console.log(JSON.stringify({ level: 'warn', service: 'authorizer', event: 'TOKEN_REJECTED', reason: e.message }));
    throw new Error('Unauthorized');
  }
};
