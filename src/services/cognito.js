'use strict';
// Amazon Cognito user pool (owned by S1). Passwords are stored and checked by
// Cognito, and Cognito signs the tokens: the team never stores a password hash or
// a signing key. The updates role may call these admin actions on THIS pool only.
const {
  CognitoIdentityProviderClient, AdminCreateUserCommand, AdminSetUserPasswordCommand,
  AdminAddUserToGroupCommand, AdminInitiateAuthCommand, AdminUserGlobalSignOutCommand, AdminDeleteUserCommand,
} = require('@aws-sdk/client-cognito-identity-provider');
const { awsOptions, env } = require('../lib/config');

let client;
const c = () => (client = client || new CognitoIdentityProviderClient(awsOptions()));
const pool = () => env('USER_POOL_ID');
const appClient = () => env('USER_POOL_CLIENT_ID');

async function createParent(email, password, name) {
  const out = await c().send(new AdminCreateUserCommand({
    UserPoolId: pool(),
    Username: email,
    MessageAction: 'SUPPRESS',
    UserAttributes: [
      { Name: 'email', Value: email },
      { Name: 'email_verified', Value: 'true' },
      { Name: 'name', Value: name },
    ],
  }));
  const sub = (out.User.Attributes || []).find((a) => a.Name === 'sub');
  try {
    await c().send(new AdminSetUserPasswordCommand({ UserPoolId: pool(), Username: email, Password: password, Permanent: true }));
    await c().send(new AdminAddUserToGroupCommand({ UserPoolId: pool(), Username: email, GroupName: 'Parents' }));
  } catch (e) {
    await deleteUser(email).catch(() => {});
    throw e;
  }
  return sub ? sub.Value : out.User.Username;
}

async function deleteUser(email) { return c().send(new AdminDeleteUserCommand({ UserPoolId: pool(), Username: email })); }

async function login(email, password) {
  const out = await c().send(new AdminInitiateAuthCommand({
    UserPoolId: pool(), ClientId: appClient(), AuthFlow: 'ADMIN_USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: email, PASSWORD: password },
  }));
  return out.AuthenticationResult;
}

async function refresh(refreshToken) {
  const out = await c().send(new AdminInitiateAuthCommand({
    UserPoolId: pool(), ClientId: appClient(), AuthFlow: 'REFRESH_TOKEN_AUTH',
    AuthParameters: { REFRESH_TOKEN: refreshToken },
  }));
  return out.AuthenticationResult;
}

async function signOutEverywhere(email) {
  return c().send(new AdminUserGlobalSignOutCommand({ UserPoolId: pool(), Username: email }));
}

module.exports = { createParent, deleteUser, login, refresh, signOutEverywhere };
