// pm2 process for the backend. cwd must be backend/ so it finds .env.
module.exports = {
  apps: [
    {
      name: 'marketatlas-backend',
      cwd: __dirname + '/../backend',
      script: 'dist/main.js',
      max_memory_restart: '400M',
    },
  ],
};
