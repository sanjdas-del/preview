# Preview

Club link cards. Paste a URL, Preview fetches the page, and you get a title and the first lines. Saved cards stay on the home page.

Express and a static page. No database.

## Features

- Paste a URL and fetch a preview
- Saved example cards
- Health check at `/health`
- Previews only for public `http` and `https` URLs

## Run locally

Node 18+.

```bash
npm install
npm start
```

Open http://localhost:3000.

## Run with Docker

```bash
docker compose up --build
```

The app listens on port 3000.

## Host on Render

The repo includes `render.yaml`. Sign in to Render and open:

https://render.com/deploy?repo=https://github.com/sanjdas-del/preview

Choose Deploy Blueprint. Render builds with `npm install`, starts with `npm start`, and checks `/health`. The public address is on the service page and ends in `.onrender.com`.

## Project layout

```
server.js            Routes and the fetch
public/              Home page and styles
ARCHITECTURE.md      What happens after you submit a URL
SECURITY.md          The request-forgery defect and the patch
Dockerfile
docker-compose.yml
render.yaml
```

A normal public link such as `https://example.com` still previews. Loopback, private, link-local, and cloud-metadata addresses are refused, including when a redirect would send the next request there. See `SECURITY.md`.
