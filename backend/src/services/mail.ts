// Email goes out through Microsoft 365 (OAuth, no mailbox password) or, without those settings, through an SMTP server.
import nodemailer, { type SendMailOptions } from 'nodemailer';
import { config } from '../config/config.ts';

/** SMTP_URL: smtp://user:password@host:587 (STARTTLS) or smtps://user:password@host:465 (TLS). Encode special characters in the password. */
export function smtpOptions(value: string) {
  const u = new URL(value), secure = u.protocol === 'smtps:';
  return {
    host: u.hostname, port: Number(u.port) || (secure ? 465 : 587), secure,
    // Without this a mail server, or someone in between, could ask for an unencrypted connection.
    requireTLS: !secure && u.searchParams.get('tls') !== 'off',
    ...(u.username && { auth: { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) } }),
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  };
}

const microsoft = !!config.MICROSOFT_CLIENT_ID;
const failure = (code: string, message: string) => Object.assign(new Error(message), { code });

let token = { value: '', until: 0 };
/** An access token for this application. It lasts about an hour and is kept in memory only. */
async function accessToken() {
  if (token.until > Date.now()) return token.value;
  const r = await fetch(`https://login.microsoftonline.com/${config.MICROSOFT_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ client_id: config.MICROSOFT_CLIENT_ID, client_secret: config.MICROSOFT_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
  const a: any = await r.json().catch(() => ({}));
  // Microsoft's text names the cause, for example AADSTS7000222 for an expired client secret. It never holds the secret.
  if (!r.ok || !a.access_token) throw failure(/AADSTS\d+/.exec(a.error_description)?.[0] ?? `SIGN_IN_${r.status}`, `Microsoft sign-in failed: ${a.error_description ?? r.status}`);
  token = { value: a.access_token, until: Date.now() + (Number(a.expires_in) - 300) * 1000 };
  return token.value;
}

const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
async function sendWithMicrosoft(message: SendMailOptions) {
  const mailbox = /<([^<>]+)>\s*$/.exec(config.MAIL_FROM)?.[1] ?? config.MAIL_FROM.trim();
  // The complete message in MIME form, so it keeps our Message-ID.
  const mime = (await composer.sendMail(message)).message as Buffer;
  const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}/sendMail`, { method: 'POST', signal: AbortSignal.timeout(20_000),
    headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'text/plain' }, body: mime.toString('base64') });
  if (r.ok) return;
  // The next attempt signs in again, which also picks up permissions granted since.
  if (r.status === 401 || r.status === 403) token = { value: '', until: 0 };
  const { error }: any = await r.json().catch(() => ({}));
  throw failure(error?.code ?? `GRAPH_${r.status}`, `Microsoft answered ${r.status} ${error?.code ?? ''}: ${error?.message ?? ''}`);
}

const smtp = !microsoft && config.SMTP_URL ? nodemailer.createTransport(smtpOptions(config.SMTP_URL)) : null;
export const mailConfigured = () => microsoft || !!smtp;

/** A fixed id lets mail systems drop the copy if a message is ever sent twice. */
export async function sendMail(to: string, subject: string, text: string, id?: string) {
  const message = { from: config.MAIL_FROM, to, subject, text, ...(id && { messageId: `<gpms-${id}@${new URL(config.appUrl).hostname}>` }) };
  if (microsoft) await sendWithMicrosoft(message);
  else if (smtp) await smtp.sendMail(message);
  else throw new Error('Email is not configured');
}
