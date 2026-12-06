// PM2 configuration for Windows + WSL development
// Isolated PM2 process names: ddn-liveops-* (never touches ddn-vllm or ddn-kvc-*)
module.exports = {
  apps: [
    {
      name: 'ddn-liveops-backend',
      script: 'cmd',
      args: '/c "wsl -e bash -c \\"cd /mnt/c/DDN/AI-Dev/Projects/Infinia-Ops/backend && python3 -m uvicorn main:app --host 0.0.0.0 --port 8010\\""',
      cwd: 'C:\\DDN\\AI-Dev\\Projects\\Infinia-Ops',
      interpreter: 'none',
      watch: false,
      autorestart: true,
      max_restarts: 10,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
    },
    {
      name: 'ddn-liveops-frontend',
      script: 'cmd',
      args: '/c "cd /d C:\\DDN\\AI-Dev\\Projects\\Infinia-Ops\\frontend && npm run dev -- --port 5180 --host"',
      cwd: 'C:\\DDN\\AI-Dev\\Projects\\Infinia-Ops\\frontend',
      interpreter: 'none',
      watch: false,
      autorestart: true,
      log_date_format: 'YYYY-MM-DD HH:mm:ss',
      env: { NODE_ENV: 'development' },
    },
  ],
};
