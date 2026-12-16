// pm2 process for the backend. cwd must be backend/ so it finds .env.
module.exports = {
  apps: [
    {
      name: 'marketatlas-backend',
      cwd: __dirname + '/../backend',
      script: 'dist/main.js',
      max_memory_restart: '400M',
      // Production: the chat uses the Anthropic API (backend/src/llm/backend.ts).
      // Needs ANTHROPIC_API_KEY in .env.
      env: { NODE_ENV: 'production' },
    },
  ],
};
