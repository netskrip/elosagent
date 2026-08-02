import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Must stay in sync with FRONTEND_PORT in backend/src/security.ts: the backend
// allow-lists this exact origin and nothing else.
const FRONTEND_PORT = 3105;

export default defineConfig({
  plugins: [react()],
  server: {
    port: FRONTEND_PORT,
    // strictPort: fail loudly on a busy port. Vite used to drift to the next
    // free one (3105 → 3106 → …), producing an origin the backend does not
    // trust and an unexplained "Disconnected" badge. A refused start is far
    // easier to diagnose than a silently untrusted origin.
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:7676',
      '/socket.io': {
        target: 'http://localhost:7676',
        ws: true,
      },
    },
  },
  preview: {
    port: FRONTEND_PORT,
    strictPort: true,
  },
});
