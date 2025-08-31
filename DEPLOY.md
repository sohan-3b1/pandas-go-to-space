Deployment Guide

Overview
- Stack: Node.js + Express + oracledb + static frontend in backend/public
- Best target: Ubuntu VM with Oracle Instant Client (and Oracle XE or external Oracle DB)

1) VM Setup (Ubuntu 22.04)
- Install Node 18 LTS, build tools
  - sudo apt update && sudo apt install -y curl gnupg build-essential
  - curl -fsSL https://deb.nodesource.com/setup_18.x | sudo -E bash -
  - sudo apt install -y nodejs

- Install Oracle Instant Client (Basic or Basic Lite)
  - sudo apt install -y unzip libaio1
  - sudo mkdir -p /opt/oracle && cd /opt/oracle
  - wget <instantclient-basiclite.zip from oracle.com>
  - sudo unzip instantclient-basiclite-*.zip
  - sudo ln -s instantclient_* instantclient
  - echo "/opt/oracle/instantclient" | sudo tee /etc/ld.so.conf.d/oracle-instantclient.conf
  - sudo ldconfig
  - export LD_LIBRARY_PATH=/opt/oracle/instantclient:$LD_LIBRARY_PATH
  - (persist in /etc/environment or PM2 env)

- (Optional) Oracle XE locally
  - Install Oracle XE 21c and ensure connect string (e.g., localhost/XEPDB1)
  - Create schema and run sql_bundle_with_exercises/full_game_setup.sql

- Nginx (reverse proxy + TLS)
  - sudo apt install -y nginx
  - sudo apt install -y certbot python3-certbot-nginx (for HTTPS)

2) Upload the project
- Place repo at /var/www/pandas
- cd /var/www/pandas/backend
- npm ci (or npm install)

3) Environment configuration
- The backend reads these env vars:
  - PORT: default 3000
  - DB_USER, DB_PASSWORD, DB_CONNECT
  - TEACHER_PASSWORD
  - COOKIE_SECURE: 'true' when serving over HTTPS
  - LD_LIBRARY_PATH: /opt/oracle/instantclient

4) Run with PM2
- cd /var/www/pandas/backend
- pm2 start ecosystem.config.js
- pm2 save
- pm2 startup systemd (follow instructions)

5) Nginx reverse proxy
Example /etc/nginx/sites-available/pandas:
```
server {
  listen 80;
  server_name api.example.com;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```
- sudo ln -s /etc/nginx/sites-available/pandas /etc/nginx/sites-enabled/pandas
- sudo nginx -t && sudo systemctl reload nginx
- sudo certbot --nginx -d api.example.com
- Set env COOKIE_SECURE=true once HTTPS is working

6) Verify
- pm2 status -> pandas-backend online
- curl -I https://api.example.com -> 200
- Visit https://api.example.com (index page), test student/teacher flows

Notes
- If using Oracle Autonomous DB: install wallet, set TNS_ADMIN to wallet dir, set DB_CONNECT to wallet alias.
- If your buttons/styles differ per page, you can centralize styles in backend/public/style.css (already done).

