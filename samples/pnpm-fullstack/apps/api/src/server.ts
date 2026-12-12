import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 3001);
buildApp()
  .listen({ port, host: '127.0.0.1' })
  .then(() => console.log(`API ready on http://localhost:${port}`))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
