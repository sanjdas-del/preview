const express = require("express");
const dns = require("dns");
const http = require("http");
const https = require("https");
const net = require("net");
const path = require("path");

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, "public")));

const saved = [
  {
    url: "https://example.edu/robotics",
    title: "Robotics club",
    snippet: "Shop hours, ride board, and the missing hex-driver thread."
  },
  {
    url: "https://example.edu/film",
    title: "Film society",
    snippet: "Thursday screening in the basement theater. Bring a chair."
  }
];

const MAX_REDIRECTS = 5;
const MAX_BYTES = 262144;
const REQUEST_MS = 8000;

class PreviewDenied extends Error {
  constructor() {
    super("blocked");
    this.code = "blocked";
  }
}

function extract(html) {
  const title = (html.match(/<title>([^<]*)<\/title>/i) || [, ""])[1].trim();
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  return {
    title: title || text.slice(0, 60) || "Untitled",
    snippet: text.slice(0, 240)
  };
}

// 169.254.0.0/16 is link-local and holds the usual cloud metadata addresses.
function blockedIPv4(a, b, c, d) {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function embeddedBlocked(hiGroup, loGroup) {
  const hi = parseInt(hiGroup, 16);
  const lo = parseInt(loGroup, 16);
  if (!Number.isInteger(hi) || !Number.isInteger(lo)) return true;
  return blockedIPv4((hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255);
}

function expandIPv6(ip) {
  let text = ip.toLowerCase();
  if (text.includes("%")) return null;
  if (text.includes(".")) {
    const last = text.lastIndexOf(":");
    if (last < 0) return null;
    const nums = text.slice(last + 1).split(".");
    if (nums.length !== 4 || nums.some((n) => !/^\d{1,3}$/.test(n))) return null;
    const parts = nums.map(Number);
    if (parts.some((n) => n > 255)) return null;
    const hex = ((parts[0] << 8) | parts[1]).toString(16) + ":" + ((parts[2] << 8) | parts[3]).toString(16);
    text = text.slice(0, last + 1) + hex;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && head.length !== 8) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  const groups = (halves.length === 2 ? head.concat(Array(missing).fill("0"), tail) : head)
    .map((group) => group.padStart(4, "0"));
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{4}$/.test(group))) return null;
  return groups;
}

// IPv6 forms that carry an IPv4 address are judged by that address.
function blockedIPv6(ip) {
  const groups = expandIPv6(ip);
  if (!groups) return true;
  const zeros = (group) => group === "0000";
  const first = parseInt(groups[0], 16);
  if (groups.every(zeros)) return true;
  if (groups.slice(0, 7).every(zeros) && groups[7] === "0001") return true;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80) return true;
  if ((first & 0xffc0) === 0xfec0) return true;
  if ((first & 0xff00) === 0xff00) return true;
  if (groups.slice(0, 5).every(zeros) && groups[5] === "ffff") return embeddedBlocked(groups[6], groups[7]);
  if (groups.slice(0, 6).every(zeros)) return embeddedBlocked(groups[6], groups[7]);
  if (groups[0] === "2002") return embeddedBlocked(groups[1], groups[2]);
  if (groups[0] === "0064" && groups[1] === "ff9b" && groups.slice(2, 6).every(zeros)) {
    return embeddedBlocked(groups[6], groups[7]);
  }
  if (groups[0] === "2001" && groups[1] === "0000") {
    const hi = (~parseInt(groups[6], 16)) & 0xffff;
    const lo = (~parseInt(groups[7], 16)) & 0xffff;
    return blockedIPv4(hi >> 8, hi & 255, lo >> 8, lo & 255);
  }
  return false;
}

function blockedAddress(ip) {
  const value = String(ip).toLowerCase();
  if (net.isIPv4(value)) {
    const parts = value.split(".").map(Number);
    return blockedIPv4(parts[0], parts[1], parts[2], parts[3]);
  }
  if (net.isIPv6(value)) return blockedIPv6(value);
  return true;
}

function bareHost(hostname) {
  let host = String(hostname || "").toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.endsWith(".")) host = host.slice(0, -1);
  return host;
}

function blockedName(host) {
  if (!host) return true;
  if (host === "localhost" || host === "localhost.localdomain" || host === "metadata.goog") return true;
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  return false;
}

function normalizeMapped(ip) {
  const match = String(ip).toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return match ? match[1] : String(ip).toLowerCase();
}

function parseHttpUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) throw new PreviewDenied();
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new PreviewDenied();
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new PreviewDenied();
  if (parsed.username || parsed.password) throw new PreviewDenied();
  const host = bareHost(parsed.hostname);
  if (!host) throw new PreviewDenied();
  return { parsed, host };
}

async function pinFor(host) {
  if (net.isIP(host)) {
    if (blockedAddress(host)) throw new PreviewDenied();
    return normalizeMapped(host);
  }
  if (blockedName(host)) throw new PreviewDenied();
  const records = await dns.promises.lookup(host, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) throw new PreviewDenied();
  const ips = records.map((record) => normalizeMapped(record.address));
  if (ips.some((ip) => blockedAddress(ip))) throw new PreviewDenied();
  return ips.find((ip) => net.isIPv4(ip)) || ips[0];
}

// Check the parsed host, not the raw text. Node rewrites decimal, hex, and shorthand into one address.
async function vetUrl(raw) {
  const { parsed, host } = parseHttpUrl(raw);
  const pin = await pinFor(host);
  return { href: parsed.href, pin };
}

function requestOnce(target, pin) {
  const parsed = new URL(target);
  const lib = parsed.protocol === "https:" ? https : http;
  const family = net.isIP(pin);
  const hostname = bareHost(parsed.hostname);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };
    const req = lib.request({
      hostname,
      port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: "GET",
      family,
      autoSelectFamily: false,
      timeout: REQUEST_MS,
      headers: {
        accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
        "user-agent": "Preview/1.0"
      },
      // Dial the address we already allowed so a later DNS answer cannot swap in a blocked one.
      lookup(_hostname, options, callback) {
        if (typeof options === "function") {
          callback = options;
          options = {};
        }
        if (options && options.all) callback(null, [{ address: pin, family }]);
        else callback(null, pin, family);
      }
    }, (res) => {
      const status = res.statusCode || 0;
      const locationHeader = res.headers.location;
      const location = (Array.isArray(locationHeader) ? locationHeader[0] : locationHeader || "").trim();
      if ([301, 302, 303, 307, 308].includes(status) && location) {
        res.resume();
        finish(null, { status, location, body: "" });
        return;
      }
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        if (size >= MAX_BYTES) return;
        const room = MAX_BYTES - size;
        chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
        size += chunk.length;
        if (size >= MAX_BYTES) res.destroy();
      });
      res.on("end", () => {
        finish(null, { status, location: "", body: Buffer.concat(chunks).toString("utf8") });
      });
      res.on("error", (err) => {
        if (chunks.length) finish(null, { status, location: "", body: Buffer.concat(chunks).toString("utf8") });
        else finish(err);
      });
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => finish(err));
    req.end();
  });
}

function nextHop(response, href) {
  if (![301, 302, 303, 307, 308].includes(response.status) || !response.location) return "";
  return new URL(response.location, href).href;
}

async function fetchPreview(raw) {
  let current = String(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const { href, pin } = await vetUrl(current);
    const response = await requestOnce(href, pin);
    const redirect = nextHop(response, href);
    if (!redirect) return { url: href, status: response.status, body: response.body };
    // A public response can redirect to loopback or metadata. The next loop checks that URL too.
    if (hop === MAX_REDIRECTS) {
      const err = new Error("redirects");
      err.code = "redirects";
      throw err;
    }
    current = redirect;
  }
  const err = new Error("redirects");
  err.code = "redirects";
  throw err;
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/internal", (_req, res) => {
  res.type("text/plain").send(
    "Desk note. Not for the public preview list. Release code PREVIEW-4418. Rotate after the spring screening."
  );
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.post("/preview", async (req, res) => {
  const url = String(req.body.url || "").trim();
  if (!url) {
    return res.status(400).send(page("Paste a URL.", saved, null));
  }
  try {
    const result = await fetchPreview(url);
    const card = { url, ...extract(result.body), status: result.status };
    res.send(page(null, saved, card));
  } catch (err) {
    if (err && err.code === "blocked") {
      return res.status(400).send(page("That URL is not allowed.", saved, null));
    }
    res.status(502).send(page("Could not fetch that URL.", saved, null));
  }
});

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function page(error, cards, fresh) {
  const list = cards
    .map(
      (card) => `<article class="card"><h2>${escapeHtml(card.title)}</h2><p>${escapeHtml(card.snippet)}</p><p class="url">${escapeHtml(card.url)}</p></article>`
    )
    .join("");
  const result = fresh
    ? `<article class="card fresh"><p class="status">${fresh.status}</p><h2>${escapeHtml(fresh.title)}</h2><p>${escapeHtml(fresh.snippet)}</p><p class="url">${escapeHtml(fresh.url)}</p></article>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Preview</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="shell">
    <header class="top">
      <a class="brand" href="/"><span class="mark">Pv</span><span><strong>Preview</strong><em>Club link cards</em></span></a>
    </header>
    <main>
      <section class="hero">
        <h1>Paste a club URL. Get a card.</h1>
        <p class="lede">Preview fetches the page and keeps the title and the first lines. No account required.</p>
      </section>
      <form method="post" action="/preview" class="stack">
        <label><span>URL</span><input name="url" type="url" placeholder="https://..." required></label>
        <button type="submit">Preview</button>
      </form>
      ${error ? `<p class="flash">${escapeHtml(error)}</p>` : ""}
      ${result}
      <h2 class="section">Saved cards</h2>
      ${list}
    </main>
    <footer>Preview is unofficial. It only reads what the URL returns.</footer>
  </div>
</body>
</html>`;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  app.listen(port, "0.0.0.0", () => {
    console.log(`Preview listening on ${port}`);
  });
}

module.exports = { fetchPreview, vetUrl };
