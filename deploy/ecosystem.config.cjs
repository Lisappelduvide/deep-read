// PM2 Ecosystem Configuration for DeepRead
// Usage: pm2 start deploy/ecosystem.config.cjs

const path = require('path');

const APP_ROOT = '/opt/deepread/app';
const ENV_FILE = path.join(APP_ROOT, '.env');

module.exports = {
  apps: [
    {
      name: 'deepread',
      script: 'backend/server.js',
      cwd: APP_ROOT,
      env_file: ENV_FILE,
      env: {
        NODE_ENV: 'production',
        HOST: '127.0.0.1',
        PORT: 3000,
        DATABASE_PATH: '/data/deepread/app.db',
        GUEST_DATABASE_PATH: '/data/deepread/guest.db',
        UPLOADS_PATH: '/data/deepread/uploads',
        // Application drains requests first; PM2 must allow a longer grace period.
        SHUTDOWN_TIMEOUT_MS: 4000,
        // Proxy configuration for outbound requests (e.g., downloading remote images)
        // Uppercase (standard for Node.js fetch, axios, etc.)
        HTTP_PROXY: 'http://127.0.0.1:7890',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        ALL_PROXY: 'http://127.0.0.1:7890',
        // Lowercase (some libraries/tools use lowercase)
        http_proxy: 'http://127.0.0.1:7890',
        https_proxy: 'http://127.0.0.1:7890',
        all_proxy: 'http://127.0.0.1:7890',
      },
      // Restart if memory exceeds 500MB
      max_memory_restart: '500M',
      // Restart delay on crash
      restart_delay: 3000,
      // Max restarts in a 60s window before stopping
      max_restarts: 10,
      min_uptime: '10s',
      // Logging
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      out_file: '/data/deepread/logs/deepread-out.log',
      error_file: '/data/deepread/logs/deepread-error.log',
      // Wait for app to be ready
      wait_ready: false,
      listen_timeout: 5000,
      kill_timeout: 6000, // > SHUTDOWN_TIMEOUT_MS (4000) so graceful exit wins
    },
  ],
};