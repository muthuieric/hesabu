import { existsSync } from 'node:fs';

// Node reads .env itself, so no extra package is needed.
if (existsSync('.env')) process.loadEnvFile('.env');

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name}. Copy .env.example to .env and fill it in.`);
  return v;
}

export const env = {
  /** Restricted role the API uses. Must be hesabu_app. */
  get databaseUrl() {
    return need('DATABASE_URL');
  },
  /** Database owner. Only used for migrations. */
  get adminDatabaseUrl() {
    return need('ADMIN_DATABASE_URL');
  },
  port: Number(process.env.PORT ?? 4000),
  /** On your own computer, only this computer can open it. Docker and servers use 0.0.0.0. */
  host: process.env.HOST ?? (process.env.NODE_ENV === 'production' ? '0.0.0.0' : 'localhost'),
  /** Where to send email through, such as smtp://user:password@smtp.example.com:587. Empty turns email off. */
  get smtpUrl() {
    return process.env.SMTP_URL ?? '';
  },
  get mailFrom() {
    return process.env.MAIL_FROM ?? '';
  },
  /** The public address of this app, such as https://books.example.com. Safaricom sends payment messages here. */
  get publicUrl() {
    return (process.env.PUBLIC_URL ?? '').replace(/\/+$/, '');
  },
  /** Decides what "today" is for recurring invoices. */
  timeZone: process.env.BUSINESS_TIMEZONE ?? 'Africa/Nairobi',
  /** How long a report may be kept in memory when nothing changes. 0 turns this off, which is needed if you run several copies of the server. */
  get cacheSeconds() {
    return Number(process.env.CACHE_SECONDS ?? 60);
  },
  /** Requests a minute: from one address, by one person, and changes by one person. */
  get perAddress() {
    return Number(process.env.RATE_PER_ADDRESS ?? 1500);
  },
  get perPerson() {
    return Number(process.env.RATE_PER_PERSON ?? 600);
  },
  get changesPerPerson() {
    return Number(process.env.RATE_CHANGES ?? 150);
  },
  /** Lets anyone create an account. Off by default: people join by invitation. */
  get openSignUp() {
    return process.env.OPEN_SIGNUP === 'true';
  },
  /** An email address or WhatsApp number, shown to visitors who want an invitation. */
  get contact() {
    return process.env.CONTACT ?? '';
  },
  /** Who offers this service, for the terms and the privacy page: a company or a person. */
  get operatorName() {
    return process.env.OPERATOR_NAME ?? '';
  },
  get operatorAddress() {
    return process.env.OPERATOR_ADDRESS ?? '';
  },
  /** Whether strangers may reach this server, going by its public address. */
  get isPublic() {
    return !!this.publicUrl && !/^https?:\/\/(localhost|127\.|\[::1\])/.test(this.publicUrl);
  },
  /** How many megabytes of receipts and papers one business may keep. */
  get filesMb() {
    return Number(process.env.FILES_MB ?? 1024);
  },
  production: process.env.NODE_ENV === 'production',
  /** Set to false only when serving plain HTTP on a private machine. */
  secureCookie: (process.env.COOKIE_SECURE ?? (process.env.NODE_ENV === 'production' ? 'true' : 'false')) === 'true',
};
