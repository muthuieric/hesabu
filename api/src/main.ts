import 'reflect-metadata';
import { createApp } from './app';
import { env } from './env';

createApp().then(async (app) => {
  await app.listen(env.port, env.host);
  console.log(`Hesabu is running on http://${env.host === '0.0.0.0' ? 'localhost' : env.host}:${env.port}`);
});
