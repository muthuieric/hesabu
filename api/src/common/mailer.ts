import { createTransport } from 'nodemailer';
import { env } from '../env';

export const canEmail = () => !!env.smtpUrl && !!env.mailFrom;
export const transport = () => createTransport(env.smtpUrl, { connectionTimeout: 15_000, socketTimeout: 30_000 } as object);
/** A plain message from Hesabu itself, such as a password link. Documents to customers go through Mail instead. */
export const sendPlain = (to: { name: string; address: string }, subject: string, text: string) =>
  transport().sendMail({ from: { name: 'Hesabu', address: env.mailFrom }, to, subject, text });
