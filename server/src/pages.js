// The server's two web pages: a short share link's page (the playlist's name and songs, then
// Relay opens it), and the owner's stats page (asks for the admin key, nothing is public).

const STYLE = `
  :root { color-scheme: dark; --bg: #0a0a0b; --panel: rgba(255,255,255,.06); --line: rgba(255,255,255,.08); --text: #fff; --text-2: rgba(255,255,255,.62); }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--text); font: 15px/1.5 "Segoe UI", system-ui, sans-serif; }
  main { width: min(440px, 100%); padding: 28px; border-radius: 16px; background: var(--panel); }
  h1 { margin: 0 0 4px; font-size: 22px; } p { margin: 0 0 16px; color: var(--text-2); }
  a.button, button { display: block; width: 100%; padding: 11px 16px; border: 0; border-radius: 10px; background: #fff; color: #0a0a0b; font: inherit; font-weight: 600; text-align: center; text-decoration: none; cursor: pointer; }
  a.quiet { display: inline-block; margin-top: 14px; color: var(--text-2); font-size: 13px; }
  ol { margin: 0 0 18px; padding: 0; list-style: none; } li { display: flex; gap: 8px; padding: 6px 0; border-top: 1px solid var(--line); font-size: 14px; }
  li span { color: var(--text-2); } .more { color: var(--text-2); font-size: 13px; margin: -10px 0 16px; }
  input { width: 100%; padding: 10px 12px; margin-bottom: 10px; border: 0; border-radius: 10px; background: rgba(255,255,255,.08); color: var(--text); font: inherit; }
  dl { display: grid; grid-template-columns: 1fr auto; gap: 6px 16px; margin: 0; } dt { color: var(--text-2); } dd { margin: 0; font-weight: 600; text-align: right; }
`;

const page = (title, inner) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>${STYLE}</style></head><body>${inner}</body></html>`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": "default-src 'self' 'unsafe-inline'; img-src https: data:; connect-src 'self'",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
      },
    },
  );

export async function sharePage(env, id) {
  const clean = /^[A-Za-z0-9]{7}$/.test(id) ? id : "";
  const row = clean ? await env.DB.prepare("SELECT data FROM links WHERE id=? AND (expires_at=0 OR expires_at>?)").bind(clean, Date.now()).first() : null;
  if (!row) {
    return page(
      "Playlist not found",
      `<main><h1>This link doesn't work</h1><p>The playlist link is wrong or incomplete. Ask for it again.</p><a class="quiet" href="https://github.com/xqn7/relay/releases/latest">Get Relay</a></main>`,
    );
  }
  // The songs are unpacked in the browser (the same packed data Relay reads), so the server
  // never needs to understand them.
  return page(
    "Open in Relay",
    `<main><h1 id="name">Shared playlist</h1><p id="count">Opening Relay…</p><ol id="songs"></ol><p class="more" id="more"></p>
<a class="button" id="open" href="relay://link/${clean}">Open in Relay</a>
<a class="quiet" href="https://github.com/xqn7/relay/releases/latest">Don't have Relay? Get it here</a></main>
<script>
const data = ${JSON.stringify(row.data).replace(/</g, "\\u003c")};
location.href = "relay://link/${clean}";
(async () => {
  const b64 = data.replaceAll("-", "+").replaceAll("_", "/");
  const bytes = Uint8Array.from(atob(b64 + "===".slice((b64.length + 3) % 4)), (c) => c.charCodeAt(0));
  const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
  const list = JSON.parse(text);
  const songs = Array.isArray(list.t) ? list.t : [];
  document.getElementById("name").textContent = list.n || "Shared playlist";
  document.getElementById("count").textContent = songs.length + (songs.length === 1 ? " song" : " songs") + ". Relay asks to open it; say yes.";
  const ol = document.getElementById("songs");
  for (const s of songs.slice(0, 8)) {
    if (!Array.isArray(s)) continue;
    const li = document.createElement("li");
    li.textContent = (s[2] || "") + " ";
    const by = document.createElement("span");
    by.textContent = s[3] || "";
    li.append(by);
    ol.append(li);
  }
  if (songs.length > 8) document.getElementById("more").textContent = "and " + (songs.length - 8) + " more";
})().catch(() => {});
</script>`,
  );
}

export function adminPage() {
  return page(
    "Relay stats",
    `<main><h1>Relay stats</h1><p>Only for the owner: enter the admin key.</p>
<form id="f"><input id="key" type="password" placeholder="Admin key" autocomplete="off"><button>Show</button></form>
<dl id="out" style="margin-top:18px"></dl>
<script>
const show = (label, value) => { const dt = document.createElement("dt"); dt.textContent = label; const dd = document.createElement("dd"); dd.textContent = value; out.append(dt, dd); };
f.onsubmit = async (e) => {
  e.preventDefault();
  out.textContent = "";
  const r = await fetch("/admin/stats", { headers: { "x-admin-key": key.value } });
  if (!r.ok) return show("Error", r.status === 403 ? "Wrong key" : r.status);
  const s = await r.json();
  show("Installs (all time)", s.installs); show("Used today", s.activeDay); show("Used this week", s.activeWeek); show("Used this month", s.activeMonth);
  show("Online accounts", s.accounts); show("Short links", s.links);
  for (const v of s.versions) show("Version " + v.version, v.n);
};
</script></main>`,
  );
}
