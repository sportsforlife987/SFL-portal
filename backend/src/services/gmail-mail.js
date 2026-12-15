const tokenCache = new WeakMap();

async function accessToken(config, send) {
  const cached = tokenCache.get(config);
  if (cached?.expiresAt > Date.now()) return cached.value;
  const response = await send('https://oauth2.googleapis.com/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token', client_id: config.clientId,
      client_secret: config.clientSecret, refresh_token: config.refreshToken
    })
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('Google token exchange failed with HTTP ' + response.status);
  }
  const token = await response.json();
  if (typeof token.access_token !== 'string' || !token.access_token ||
    !Number.isFinite(token.expires_in)) throw new Error('Google returned an invalid access token.');
  tokenCache.set(config, { value: token.access_token, expiresAt: Date.now() + (token.expires_in - 60) * 1000 });
  return token.access_token;
}

export async function sendGmail(config, message, send) {
  const subject = Buffer.from(message.subject, 'utf8').toString('base64');
  const content = Buffer.from(message.text.replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64');
  const mime = [
    'From: ' + message.from,
    'To: ' + message.to,
    ...(message.cc ? ['Cc: ' + message.cc] : []),
    'Subject: =?UTF-8?B?' + subject + '?=',
    'Date: ' + new Date(message.firstAttempt).toUTCString(),
    'Message-ID: <' + message.id + '@' + message.from.split('@')[1] + '>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    ...(content.match(/.{1,76}/g) ?? [])
  ].join('\r\n') + '\r\n';
  const response = await send('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: 'Bearer ' + await accessToken(config, send), 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(mime, 'utf8').toString('base64url') })
  });
  if (response.status === 401) tokenCache.delete(config);
  return response;
}
