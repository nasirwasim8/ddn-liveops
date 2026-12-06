// PM2 configuration for Linux GPU Lab Node
// Isolated PM2 process names: ddn-liveops-* (never touches ddn-vllm or ddn-kvc-*)
module.exports = {
  apps: [
    {
      name: 'ddn-liveops-backend',
      cwd: './backend',
      script: './venv/bin/uvicorn',
      args: 'main:app --host 0.0.0.0 --port 8010',
      interpreter: 'none',
      watch: false,
      autorestart: true,
      max_restarts: 20,
      restart_delay: 3000,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      out_file: '../logs/backend-out.log',
      error_file: '../logs/backend-err.log',
    },
    {
      name: 'ddn-liveops-frontend',
      cwd: './frontend',
      script: 'npm',
      args: 'run preview -- --port 5180 --host 0.0.0.0',
      watch: false,
      autorestart: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      out_file: '../logs/frontend-out.log',
      error_file: '../logs/frontend-err.log',
    },
  ],
};
