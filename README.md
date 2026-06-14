# Sprint Poker — Team 404s

A lightweight, self-hosted sprint poker (planning poker) app. One shared
table, a backlog the Product Owner manages, and a card-table voting view for
the team. No database, no build step — runs as a single Node process.

## How it works

- Everyone opens the same link and enters their **name** and **role**
  (Developer or Product Owner).
- The **PO** adds user stories to the backlog and opens voting on one at a
  time.
- **Developers** pick a card (0, 1, 2, 3, 5, 8, 13, 21, ?, ☕). Cards stay
  face-down until everyone (or enough people) has voted.
- The PO **reveals** the cards — they flip face-up with average, range, and
  consensus/discuss indicators.
- The PO **locks in** a final estimate (with a suggested value pre-highlighted)
  or **re-votes** if the team needs to discuss and try again.

State lives in memory on the server (single shared "room") and the frontend
polls every 1.5s — good enough for a weekly ceremony, no websockets needed.

## Project structure

```
poker-planning/
├── backend/
│   ├── server.js       # Express API + serves the frontend
│   └── package.json
└── frontend/
    ├── index.html       # Loads React/Babel from CDN, no build step
    ├── styles.css        # Felt-table dark theme
    └── src/app.jsx       # The whole UI (single file)
```

## Run locally

```bash
cd backend
npm install
npm start
```

Open http://localhost:3001 — that's it. The backend serves the frontend too.

## Deploying for the team (free options)

Because it's a single Node process with no DB, any free Node host works:

### Render.com (recommended, easiest)
1. Push this folder to a GitHub repo.
2. Render → New → Web Service → connect the repo.
3. Root directory: `backend`
4. Build command: `npm install`
5. Start command: `npm start`
6. Deploy. You'll get a URL like `https://team404-poker.onrender.com` — share
   that link with the team.

Note: free Render services spin down when idle and take ~30s to wake up on
the first request. Fine for a weekly meeting — just open the link a minute
before you start.

### Railway / Fly.io / Cyclic
Same idea — point at `backend/`, run `npm install` then `npm start`. All have
free tiers suitable for this.

### Running it on your own machine / office server
```bash
cd backend
npm install
PORT=3001 npm start
```
Then share `http://<your-machine-ip>:3001` with the team (same network), or
put it behind a reverse proxy / tunnel (e.g. ngrok, Cloudflare Tunnel) for
remote access.

## Notes / things you might want to tweak

- **Reset between sessions**: state is in-memory, so restarting the server
  clears everything (participants, backlog, estimates). Useful for starting
  each week fresh, or you can leave it running and just remove old stories.
- **Participant timeout**: someone who closes their tab is auto-removed
  after 30 minutes of inactivity (`PARTICIPANT_TIMEOUT_MS` in `server.js`).
- **Deck**: edit `VOTE_DECK` in `server.js` to change the card values.
- **Multiple rooms**: not supported — by design this is one shared table per
  deployment, matching "single shared session" for one team.
