const crypto = require('node:crypto');

function wrapBase64(buffer) {
  const b64 = buffer.toString('base64');
  const lines = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join('\r\n');
}

function generateEmailDraftEml({ to = '', subject, bodyText, attachments = [] }) {
  const boundary = `----=_CookiesReward_${crypto.randomBytes(12).toString('hex')}`;
  const cleanTo = String(to || '').replace(/[\r\n]+/g, '').trim();
  const cleanSubject = String(subject || 'Cookies Reward Center - Customer Balances Report')
    .replace(/[\r\n]+/g, ' ')
    .trim();

  const headers = [
    `X-Unsent: 1`,
    `From: Cookies Reward Center <rewards@cookies.local>`,
    cleanTo ? `To: ${cleanTo}` : `To: `,
    `Subject: ${cleanSubject}`,
    `Date: ${new Date().toUTCString()}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];

  const parts = [
    `--${boundary}`,
    `Content-Type: text/plain; charset="utf-8"`,
    `Content-Transfer-Encoding: 7bit`,
    ``,
    String(bodyText || '').replace(/\r?\n/g, '\r\n'),
  ];

  for (const att of attachments) {
    parts.push(
      `--${boundary}`,
      `Content-Type: ${att.contentType}; name="${att.filename}"`,
      `Content-Transfer-Encoding: base64`,
      `Content-Disposition: attachment; filename="${att.filename}"`,
      ``,
      wrapBase64(att.buffer)
    );
  }

  parts.push(`--${boundary}--`, ``);

  return Buffer.from([...headers, '', ...parts].join('\r\n'), 'utf8');
}

module.exports = {
  generateEmailDraftEml,
};
