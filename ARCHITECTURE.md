# How Preview handles a link

Preview is one Node process. It serves a static home page and, when you submit the form, fetches that URL itself.

## After you submit

1. The browser sends `POST /preview` with the form field `url`.
2. Express, in this same Node process, reads that field.
3. The process allows the URL only when it is public `http` or `https`. If the response is a redirect, it checks the next address the same way before requesting it.
4. The process downloads the page, reads the `<title>`, and keeps a short text snippet (tags stripped, first 240 characters).
5. It sends back HTML: the form, a card for this result, and the saved example cards.

The browser does not fetch the club URL. Only this server does.

## Home page vs what the server fetches

`GET /` is `public/index.html`. The Robotics club and Film society cards are written into that file. Opening the home page does not request `example.edu` or any other site.

The server fetches a URL only for `POST /preview`, and only after the address check passes. The saved cards in that response come from the same two examples, held in memory in `server.js`. Nothing is stored in a database.

## Routes in server.js

- `GET /health` — `{ "ok": true }`
- `GET /internal` — a short plain-text note. It is not linked from the home page.
- `GET /` — the home page. `express.static` serves `public/` (so `/` and `/styles.css` come from there). The `GET /` route sends the same `index.html` if static did not.
- `POST /preview` — check the URL, fetch it, and render the card.
