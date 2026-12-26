# Streka Multiplayer Server (Phase 2)

Lightweight Node.js + Express + Socket.io server for Streka private rooms, real-time match sync, and live room chat.

## Local Development

```bash
cd server
npm install
npm start
```

The server listens on `http://localhost:3001` by default and exposes `GET /health`.

## Deploying the Backend (Render or Railway)

### Render
1. Push this repo to GitHub.
2. Create a new **Web Service** on [Render](https://render.com) connected to your repo.
3. Configure:
   - **Root Directory:** `server`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
4. Add environment variables:
   - `CLIENT_ORIGIN`: your frontend URL (e.g. `https://streka.vercel.app`), or `*` while testing.
   - (`PORT` is injected automatically by Render.)
5. Verify `https://<your-render-service>.onrender.com/health` returns `{"ok":true,...}`.

### Railway
1. Create a new project from your GitHub repo on [Railway](https://railway.app).
2. Set **Root Directory** to `server`.
3. Add environment variable `CLIENT_ORIGIN=https://<your-frontend-domain>` (or `*`).
4. Railway detects `npm start` and exposes a public HTTPS domain automatically.

## Deploying the Frontend (Vercel or Cloudflare Pages)

1. Connect the repository root to **Vercel** or **Cloudflare Pages** (Build command: `npm run build`, Output directory: `dist`).
2. Add the environment variable:
   ```
   VITE_SERVER_URL=https://<your-render-or-railway-url>
   ```
3. Redeploy so Vite bakes `VITE_SERVER_URL` into the client bundle.
