# Ada Frontend

React 19 + TypeScript + Tailwind CSS v4 frontend with an Electron desktop shell, connected to the FastAPI backend at `http://127.0.0.1:8000`.

## Scripts

- `npm run dev` — Starts the Vite dev server (`http://localhost:5173`) and Electron window.
- `npm run build` — Type-checks (`tsc -b`) and builds production assets into `dist/`.
- `npm run electron:build` — Builds the frontend and packages the Electron app.
- `npm run lint` — Runs `oxlint`.
- `npm run preview` — Previews the production build locally.

## Backend Connection

- Default backend URL: `http://127.0.0.1:8000`
- Override for Vite dev/build via `VITE_BACKEND_URL` in `.env` (or `frontend/.env`).
- Electron (`electron/main.cjs`) detects an already-running backend on `/health` and reuses it; otherwise it spawns `uvicorn server:app --host 127.0.0.1 --port 8000` using `venv`, `.venv`, `backend/venv`, or system Python.
