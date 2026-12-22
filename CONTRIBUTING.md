# Contributing to Ada

Thank you for contributing to Ada!

## Local Setup

1. Copy `.env.example` to `.env` and add your `NVIDIA_API_KEY`.
2. Create a Python 3.11+ virtual environment and install backend dependencies:
   ```bash
   python -m venv venv
   pip install -r requirements.txt
   ```
3. Install frontend dependencies:
   ```bash
   cd frontend
   npm install
   ```
4. Launch both services:
   ```bash
   python run_app.py
   ```

## Before Opening a Pull Request

Run these checks locally:

```bash
# Frontend
cd frontend
npm run lint
npm run build
node --check electron/main.cjs
node --check electron/preload.cjs

# Backend
cd ../backend
python harness.py
python test_smoke.py
python test_audit_enhancements.py
```

Please make sure no secrets (`.env`), virtual environments (`venv/`), build outputs (`frontend/dist/`), or local data (`backend/ada_data/`) are committed.
