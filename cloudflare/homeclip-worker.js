/* kolot-homeclip – storage for "קליפ מהבית" (smartphone clip recorded from home).
 * Binding: BUCKET (R2). No secrets: the studio key is set once with ?a=setup and kept hashed in R2 (hc/config.json).
 * Participants open a link with their own token and upload one video per take; the studio page reads everything,
 * syncs, renders the clip in the browser and exports a Premiere project. Objects live under hc/. */
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,X-Key,Range', 'Access-Control-Expose-Headers': 'Content-Length,Content-Range,Accept-Ranges' };
const MAX_VIDEO = 90e6, MAX_TAKES = 12;
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const rnd = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => b.toString(16).padStart(2, '0')).join('');
async function sha(s) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join(''); }
async function getJ(env, k) { const o = await env.BUCKET.get(k); return o ? o.json() : null; }
const putJ = (env, k, v) => env.BUCKET.put(k, JSON.stringify(v), { httpMetadata: { contentType: 'application/json' } });
const okId = s => /^[a-f0-9]{16}$/.test(s || ''), okTok = s => /^[a-f0-9]{20}$/.test(s || '');

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    try { return await route(req, env); } catch (e) { return J({ ok: false, error: String(e && e.message || e) }, 500); }
  }
};

async function isStaff(req, env, u) {
  const key = req.headers.get('X-Key') || u.searchParams.get('key') || '';
  const c = await getJ(env, 'hc/config.json');
  return !!(c && key && (await sha('hc|' + key)) === c.h);
}

async function route(req, env) {
  const u = new URL(req.url), q = u.searchParams, a = q.get('a') || '';
  if (a === 'ping') return J({ ok: true, service: 'kolot-homeclip', setup: !!(await getJ(env, 'hc/config.json')) });
  if (a === 'f') return serve(req, env, q.get('k') || '');
  if (a === 'setup') {
    if (await getJ(env, 'hc/config.json')) return J({ ok: false, error: 'already set' }, 403);
    const b = await req.json(); const key = String(b.key || ''); if (key.length < 16) return J({ ok: false, error: 'key too short' }, 400);
    await putJ(env, 'hc/config.json', { h: await sha('hc|' + key), at: Date.now() }); return J({ ok: true });
  }
  const id = q.get('id') || '';
  /* ---------- participant ---------- */
  if (a === 'p' || a === 'up' || a === 'pick') {
    if (!okId(id)) return J({ ok: false, error: 'הקישור לא תקין' }, 400);
    const p = await getJ(env, 'hc/p/' + id + '.json'); if (!p) return J({ ok: false, error: 'הפרויקט לא נמצא' }, 404);
    const t = q.get('t') || ''; const who = (p.people || []).find(x => x.tok === t);
    if (!okTok(t) || !who) return J({ ok: false, error: 'הקישור לא תקין. פתחו אותו במלואו.' }, 403);
    const tk = 'hc/t/' + id + '/' + who.k + '.json';
    const takes = (await getJ(env, tk)) || {};
    const mine = p.items.filter(it => who.all || (it.who || []).includes(who.k));
    if (a === 'p') return J({ ok: true, title: p.title, song: p.song, dur: p.dur, lines: p.lines, items: mine, person: { k: who.k, name: who.name, all: !!who.all }, people: p.people.map(x => ({ k: x.k, name: x.name })), takes, closed: !!p.closed });
    if (p.closed) return J({ ok: false, error: 'ההקלטות לפרויקט הזה נסגרו' }, 403);
    const item = q.get('item') || ''; const it = mine.find(x => x.id === item); if (!it) return J({ ok: false, error: 'פריט לא קיים' }, 400);
    const as = q.get('as') && who.all ? q.get('as') : who.k; // the "all lines" link records in the name of the item's singer
    const isA = q.get('kind') === 'a'; const slot = item + '|' + as + (isA ? '|a' : '');
    if (a === 'up') {
      if (req.method !== 'PUT') return J({ ok: false }, 405);
      const list = takes[slot] || []; if (list.length >= MAX_TAKES) return J({ ok: false, error: 'אפשר עד ' + MAX_TAKES + ' צילומים לכל שורה' }, 400);
      const len = +(req.headers.get('Content-Length') || 0); if (len > MAX_VIDEO) return J({ ok: false, error: 'הסרטון גדול מדי' }, 413);
      const ext = isA ? 'wav' : (/^(mp4|webm|mov)$/.test(q.get('ext') || '') ? q.get('ext') : 'mp4');
      const n = list.reduce((m, x) => Math.max(m, x.n), 0) + 1;
      const key = 'hc/v/' + id + '/' + item + '-' + as + (isA ? '-voice' : '') + '-' + n + '-' + rnd(4) + '.' + ext;
      const ct = isA ? 'audio/wav' : (req.headers.get('Content-Type') || 'video/' + ext);
      const put = await env.BUCKET.put(key, req.body, { httpMetadata: { contentType: ct } });
      if (!put || put.size < 2000) { if (put) await env.BUCKET.delete(key); return J({ ok: false, error: 'הסרטון לא הגיע במלואו' }, 400); }
      const meta = { n, key, size: put.size, at: Date.now(), est: +q.get('est') || null, lat: +q.get('lat') || null, kind: isA ? 'a' : 'v', w: +q.get('w') || 0, h: +q.get('h') || 0, by: who.k, ua: (req.headers.get('User-Agent') || '').slice(0, 160) };
      list.forEach(x => delete x.sel); meta.sel = true; list.push(meta); takes[slot] = list;
      await putJ(env, tk, takes); return J({ ok: true, n, key, size: put.size });
    }
    if (a === 'pick') {
      const b = await req.json(); const list = takes[(b.item || '') + '|' + (b.as && who.all ? b.as : who.k) + (b.kind === 'a' ? '|a' : '')] || [];
      if (!list.some(x => x.n === b.n)) return J({ ok: false, error: 'לא נמצא' }, 404);
      list.forEach(x => { if (x.n === b.n) x.sel = true; else delete x.sel; }); await putJ(env, tk, takes); return J({ ok: true });
    }
  }
  /* ---------- studio ---------- */
  if (!(await isStaff(req, env, u))) return J({ ok: false, error: 'צריך מפתח סטודיו' }, 403);
  if (a === 'list') {
    const l = await env.BUCKET.list({ prefix: 'hc/p/' }); const out = [];
    for (const o of l.objects) { const p = await getJ(env, o.key); if (p) out.push({ id: p.id, title: p.title, created: p.created, people: p.people.length, items: p.items.length, closed: !!p.closed }); }
    return J({ ok: true, projects: out.sort((x, y) => y.created - x.created) });
  }
  if (a === 'new') {
    const b = await req.json(); const pid = rnd(8);
    const people = (b.people || []).slice(0, 60).map((x, i) => ({ k: 'p' + i, name: String(x.name || x).slice(0, 40), tok: rnd(10) }));
    if (b.allLink !== false) people.push({ k: 'all', name: 'כל השורות', tok: rnd(10), all: true });
    const p = { id: pid, created: Date.now(), title: String(b.title || 'קליפ מהבית').slice(0, 120), dur: +b.dur || 0, song: null, lines: b.lines || [], items: b.items || [], people, sections: b.sections || [], studio: {} };
    await putJ(env, 'hc/p/' + pid + '.json', p); return J({ ok: true, id: pid, people });
  }
  if (!okId(id)) return J({ ok: false, error: 'bad id' }, 400);
  const p = await getJ(env, 'hc/p/' + id + '.json'); if (!p) return J({ ok: false, error: 'not found' }, 404);
  if (a === 'song') {
    if (req.method !== 'PUT') return J({ ok: false }, 405);
    const ext = /^(mp3|m4a|wav)$/.test(q.get('ext') || '') ? q.get('ext') : 'mp3';
    const role = q.get('role') === 'playback' ? 'playback' : 'song'; const key = 'hc/s/' + id + '/' + role + '-' + rnd(4) + '.' + ext;
    await env.BUCKET.put(key, req.body, { httpMetadata: { contentType: ext === 'mp3' ? 'audio/mpeg' : 'audio/' + ext } });
    p[role] = key; await putJ(env, 'hc/p/' + id + '.json', p); return J({ ok: true, key });
  }
  if (a === 'all') {
    const takes = {};
    for (const who of p.people) { const t = await getJ(env, 'hc/t/' + id + '/' + who.k + '.json'); if (t) Object.assign(takes, t); }
    return J({ ok: true, project: p, takes });
  }
  if (a === 'set') { // studio choices: chosen take per item, sync nudges, closed flag, people/items edits
    const b = await req.json();
    if (b.studio) p.studio = b.studio;
    if (typeof b.closed === 'boolean') p.closed = b.closed;
    if (b.items) p.items = b.items;
    if (b.title) p.title = String(b.title).slice(0, 120);
    await putJ(env, 'hc/p/' + id + '.json', p); return J({ ok: true });
  }
  return J({ ok: false, error: 'unknown action' }, 400);
}

async function serve(req, env, k) {
  if (!/^hc\/(v|s|o)\/[a-f0-9]{16}\/[^/]{1,160}$/.test(k)) return J({ ok: false, error: 'bad key' }, 400);
  const range = req.headers.get('Range'); let r = null;
  if (range) { const m = /bytes=(\d*)-(\d*)/.exec(range); if (m) { const s = m[1] === '' ? null : +m[1], e = m[2] === '' ? null : +m[2]; r = s === null ? { suffix: e } : (e === null ? { offset: s } : { offset: s, length: e - s + 1 }); } }
  const o = await env.BUCKET.get(k, r ? { range: r } : {});
  if (!o) return new Response('not found', { status: 404, headers: CORS });
  const h = new Headers(CORS); h.set('Content-Type', o.httpMetadata && o.httpMetadata.contentType || 'application/octet-stream'); h.set('Accept-Ranges', 'bytes'); h.set('Cache-Control', 'private, max-age=86400');
  if (r && o.range) { const off = o.range.offset != null ? o.range.offset : o.size - o.range.length; const len = o.range.length != null ? o.range.length : o.size - off; h.set('Content-Range', 'bytes ' + off + '-' + (off + len - 1) + '/' + o.size); h.set('Content-Length', String(len)); return new Response(o.body, { status: 206, headers: h }); }
  h.set('Content-Length', String(o.size)); return new Response(o.body, { headers: h });
}
