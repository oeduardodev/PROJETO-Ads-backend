import { createServerApp } from '../apps/api/dist/serverless.js';

let server;
export default async function handler(req, res) {
  server ??= createServerApp();
  return (await server)(req, res);
}
