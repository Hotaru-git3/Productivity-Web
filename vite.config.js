import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  // Hanya env publik ini yang boleh masuk klien. Tanpa batas ini
  // Vite menyuntikkan seluruh objek import.meta.env ke modul dev,
  // termasuk kunci lama apa pun yang masih ada di .env lokal.
  envPrefix: ['VITE_FIREBASE_'],
  plugins: [tailwindcss()],
})
