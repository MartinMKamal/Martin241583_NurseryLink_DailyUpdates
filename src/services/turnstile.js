'use strict';
// Cloudflare Turnstile: the bot check on the login and register forms.
// The widget in the browser produces a token; S1 asks Cloudflare whether it is real.
// The secret key lives only in S1's Secrets Manager secret.
const { secret } = require('../lib/config');

async function verify(token, remoteIp) {
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  const s = await secret();
  const form = new URLSearchParams();
  form.set('secret', s.turnstileSecret || '');
  form.set('response', token);
  if (remoteIp) form.set('remoteip', remoteIp);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', body: form, signal: AbortSignal.timeout(5000),
  });
  const data = await res.json();
  return data.success === true;
}

module.exports = { verify };
