// pm2 process for the backend. cwd must be source/ so it finds .env.
module.exports = {
  apps: [
    {
      name: 'marketatlas-source',
      cwd: __dirname + '/../source',
      script: 'dist/main.js',
      max_memory_restart: '400M',
    },
  ],
};
