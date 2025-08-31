module.exports = {
  apps: [
    {
      name: 'pandas-backend',
      script: 'index.js',
      cwd: __dirname,
      env: {
        NODE_ENV: 'production',
        PORT: process.env.PORT || 3000,
        DB_USER: process.env.DB_USER || 'system',
        DB_PASSWORD: process.env.DB_PASSWORD || 'change_me',
        DB_CONNECT: process.env.DB_CONNECT || 'localhost/XEPDB1',
        TEACHER_PASSWORD: process.env.TEACHER_PASSWORD || 'admin123',
        COOKIE_SECURE: process.env.COOKIE_SECURE || 'false',
        LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH || ''
      }
    }
  ]
};

