/* PortaBattle online duels: Cloudflare Worker + two Durable Objects + D1.
   Same pattern as the Highway Run worker: players register a name + secret token, then connect over WebSocket.
   The server only pairs players and relays messages; the battle itself is simulated by the room creator's browser (see index.html).

   Setup (one time):
     1. D1 database, bound as DB, with this table:
          CREATE TABLE players(id TEXT PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE, token TEXT NOT NULL,
                               wins INTEGER DEFAULT 0, losses INTEGER DEFAULT 0, updated INTEGER DEFAULT 0);
        (If you reuse the Highway Run `players` table instead, run:
          ALTER TABLE players ADD COLUMN wins INTEGER DEFAULT 0;  ALTER TABLE players ADD COLUMN losses INTEGER DEFAULT 0;)
     2. Durable Object bindings:  ROOM -> class Duel,  MATCH -> class Queue   (add both to a "new_classes" migration)
     3. Deploy, then paste the worker URL into the Online Duel screen (or into MP_URL in index.html). */

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST,OPTIONS" };
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "content-type": "application/json" } });
const BAD = /^(admin|mod|owner)$/i, HEX32 = /^[0-9a-f]{32}$/;
const CAT_RE = /^[a-z0-9.]{0,48}$/;   // match-rule key (see ruleKey in index.html); empty = no restrictions
const catOf = u => { const c = (u.searchParams.get("cat") || "").toLowerCase(); return CAT_RE.test(c) ? c : null; };
const MAX_MSG = 24000;          // bytes per relayed message (teams and battle snapshots are a few KB)

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    const u = new URL(req.url);
    try {
      if (u.pathname.startsWith("/mp/")) {
        if ((req.headers.get("Upgrade") || "").toLowerCase() !== "websocket") return J({ error: "websocket required" }, 426);
        const parts = u.pathname.split("/").filter(Boolean);
        if (parts[1] === "room" && /^[A-Z2-9]{5}$/.test(parts[2] || "")) return env.ROOM.get(env.ROOM.idFromName(parts[2])).fetch(req);
        if (parts[1] === "queue" && /^[1-9]$/.test(parts[2] || "")) {
          const cat = catOf(u); if (cat === null) return J({ error: "bad rules" }, 400);
          return env.MATCH.get(env.MATCH.idFromName("q" + parts[2] + (cat ? "-" + cat : ""))).fetch(req);   // one queue per size + rule set
        }
        return J({ error: "not found" }, 404);
      }
      if (req.method === "GET" && u.pathname === "/top") {
        const r = await env.DB.prepare("SELECT name, wins, losses FROM players WHERE wins>0 ORDER BY wins DESC, losses ASC LIMIT 15").all();
        return J({ rows: r.results });
      }
      if (req.method !== "POST") return J({ error: "not found" }, 404);
      const b = await req.json().catch(() => null);
      if (!b) return J({ error: "bad json" }, 400);
      const id = String(b.id || ""), token = String(b.token || "");
      if (!HEX32.test(id) || !HEX32.test(token)) return J({ error: "bad credentials" }, 400);
      if (u.pathname === "/register") {
        const name = String(b.name || "");
        if (!/^[A-Za-z0-9_]{3,16}$/.test(name) || BAD.test(name)) return J({ error: "Invalid or reserved name" }, 400);
        const ex = await env.DB.prepare("SELECT id,token FROM players WHERE id=?").bind(id).first();
        if (ex) return ex.token === token ? J({ ok: true }) : J({ error: "forbidden" }, 403);
        try { await env.DB.prepare("INSERT INTO players(id,name,token,updated) VALUES(?,?,?,?)").bind(id, name, token, Date.now()).run(); }
        catch (e) { return J({ error: "name taken" }, 409); }
        return J({ ok: true });
      }
      return J({ error: "not found" }, 404);
    } catch (e) { return J({ error: "server" }, 500); }
  }
};

const send = (ws, o) => { try { ws.send(JSON.stringify(o)); } catch (e) {} };
function wsErr(msg, code = 1008) {
  const p = new WebSocketPair(), s = p[1]; s.accept();
  send(s, { t: "err", msg }); try { s.close(code, String(msg).slice(0, 100)); } catch (e) {}
  return new Response(null, { status: 101, webSocket: p[0] });
}
async function whoIs(env, u) {
  const id = u.searchParams.get("id") || "", token = u.searchParams.get("token") || "";
  if (!HEX32.test(id) || !HEX32.test(token)) return null;
  const p = await env.DB.prepare("SELECT id,name,token FROM players WHERE id=?").bind(id).first();
  return p && p.token === token ? { id: p.id, name: p.name } : null;
}

/* One duel room. Slot 0 is the "host" (runs the simulation), slot 1 the guest. */
export class Duel {
  constructor(state, env) { this.env = env; this.size = 0; this.cat = ""; this.code = ""; this.phase = "lobby"; this.slots = [null, null]; this.done = false; this.votes = [null, null]; this.settled = false; }
  async fetch(req) {
    const u = new URL(req.url), code = u.pathname.split("/").filter(Boolean)[2], size = +u.searchParams.get("size") || 0;
    const me = await whoIs(this.env, u);
    if (!me) return wsErr("Sign in first (create a profile)");
    if (this.done) return wsErr("That match has already finished");
    const occupied = this.slots.filter(Boolean).length;
    if (!this.size) {
      if (u.searchParams.get("create") !== "1" && u.searchParams.get("matched") !== "1") return wsErr("No match with that code");
      if (!(size >= 1 && size <= 9)) return wsErr("Bad team size");
      const cat = catOf(u); if (cat === null) return wsErr("Bad rules");
      this.size = size; this.code = code; this.cat = cat;
    } else {
      if (u.searchParams.get("create") === "1" && occupied > 0 && u.searchParams.get("matched") !== "1") return wsErr("Code already in use");
      if (size !== this.size) return wsErr("That room uses " + this.size + "-point teams: change your team size to match");
      const jc = u.searchParams.get("cat");      // joining by code sends no rules and adopts the room's; a different explicit rule set is refused
      if (jc !== null && jc !== "" && jc.toLowerCase() !== this.cat) return wsErr("That room uses different rules");
    }
    const prev = this.slots.findIndex(s => s && s.id === me.id);
    if (prev >= 0 && this.phase === "lobby") { try { this.slots[prev].ws.close(1000, "replaced"); } catch (e) {} this.slots[prev] = null; }
    else if (prev >= 0) return wsErr("You are already in this match");
    const slot = this.slots.findIndex(s => !s);
    if (slot < 0) return wsErr("That match is full");
    if (this.phase !== "lobby") return wsErr("That match has already started");
    const pair = new WebSocketPair(), client = pair[0], server = pair[1]; server.accept();
    const p = { slot, id: me.id, name: me.name, ready: false, ws: server, gone: false };
    this.slots[slot] = p;
    server.addEventListener("message", ev => this.onMsg(p, ev.data));
    const drop = () => this.onClose(p); server.addEventListener("close", drop); server.addEventListener("error", drop);
    this.room();
    return new Response(null, { status: 101, webSocket: client });
  }
  roster() { return this.slots.map((s, i) => s ? { slot: i, name: s.name, ready: s.ready } : null); }
  room() { for (const s of this.slots) if (s && !s.gone) send(s.ws, { t: "room", code: this.code, size: this.size, cat: this.cat, phase: this.phase, you: s.slot, players: this.roster() }); }
  onMsg(p, raw) {
    if (typeof raw !== "string" || raw.length > MAX_MSG) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m.t !== "string") return;
    if (m.t === "ping") return send(p.ws, { t: "pong" });
    if (m.t === "ready") {
      if (this.phase !== "lobby") return;
      p.ready = !!m.v; this.room();
      const live = this.slots.filter(s => s && !s.gone);
      if (live.length === 2 && live.every(s => s.ready)) {
        this.phase = "play";
        for (const s of live) send(s.ws, { t: "go", you: s.slot, players: this.roster() });
      }
      return;
    }
    if (this.phase !== "play") return;
    if (m.t === "m") { const o = this.slots[1 - p.slot]; if (o && !o.gone) send(o.ws, { t: "m", d: m.d }); return; }   // relay
    if (m.t === "done") { this.votes[p.slot] = m.w === 0 || m.w === 1 ? m.w : -1; this.maybeSettle(); }
  }
  onClose(p) {
    if (p.gone) return; p.gone = true;
    if (this.phase === "lobby") {
      this.slots[p.slot] = null;
      if (!this.slots.some(Boolean)) this.done = true; else this.room();
      return;
    }
    const o = this.slots[1 - p.slot];
    if (o && !o.gone) send(o.ws, { t: "left", slot: p.slot });
    if (this.votes[p.slot] === null) this.votes[p.slot] = 1 - p.slot;       // leaving mid-match without a result counts as a loss
    this.maybeSettle();
  }
  async maybeSettle() {
    if (this.settled) return;
    const [a, b] = this.votes, live = this.slots.filter(s => s && !s.gone).length;
    let w = null;
    if (a !== null && b !== null) w = a === b ? a : null;                    // both clients agree on the winner
    else if (live === 0) w = a !== null ? a : b;                             // one player left and the other already gone
    else if (live === 1 && (a !== null || b !== null)) w = a !== null ? a : b;
    if (w === null || w < 0) { if (a !== null && b !== null) this.finish(); return; }
    this.settled = true;
    const win = this.slots[w], lose = this.slots[1 - w];
    try {
      if (win) await this.env.DB.prepare("UPDATE players SET wins=COALESCE(wins,0)+1 WHERE id=?").bind(win.id).run();
      if (lose) await this.env.DB.prepare("UPDATE players SET losses=COALESCE(losses,0)+1 WHERE id=?").bind(lose.id).run();
    } catch (e) {}
    this.finish();
  }
  finish() {
    this.phase = "done";
    setTimeout(() => { this.done = true; for (const s of this.slots) if (s) { try { s.ws.close(1000, "done"); } catch (e) {} } }, 3000);
  }
}

/* Random matchmaking: the second player to join a size + rule set's queue is paired with the first and both get a room code. */
export class Queue {
  constructor(state, env) { this.env = env; this.q = []; }
  async fetch(req) {
    const u = new URL(req.url), size = u.pathname.split("/").filter(Boolean)[2], cat = catOf(u) || "";
    const me = await whoIs(this.env, u);
    if (!me) return wsErr("Sign in first (create a profile)");
    const pair = new WebSocketPair(), client = pair[0], server = pair[1]; server.accept();
    const w = { id: me.id, name: me.name, ws: server, gone: false };
    this.q = this.q.filter(x => { if (x.id === me.id) { try { x.ws.close(1000, "replaced"); } catch (e) {} return false; } return !x.gone; });
    const other = this.q.shift();
    if (other) {
      const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let code = "";
      for (let i = 0; i < 5; i++) code += A[Math.floor(Math.random() * A.length)];
      send(other.ws, { t: "matched", code, size, cat, with: me.name, host: true });   // whoever waited longest is the host
      send(server, { t: "matched", code, size, cat, with: other.name, host: false });
      setTimeout(() => { try { other.ws.close(1000, "matched"); } catch (e) {} try { server.close(1000, "matched"); } catch (e) {} }, 300);
    } else {
      this.q.push(w); send(server, { t: "queued" });
      const drop = () => { w.gone = true; this.q = this.q.filter(x => x !== w); };
      server.addEventListener("close", drop); server.addEventListener("error", drop);
      server.addEventListener("message", ev => { try { const m = JSON.parse(ev.data); if (m && m.t === "ping") send(server, { t: "pong" }); } catch (e) {} });
    }
    return new Response(null, { status: 101, webSocket: client });
  }
}
