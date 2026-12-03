import nodemailer from 'nodemailer';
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
const transport = config.SMTP_URL ? nodemailer.createTransport(smtpOptions(config.SMTP_URL)) : null;
export const mailConfigured = () => !!transport;

/** A fixed id lets mail systems drop the copy if a message is ever sent twice. */
export async function sendMail(to: string, subject: string, text: string, id?: string) {
  if (!transport) throw new Error('SMTP is not configured');
  await transport.sendMail({ from: config.MAIL_FROM, to, subject, text, ...(id && { messageId: `<gpms-${id}@${new URL(config.appUrl).hostname}>` }) });
}
