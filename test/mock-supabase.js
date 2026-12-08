// In-browser fake of the bits of supabase-js the site uses, for local testing.
(function(){
  const ROLE = (new URLSearchParams(location.search)).get("as") || "admin";
  const UID = { admin: "u-admin", mentor: "u-mentor", student: "u-student" }[ROLE];
  const db = JSON.parse(localStorage.getItem("mockdb") || '{"docs":[],"team":[{"email":"danny@test.org","name":"Danny","role":"admin","user_id":null},{"email":"m@test.org","name":"Meg","role":"mentor","user_id":null},{"email":"s@test.org","name":"Sam","role":"student","user_id":null}],"files":{}}');
  const save = () => localStorage.setItem("mockdb", JSON.stringify(db));
  const EMAIL = { admin: "danny@test.org", mentor: "m@test.org", student: "s@test.org" }[ROLE];
  const visible = r => ROLE === "anon" ? r.col === "public" : ROLE !== "student" || (!["people_private","formStatus"].includes(r.col) || (r.col === "formStatus" && String(r.data.email||"").toLowerCase() === EMAIL));
  function q(table){
    const st = { table, filters: [], op: "select", range: null };
    const run = () => {
      if (table === "docs") {
        if (st.op === "select") { let rows = db.docs.filter(visible).filter(r => st.filters.every(f => f(r))).sort((a,b)=>a.col<b.col?-1:a.col>b.col?1:a.id<b.id?-1:1); if (st.range) rows = rows.slice(st.range[0], st.range[1]+1); return { data: rows.map(r=>({...r})), error: null }; }
        if (st.op === "upsert") { for (const r of st.rows) { if (ROLE==="student" && ["config","people","people_private","public","formStatus"].includes(r.col)) return { data:null, error:{ code:"42501", message:"Students can't change that"} }; const i = db.docs.findIndex(x=>x.col===r.col&&x.id===r.id); if (i>=0) db.docs[i]=r; else db.docs.push(r); } save(); return { data:null, error:null }; }
        if (st.op === "delete") { if (ROLE==="student") return { data:null, error:null, count:0 }; const before = db.docs.length; db.docs = db.docs.filter(r => !st.filters.every(f => f(r))); save(); return { data:null, error:null, count: before-db.docs.length }; }
      }
      if (table === "team_members") {
        if (st.op === "select") return { data: db.team.map(t=>({...t})), error: null };
        if (st.op === "insert") { if (db.team.some(t=>t.email===st.row.email)) return { error: { code: "23505", message: "dup" } }; db.team.push({...st.row, user_id:null}); save(); return { error:null }; }
        if (st.op === "update") { db.team.filter(t => st.filters.every(f=>f(t))).forEach(t => Object.assign(t, st.patch)); save(); return { error:null }; }
        if (st.op === "delete") { db.team = db.team.filter(t => !st.filters.every(f=>f(t))); save(); return { error:null }; }
      }
    };
    const api = {
      select(){ return api; }, order(){ return api; },
      range(a,b){ st.range=[a,b]; return api; },
      upsert(rows){ st.op="upsert"; st.rows = Array.isArray(rows)?rows:[rows]; return api; },
      insert(row){ st.op="insert"; st.row=row; return api; },
      update(p){ st.op="update"; st.patch=p; return api; },
      delete(){ st.op="delete"; return api; },
      eq(k,v){ st.filters.push(r=>r[k]===v); return api; },
      in(k,vs){ st.filters.push(r=>vs.includes(r[k])); return api; },
      then(res, rej){ return Promise.resolve(run()).then(res, rej); }
    };
    return api;
  }
  window.supabase = { createClient(){ return {
    auth: {
      onAuthStateChange(fn){ setTimeout(()=>fn("SIGNED_IN", { user: { email: EMAIL } }), 0); return { data: { subscription: { unsubscribe(){} } } }; },
      getSession: async () => ({ data: { session: { user: { email: EMAIL } } } }),
      signInWithOtp: async () => ({ error: null }), signOut: async () => ({})
    },
    from: q,
    rpc: async (name, args) => {
      if (name === "claim_membership") { const t = db.team.find(x=>x.email===EMAIL); if (!t) return { data:null }; t.user_id = UID; save(); return { data: { ...t } }; }
      if (name === "doc_update") { if (ROLE==="student" && ["config","people","public","formStatus"].includes(args.p_col)) return { error: { code:"42501", message:"Students can't change that"} }; const r = db.docs.find(x=>x.col===args.p_col&&x.id===args.p_id); if (r) Object.assign(r.data, args.p_patch); save(); return { error:null }; }
    },
    channel(){ const c = { on(){ return c; }, subscribe(){ return c; } }; return c; },
    storage: { from(){ return {
      upload: async (id, b) => { const d = await new Promise(ok=>{ const fr=new FileReader(); fr.onload=()=>ok(fr.result); fr.readAsDataURL(b); }); db.files[id]=d; save(); return { error:null }; },
      createSignedUrls: async ids => ({ data: ids.map(id => ({ signedUrl: db.files[id] || null })) }),
      download: async id => ({ data: await (await fetch(db.files[id])).blob(), error: null })
    }; } }
  }; } };
})();
