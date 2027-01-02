import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  base: './',
  // Disable Vite DevTools overlay/RPC in dev (removes the bottom-left "Unauthorized" dock warning and dev overhead)
  devtools: false,
})
