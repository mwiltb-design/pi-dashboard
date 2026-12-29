import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const port = Number(process.env.PORT ?? 5173)
const backendPort = process.env.VITE_BACKEND_PORT ?? process.env.BACKEND_PORT ?? '4317'
const backend = `http://127.0.0.1:${backendPort}`

const customHosts = (process.env.DASHBOARD_ALLOWED_HOSTS ?? '')
  .split(',')
  .map((host) => host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/:.*$/, ''))
  .filter(host => /^[a-z0-9][a-z0-9.-]*$/.test(host))

const allowedHosts = [...new Set(['localhost', '127.0.0.1', ...customHosts])]

const proxy = {
  '/api': backend,
  '/plugin-assets': backend,
  '/ws': { target: backend, ws: true },
}

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port,
    allowedHosts,
    proxy,
  },
  preview: {
    host: '127.0.0.1',
    port,
    allowedHosts,
    proxy,
  },
})
