/* Graffiti Build Season Manager — Supabase connection layer.
 *
 * The site was first built as a Claude artifact that talked to
 * window.claude.use("db" | "user" | "assets" | "downloads"). This file
 * provides that same interface on top of Supabase (sign-in, database,
 * photo storage, live updates), so the main app code barely changed.
 *
 * Also handles: the sign-in screen, the team allowlist, photo URLs,
 * and importing an export file from the old artifact.
 */
(function () {
  "use strict";
  const CFG = window.GRAFFITI_CONFIG || {};
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" }
  });

  // Fields of a roster person that every team member can see. Everything
  // else (contact, grade, allergies, medical, emergency, notes…) is stored in
  // the mentor-only "people_private" collection.
  const PEOPLE_PUBLIC = new Set(["season", "name", "role", "photo", "copiedFrom", "by", "created", "at", "editedBy", "archived", "archivedBy", "archivedAt"]);
  const PAGE = 1000;

  const st = {
    session: null, me: null,          // me = team_members row {email,name,role,user_id}
    cache: new Map(),                 // col -> Map(id -> data)
    listeners: new Map(),             // col -> Set(fn)
    docListeners: new Map(),          // "col/id" -> Set(fn)
    team: [], teamListeners: new Set(),
    legacyNames: {},
    ready: null, readyResolve: null,
    photoUrls: new Map(), photoPending: new Set(), photoT: null,
    rerender: () => {}
  };
  st.ready = new Promise(r => (st.readyResolve = r));

  // ---------------- helpers ----------------
  const colMap = c => { if (!st.cache.has(c)) st.cache.set(c, new Map()); return st.cache.get(c); };
  const newId = () => { const a = new Uint8Array(15); crypto.getRandomValues(a); return Array.from(a, b => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[b % 62]).join("").slice(0, 20); };
  const isMentor = () => !!st.me && (st.me.role === "admin" || st.me.role === "mentor");
  function wrapErr(e) {
    const m = (e && (e.message || e.details)) || String(e);
    const err = new Error(m);
    if (e && (e.code === "42501" || /row-level security|can't change/i.test(m))) err.code = "invalid_argument";
    else if (e && e.code === "429") err.code = "resource_exhausted";
    else err.code = (e && e.code) || "unknown";
    return err;
  }
  function splitPerson(data) {
    const pub = {}, priv = {};
    for (const [k, v] of Object.entries(data || {})) (PEOPLE_PUBLIC.has(k) ? pub : priv)[k] = v;
    return { pub, priv };
  }

  // ---------------- notifications ----------------
  const pendingCols = new Set(); let notifyT = null;
  function notify(col) {
    pendingCols.add(col === "people_private" ? "people" : col);
    clearTimeout(notifyT);
    notifyT = setTimeout(() => {
      const cols = [...pendingCols]; pendingCols.clear();
      for (const c of cols) {
        (st.listeners.get(c) || []).forEach(fn => fn(snapshotOf(c)));
        for (const [path, set] of st.docListeners) if (path.startsWith(c + "/")) set.forEach(fn => fn(docSnap(path)));
      }
    }, 30);
  }
  function snapshotOf(col) {
    const m = colMap(col);
    const priv = col === "people" ? colMap("people_private") : null;
    const docs = [...m.entries()].map(([id, data]) => {
      const merged = priv && priv.has(id) ? Object.assign({}, priv.get(id), data) : data;
      return { id, exists: true, data: () => merged };
    });
    return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false } };
  }
  function docSnap(path) {
    const [c, id] = splitPath(path);
    if (c === "admin_roles" && id === "team") {
      return { id, exists: true, data: () => ({ mentors: st.team.filter(t => t.user_id && (t.role === "mentor" || t.role === "admin")).map(t => t.user_id) }) };
    }
    const m = colMap(c);
    return { id, exists: m.has(id), data: () => m.get(id) };
  }
  function splitPath(path) { const i = path.indexOf("/"); return [path.slice(0, i), path.slice(i + 1)]; }

  // ---------------- loading + live updates ----------------
  async function loadAll() {
    let from = 0;
    for (;;) {
      const { data, error } = await sb.from("docs").select("col,id,data").order("col").order("id").range(from, from + PAGE - 1);
      if (error) throw error;
      data.forEach(r => colMap(r.col).set(r.id, r.data));
      if (data.length < PAGE) break;
      from += PAGE;
    }
    const leg = colMap("legacy").get("names"); st.legacyNames = (leg && leg.names) || {};
    await loadTeam();
  }
  async function loadTeam() {
    const { data, error } = await sb.from("team_members").select("*").order("role").order("name");
    if (!error) st.team = data || [];
    st.teamListeners.forEach(fn => fn(st.team));
    notify("members"); notify("admin_roles");
  }
  function subscribe() {
    sb.channel("docs-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "docs" }, p => {
        const row = p.eventType === "DELETE" ? p.old : p.new;
        if (!row || !row.col) return;
        if (p.eventType === "DELETE") colMap(row.col).delete(row.id); else colMap(row.col).set(row.id, row.data);
        if (row.col === "legacy" && row.id === "names") st.legacyNames = (row.data && row.data.names) || {};
        notify(row.col);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "team_members" }, () => loadTeam())
      .subscribe();
    // Catch up after the laptop sleeps or the tab was in the background a while.
    let hiddenAt = 0;
    document.addEventListener("visibilitychange", async () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (hiddenAt && Date.now() - hiddenAt > 60000) { try { st.cache.clear(); await loadAll(); [...st.listeners.keys()].forEach(notify); } catch (e) {} }
    });
  }

  // ---------------- writes ----------------
  async function upsertRows(rows) {
    for (let i = 0; i < rows.length; i += 200) {
      const { error } = await sb.from("docs").upsert(rows.slice(i, i + 200), { onConflict: "col,id" });
      if (error) throw wrapErr(error);
    }
  }
  async function writeDoc(col, id, data, merge) {
    if (col === "members" || col === "admin_roles") return;           // handled by the team list now
    if (col === "people") {
      const cur = merge ? Object.assign({}, colMap("people_private").get(id) || {}, colMap("people").get(id) || {}) : {};
      const { pub, priv } = splitPerson(Object.assign(cur, data));
      const prevPub = colMap("people").get(id), prevPriv = colMap("people_private").get(id);
      colMap("people").set(id, pub); colMap("people_private").set(id, priv); notify("people");
      try { await upsertRows([{ col: "people", id, data: pub }, { col: "people_private", id, data: priv }]); }
      catch (e) { if (prevPub) colMap("people").set(id, prevPub); else colMap("people").delete(id); if (prevPriv) colMap("people_private").set(id, prevPriv); else colMap("people_private").delete(id); notify("people"); throw e; }
      return;
    }
    const m = colMap(col); const prev = m.get(id);
    const next = merge ? Object.assign({}, prev || {}, data) : data;
    m.set(id, next); notify(col);                                       // show it right away
    try {
      if (merge && prev) {
        const { error } = await sb.rpc("doc_update", { p_col: col, p_id: id, p_patch: data });
        if (error) throw wrapErr(error);
      } else {
        await upsertRows([{ col, id, data: next }]);
      }
    } catch (e) { if (prev) m.set(id, prev); else m.delete(id); notify(col); throw e; }
  }
  async function deleteDoc(col, id) {
    const m = colMap(col); const prev = m.get(id);
    m.delete(id); notify(col);
    let q = sb.from("docs").delete({ count: "exact" }).eq("id", id);
    q = col === "people" ? q.in("col", ["people", "people_private"]) : q.eq("col", col);
    const { error, count } = await q;
    if (error || !count) { if (prev) m.set(id, prev); notify(col); throw wrapErr(error || { code: "42501", message: "Only mentors can delete for good" }); }
    if (col === "people") colMap("people_private").delete(id);
  }

  // ---------------- the db / user / assets / downloads interfaces ----------------
  function docRef(path) {
    const [col, id] = splitPath(path);
    return {
      id,
      set: data => writeDoc(col, id, data, false),
      update: data => writeDoc(col, id, data, true),
      delete: () => deleteDoc(col, id),
      onSnapshot(fn) {
        if (!st.docListeners.has(path)) st.docListeners.set(path, new Set());
        st.docListeners.get(path).add(fn);
        setTimeout(() => fn(docSnap(path)), 0);
        return () => st.docListeners.get(path).delete(fn);
      }
    };
  }
  const db = Object.freeze({
    doc: docRef,
    collection(col) {
      return {
        doc: id => docRef(col + "/" + (id || newId())),
        onSnapshot(fn) {
          if (col === "members") {
            const emit = () => fn({ docs: st.team.filter(t => t.user_id).map(t => ({ id: t.user_id, exists: true, data: () => ({ email: t.email, role: t.role }) })), metadata: { fromCache: false } });
            st.teamListeners.add(emit); setTimeout(emit, 0);
            return () => st.teamListeners.delete(emit);
          }
          if (!st.listeners.has(col)) st.listeners.set(col, new Set());
          st.listeners.get(col).add(fn);
          setTimeout(() => fn(snapshotOf(col)), 0);
          return () => st.listeners.get(col).delete(fn);
        }
      };
    }
  });
  const user = Object.freeze({
    id: async () => st.me.user_id,
    me: async () => ({ id: st.me.user_id, name: st.me.name }),
    isOwner: async () => st.me.role === "admin",
    canEdit: async () => isMentor(),
    can: async () => true,
    profiles: async ids => {
      const out = {};
      ids.forEach(id => {
        const t = st.team.find(x => x.user_id === id);
        out[id] = { id, name: (t && (t.name || t.email)) || st.legacyNames[id] || "" };
      });
      return out;
    }
  });
  const assets = Object.freeze({
    async upload(b) {
      const a = new Uint8Array(16); crypto.getRandomValues(a);
      const id = Array.from(a, x => x.toString(16).padStart(2, "0")).join("");
      const { error } = await sb.storage.from("photos").upload(id, b, { contentType: b.type || "image/jpeg", upsert: false });
      if (error) throw wrapErr(error);
      return { id };
    }
  });
  const downloads = Object.freeze({
    async save({ filename, data }) {
      const blob = data instanceof Blob ? data : new Blob([data], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = filename || "download";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return { ok: true };
    }
  });
  const caps = { db, user, assets, downloads };
  window.claude = Object.freeze({ use: async name => { await st.ready; return st.me ? (caps[name] || null) : null; } });

  // ---------------- photos ----------------
  const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  function photoUrl(id) {
    if (!id) return BLANK;
    const hit = st.photoUrls.get(id);
    if (hit && hit.exp > Date.now() + 5 * 60000) return hit.url;
    st.photoPending.add(id);
    clearTimeout(st.photoT);
    st.photoT = setTimeout(fetchPhotoUrls, 20);
    return hit ? hit.url : BLANK;
  }
  async function fetchPhotoUrls() {
    const ids = [...st.photoPending]; st.photoPending.clear();
    if (!ids.length) return;
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const { data, error } = await sb.storage.from("photos").createSignedUrls(chunk, 3600);
      if (error || !data) continue;
      data.forEach((r, j) => { if (r.signedUrl) st.photoUrls.set(chunk[j], { url: r.signedUrl, exp: Date.now() + 3600 * 1000 }); });
    }
    st.rerender();
  }

  // ---------------- team list (Settings → Team & sign-in access) ----------------
  const team = {
    list: () => st.team,
    onChange(fn) { st.teamListeners.add(fn); return () => st.teamListeners.delete(fn); },
    async add(email, name, role) {
      email = String(email || "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That doesn't look like an email address");
      const { error } = await sb.from("team_members").insert({ email, name: String(name || "").trim(), role: role === "mentor" ? "mentor" : "student", added_by: st.me.user_id });
      if (error) throw wrapErr(error.code === "23505" ? { message: "That email is already on the list" } : error);
      await loadTeam();
    },
    async update(email, patch) {
      const p = {}; if ("name" in patch) p.name = String(patch.name || "").trim(); if ("role" in patch) p.role = patch.role === "mentor" ? "mentor" : "student";
      const { error } = await sb.from("team_members").update(p).eq("email", email);
      if (error) throw wrapErr(error); await loadTeam();
    },
    async remove(email) {
      const { error } = await sb.from("team_members").delete().eq("email", email);
      if (error) throw wrapErr(error); await loadTeam();
    }
  };

  // ---------------- import from the old artifact's export file ----------------
  async function importExport(exp, progress) {
    const say = t => progress && progress(t);
    if (!exp || !exp.collections) throw new Error("This isn't an export file from the old site");
    const meOld = exp.me, meNew = st.me.user_id;
    const remap = v => Array.isArray(v) ? v.map(remap)
      : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x)]))
      : (meOld && v === meOld) ? meNew : v;

    // photos first, so nothing points at a missing picture
    const photos = Object.entries(exp.photos || {});
    let pOk = 0, pFail = [];
    for (let i = 0; i < photos.length; i++) {
      const [id, dataUrl] = photos[i];
      say(`Uploading photo ${i + 1} of ${photos.length}…`);
      if (!dataUrl) { pFail.push(id); continue; }
      const b = await (await fetch(dataUrl)).blob();
      const { error } = await sb.storage.from("photos").upload(id, b, { contentType: b.type || "image/jpeg", upsert: true });
      if (error) pFail.push(id); else pOk++;
    }

    const rows = []; const expected = {};
    for (const [col, list] of Object.entries(exp.collections)) {
      if (col === "members") continue;
      expected[col] = list.length;
      for (const d of list) {
        const { id, ...data } = remap(d);
        if (col === "people") { const { pub, priv } = splitPerson(data); rows.push({ col: "people", id, data: pub }, { col: "people_private", id, data: priv }); }
        else rows.push({ col, id, data });
      }
    }
    for (const [path, data] of Object.entries(exp.docs || {})) {
      if (!data || path.startsWith("admin_roles/")) continue;
      const [col, id] = splitPath(path); rows.push({ col, id, data: remap(data) });
    }
    const names = {}; Object.entries(exp.names || {}).forEach(([k, v]) => { if (k !== meOld && v) names[k] = v; });
    rows.push({ col: "legacy", id: "names", data: { names, importedAt: new Date().toISOString(), source: exp.source || "", exportedAt: exp.exportedAt || "" } });

    say(`Saving ${rows.length} records…`);
    await upsertRows(rows);

    say("Checking…");
    st.cache.clear(); await loadAll();
    const report = Object.entries(expected).map(([c, n]) => ({ col: c, expected: n, found: colMap(c).size, ok: colMap(c).size >= n }));
    [...st.listeners.keys()].forEach(notify); notify("config");
    return { report, photosOk: pOk, photosFailed: pFail, allOk: report.every(r => r.ok) && !pFail.length };
  }

  // ---------------- sign-in screen ----------------
  function gate(html) {
    let g = document.getElementById("authGate");
    if (!g) { g = document.createElement("div"); g.id = "authGate"; document.body.appendChild(g); }
    g.innerHTML = `<div class="ag-card"><div class="ag-logo">GRAFFITI</div><h2>Build Season Manager</h2>${html}</div>`;
    return g;
  }
  const escH = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function showSignIn(msg) {
    const g = gate(`<p>Sign in with the email address a mentor added to the team list. We'll email you a sign-in link — no password needed.</p>
      <form id="agForm"><input id="agEmail" type="email" required autocomplete="email" placeholder="you@example.com"><button type="submit">Email me a sign-in link</button></form>
      <p class="ag-msg">${escH(msg || "")}</p><p style="margin-top:14px;font-size:13px"><a href="forms.html">Team forms — blank copies (no sign-in needed) →</a></p>`);
    g.querySelector("#agForm").onsubmit = async e => {
      e.preventDefault();
      const email = g.querySelector("#agEmail").value.trim().toLowerCase();
      const btn = g.querySelector("button"); btn.disabled = true; btn.textContent = "Sending…";
      const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
      if (error) { btn.disabled = false; btn.textContent = "Email me a sign-in link"; g.querySelector(".ag-msg").textContent = "Couldn't send the email: " + error.message; return; }
      gate(`<p>Check <b>${escH(email)}</b> for a sign-in link and open it on this device. It can take a minute; check spam too.</p><button id="agBack" class="ag-link">Use a different email</button>`).querySelector("#agBack").onclick = () => showSignIn();
    };
  }
  function showNotOnTeam(email) {
    gate(`<p>You're signed in as <b>${escH(email)}</b>, but that email isn't on the team list yet.</p><p>Ask a mentor to add it in <b>Settings → Team &amp; sign-in access</b>, then reload this page.</p>
      <button id="agReload">Reload</button> <button id="agOut" class="ag-link">Sign out</button>`);
    document.getElementById("agReload").onclick = () => location.reload();
    document.getElementById("agOut").onclick = signOut;
  }
  async function signOut() { await sb.auth.signOut(); location.hash = ""; location.reload(); }

  async function start(session) {
    st.session = session;
    const { data, error } = await sb.rpc("claim_membership");
    if (error) { gate(`<p>Couldn't reach the team database: ${escH(error.message)}</p><button onclick="location.reload()">Try again</button>`); return; }
    if (!data) { showNotOnTeam(session.user.email); return; }
    st.me = data;
    try { await loadAll(); } catch (e) { gate(`<p>Couldn't load team data: ${escH(e.message)}</p><button onclick="location.reload()">Try again</button>`); return; }
    subscribe();
    const g = document.getElementById("authGate"); if (g) g.remove();
    st.readyResolve();
  }

  // supa.js loads in <head>, so wait for the page body before drawing the sign-in screen.
  const domReady = new Promise(r => document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", r, { once: true }) : r());
  let started = false;
  domReady.then(() => sb.auth.onAuthStateChange((event, session) => {
    if (session && !started) { started = true; start(session); }
    if (event === "SIGNED_OUT") location.reload();
  }));
  domReady.then(() => sb.auth.getSession()).then(({ data }) => {
    if (!data.session && !started) {
      const err = new URLSearchParams(location.hash.slice(1)).get("error_description") || new URLSearchParams(location.search).get("error_description");
      showSignIn(err ? "That sign-in link didn't work (" + err + "). Request a new one." : "");
    }
  });

  window.SUPA = { photoUrl, team, importExport, signOut, me: () => st.me, isMentor, setRerender: fn => (st.rerender = fn), client: sb };
})();
