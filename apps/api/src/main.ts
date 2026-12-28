import { createApp } from './bootstrap.js';

const { app, config } = await createApp();
await app.listen(config.port, config.host);
