import { defineConfig, loadEnv } from 'vite'
import tailwindcss from '@tailwindcss/vite'

// Proxy chat khusus dev lokal. Kunci NVIDIA dibaca di sisi server
// Vite saja dan disuntikkan ke permintaan keluar, jadi kunci tidak
// pernah masuk bundle klien. Nama yang dianjurkan NVIDIA_API_KEY.
// Nama lama VITE_NVIDIA_API_KEY masih diterima di lokal supaya .env
// yang sudah ada tetap jalan, tetapi jangan pasang nama VITE_ itu
// di Cloudflare karena awalan VITE_ berarti ikut ke klien.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const nvidiaApiKey = env.NVIDIA_API_KEY || env.VITE_NVIDIA_API_KEY || ''

  return {
    // Hanya env publik ini yang boleh masuk klien. Tanpa batas ini
    // Vite menyuntikkan seluruh objek import.meta.env ke modul dev,
    // termasuk VITE_NVIDIA_API_KEY lama dari .env lokal.
    envPrefix: ['VITE_FIREBASE_', 'VITE_WEATHER_', 'VITE_GEO_'],
    plugins: [tailwindcss()],
    server: {
      proxy: {
        '/api/nvidia': {
          target: 'https://integrate.api.nvidia.com',
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api\/nvidia/, '/v1'),
          secure: true,
          configure: (proxy) => {
            proxy.on('proxyReq', (proxyReq, req, res) => {
              if (req.method !== 'POST' || !req.url.includes('/chat/completions')) {
                res.statusCode = 403
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify({ error: { message: 'Permintaan tidak diizinkan.' } }))
                return
              }
              const contentLength = parseInt(req.headers['content-length'] || '0', 10)
              if (contentLength > 8 * 1024 * 1024) {
                res.statusCode = 413
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify({ error: { message: 'Isi permintaan terlalu besar.' } }))
                return
              }
              if (!nvidiaApiKey) {
                res.statusCode = 500
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify({
                  error: { message: 'Kunci NVIDIA belum dipasang di environment lokal.' },
                }))
                return
              }
              proxyReq.setHeader('Authorization', `Bearer ${nvidiaApiKey}`)
            })

            proxy.on('error', (err, req, res) => {
              if (res && !res.headersSent) {
                res.statusCode = 502
                res.setHeader('Content-Type', 'application/json')
                res.end(JSON.stringify({
                  error: { message: 'Layanan AI tidak bisa dihubungi. Coba lagi nanti.' },
                }))
              }
            })
          },
        },
      },
    },
  }
})
