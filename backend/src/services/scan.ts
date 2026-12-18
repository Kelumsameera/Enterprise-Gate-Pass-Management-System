// Malware scanning of uploads. Optional: set CLAMAV_URL (tcp://host:3310) to a clamd server and every file is
// scanned before it is stored. When a scanner is configured but cannot answer, the upload is refused (fail closed).
import { connect } from 'node:net';
import { config } from '../config/config.ts';
import { AppError } from '../utils/errors.ts';

export const scannerConfigured = () => !!config.CLAMAV_URL;

/** Sends the file to clamd with the INSTREAM command and returns its one-line answer. */
function clamd(file: Buffer, url: URL, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: url.hostname, port: Number(url.port || 3310) });
    const chunks: Buffer[] = [];
    socket.setTimeout(timeoutMs, () => socket.destroy(new Error('scanner timeout')));
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      for (let i = 0; i < file.length; i += 64 * 1024) {
        const part = file.subarray(i, i + 64 * 1024), size = Buffer.alloc(4);
        size.writeUInt32BE(part.length);
        socket.write(size); socket.write(part);
      }
      socket.write(Buffer.alloc(4)); // a zero-length chunk ends the stream
    });
    socket.on('data', (d: Buffer) => chunks.push(d));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim()));
    socket.on('error', reject);
  });
}

/** What the scanner says. `virus` is the name it found, null for a clean file. No answer: undefined. */
export async function scanFile(file: Buffer): Promise<{ virus: string | null } | undefined> {
  const answer = await clamd(file, new URL(config.CLAMAV_URL)).catch(() => null);
  if (answer?.endsWith('OK')) return { virus: null };
  if (answer?.endsWith('FOUND')) return { virus: answer.replace(/^stream: /, '').replace(/ FOUND$/, '').slice(0, 100) };
}
/** Throws when the file is infected, or when a configured scanner gives no clear answer. Does nothing without a scanner. */
export async function scanUpload(file: Buffer) {
  if (!config.CLAMAV_URL) return { scanned: false as const };
  const found = await scanFile(file);
  if (found?.virus === null) return { scanned: true as const };
  if (found) throw new AppError(422, 'INFECTED', 'This file was refused by the virus scanner.');
  throw new AppError(503, 'SCANNER_UNAVAILABLE', 'Files cannot be checked for viruses right now. Try again shortly.');
}
