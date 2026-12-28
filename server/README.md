# Streka Multiplayer Server (Phase 2 + Social Presence)

Lightweight Node.js + Express + Socket.io server for Streka private rooms, real-time match sync, live room chat, friend online presence, and real-time 1-on-1 DM relay.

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
   - `CLIENT_ORIGIN`: your frontend URL (e.g. `https://streka.pages.dev`), or `*` while testing.
   - `SUPABASE_URL`: your Supabase project URL (`https://<ref>.supabase.co`), used to validate user & admin JWTs.
   - `SUPABASE_ANON_KEY`: your Supabase anon/public key (or `SUPABASE_SERVICE_ROLE_KEY`).
   - `ADMIN_USER_ID`: your `Paulo42006` Supabase Auth user UUID (`<MY_PAULO42006_UUID>`), required to unlock `/admin/stats` and `admin:*` God-Mode socket commands.
   - `TURN_URLS` *(optional)*: comma-separated TURN server URLs (e.g. Cloudflare Realtime TURN `turn:turn.cloudflare.com:3478?transport=udp`) returned by `GET /net/ice-servers`.
   - `TURN_USERNAME` *(optional)*: TURN username (only when `TURN_URLS` is set).
   - `TURN_CREDENTIAL` *(optional)*: TURN credential (only when `TURN_URLS` is set).
   - (`PORT` is injected automatically by Render.)
5. Verify `https://<your-render-service>.onrender.com/health` returns `{"ok":true,...}`.

## Deploying the Frontend (Cloudflare Pages or Vercel)

1. Run `supabase/schema.sql` in your Supabase SQL Editor, and turn **OFF** `"Confirm email"` under **Authentication -> Providers -> Email** so username + password sign-ups log in immediately.
2. Connect the repository root to **Cloudflare Pages** or **Vercel** (Build command: `npm run build`, Output directory: `dist`).
3. Add the environment variables:
   ```
   VITE_SERVER_URL=https://<your-render-or-railway-url>
   VITE_SUPABASE_URL=https://<your-project-ref>.supabase.co
   VITE_SUPABASE_ANON_KEY=<your-supabase-anon-public-key>
   ```
4. Redeploy so Vite bakes the variables into the client bundle.
