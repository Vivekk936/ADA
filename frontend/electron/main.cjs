// Electron main process. Two jobs, kept deliberately separate from the UI code:
//   1. Supervise the Python backend as a child process (start it, watch it,
//      restart it with backoff if it dies, kill it cleanly on quit).
//   2. Own the app window.
// The renderer never spawns or manages the backend — it only talks to it over
// HTTP, the same as it would to any other server.
const { app, BrowserWindow } = require('electron')
const { spawn } = require('node:child_process')
const http = require('node:http')
const path = require('node:path')
const fs = require('node:fs')

const isDev = !app.isPackaged
const BACKEND_PORT = 8000
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`
const BACKEND_DIR = path.join(__dirname, '..', '..', 'backend')
const ROOT_DIR = path.join(__dirname, '..', '..')
const MAX_RESTARTS = 5

function resolvePythonExe() {
  const relCandidates =
    process.platform === 'win32'
      ? [
          ['venv', 'Scripts', 'python.exe'],
          ['.venv', 'Scripts', 'python.exe'],
          ['backend', 'venv', 'Scripts', 'python.exe'],
        ]
      : [
          ['venv', 'bin', 'python'],
          ['.venv', 'bin', 'python'],
          ['backend', 'venv', 'bin', 'python'],
        ]
  for (const parts of relCandidates) {
    const candidate = path.join(ROOT_DIR, ...parts)
    if (fs.existsSync(candidate)) return candidate
  }
  return process.platform === 'win32' ? 'python' : 'python3'
}

const PYTHON_EXE = resolvePythonExe()

let backendProcess = null
let ownsBackend = false
let restartCount = 0
let mainWindow = null
let quitting = false

function isBackendRunning() {
  return new Promise((resolve) => {
    const req = http.get(`${BACKEND_URL}/health`, { timeout: 1000 }, (res) => {
      res.resume()
      resolve(res.statusCode >= 200 && res.statusCode < 500)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => {
      req.destroy()
      resolve(false)
    })
  })
}

function backendLogStream() {
  const logDir = path.join(BACKEND_DIR, 'ada_data')
  fs.mkdirSync(logDir, { recursive: true })
  return fs.createWriteStream(path.join(logDir, 'backend_process.log'), { flags: 'a' })
}

async function startBackend() {
  if (await isBackendRunning()) {
    console.log(`Ada backend already running at ${BACKEND_URL}; reusing existing instance.`)
    ownsBackend = false
    return
  }

  const logStream = backendLogStream()
  ownsBackend = true
  backendProcess = spawn(
    PYTHON_EXE,
    ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', String(BACKEND_PORT)],
    { cwd: BACKEND_DIR },
  )

  backendProcess.stdout.pipe(logStream)
  backendProcess.stderr.pipe(logStream)

  backendProcess.on('error', (err) => {
    if (quitting) return
    console.error(`Failed to spawn Ada backend (${PYTHON_EXE}):`, err)
    mainWindow?.webContents.send('backend-status', { status: 'crashed' })
  })

  backendProcess.on('exit', (code) => {
    if (quitting || !ownsBackend) return
    console.error(`Ada backend exited (code ${code}).`)
    if (restartCount >= MAX_RESTARTS) {
      console.error('Backend keeps crashing — giving up after', MAX_RESTARTS, 'restarts.')
      mainWindow?.webContents.send('backend-status', { status: 'crashed' })
      return
    }
    restartCount += 1
    const delayMs = Math.min(1000 * 2 ** restartCount, 15000) // exponential backoff, capped at 15s
    mainWindow?.webContents.send('backend-status', { status: 'restarting', attempt: restartCount })
    setTimeout(startBackend, delayMs)
  })
}

function stopBackend() {
  quitting = true
  if (ownsBackend && backendProcess && !backendProcess.killed) {
    backendProcess.kill()
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'Ada',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173')
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }
}

app.whenReady().then(() => {
  startBackend()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  stopBackend()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', stopBackend)
