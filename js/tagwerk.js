/* Tagwerk: Aufgaben nach Tagen. Daten privat pro Person in der Artefakt-Datenbank (data/users/<id>/<aufgabe>).
   Fehlt die Datenbank (nicht angemeldet, kein Netz), läuft die Seite lokal im Browser weiter und sagt das im Kopf.
   19.12.2026: Wiederkehr, Notiz, Checkliste, Kategorien. Entscheid Wiederkehr: Beim Abhaken entsteht die nächste Aufgabe
   als eigene Zeile; war die Aufgabe überfällig, wird der nächste Termin nach heute gesucht (Verpasstes staut sich nicht an). */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var LS_KEY = 'tagwerk.v1', LS_FILTER = 'tagwerk.filter', LS_GONE = 'tagwerk.gone', LS_SYNC = 'tagwerk.sync';
  var gone = {};                                   // gelöschte Aufgaben: id -> Zeitpunkt
  var CATS = ['Haushalt', 'Büro', 'Finanzen', 'Freizeit', 'Meta'];
  var REC = { d: 'Täglich', w: 'Werktags', '1w': 'Wöchentlich', '2w': 'Alle 2 Wochen', m: 'Monatlich', y: 'Jährlich' };

  var tasks = new Map();
  var db = null, base = '', mode = 'laden';   // 'laden' | 'konto' | 'lokal'
  var sel = null, delArm = null;
  var addMode = 'heute', addCat = '', filter = '', view = 'heute', LS_VIEW = 'tagwerk.view';
  var pending = false, lastDay = '';
  var gewohnheiten = null;                         // meldet sich über Tagwerk.anmelden an (js/gewohnheiten.js)

  /* ---------- Datum ---------- */
  function pad(n) { return String(n).padStart(2, '0'); }
  function iso(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return iso(new Date()); }
  function parse(s) { var p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
  function addDays(s, n) { var d = parse(s); d.setDate(d.getDate() + n); return iso(d); }
  function addMonths(s, n, anchor) {
    var d = parse(s), day = anchor || d.getDate();
    var x = new Date(d.getFullYear(), d.getMonth() + n, 1);
    var last = new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate();
    x.setDate(Math.min(day, last));
    return iso(x);
  }
  var fWd = new Intl.DateTimeFormat('de-CH', { weekday: 'short' });
  var fWdLong = new Intl.DateTimeFormat('de-CH', { weekday: 'long' });
  var fMon = new Intl.DateTimeFormat('de-CH', { month: 'short' });
  function nice(s) { var d = parse(s); return fWd.format(d).replace('.', '') + ' ' + d.getDate() + '. ' + fMon.format(d).replace('.', ''); }
  function weekday(s) { return fWdLong.format(parse(s)); }
  function newId() {
    try { return crypto.randomUUID().replace(/-/g, '').slice(0, 20); } catch (e) {}
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  /* ---------- Wiederkehr ---------- */
  function step(s, t) {
    switch (t.rec) {
      case 'w': var d = addDays(s, 1), wd = parse(d).getDay(); return wd === 6 ? addDays(d, 2) : wd === 0 ? addDays(d, 1) : d;
      case '1w': return addDays(s, 7);
      case '2w': return addDays(s, 14);
      case 'm': return addMonths(s, 1, t.anchor);
      case 'y': return addMonths(s, 12, t.anchor);
      default: return addDays(s, 1);
    }
  }
  function nextDate(t) {
    var t0 = today(), n = t.date || t0, i = 0;
    do { n = step(n, t); i++; } while (n <= t0 && i < 800);
    return n;
  }
  function withDate(t, date) { return Object.assign({}, t, { date: date, anchor: date ? parse(date).getDate() : 0, pos: null }); }

  /* ---------- Speicher ---------- */
  function norm(id, v) {
    return {
      id: id, text: String(v.text || ''), date: v.date || '', done: !!v.done, doneAt: v.doneAt || '', created: v.created || 0,
      cat: CATS.indexOf(v.cat) >= 0 ? v.cat : '', rec: REC[v.rec] ? v.rec : '', anchor: v.anchor || 0,
      note: typeof v.note === 'string' ? v.note : '', nextId: v.nextId || '', pos: typeof v.pos === 'number' ? v.pos : null,
      items: Array.isArray(v.items) ? v.items.map(function (x) { return { t: String((x && x.t) || ''), d: !!(x && x.d) }; }) : [],
      upd: typeof v.upd === 'number' ? v.upd : 0
    };
  }
  function clean(t) {
    return { text: t.text, date: t.date || '', done: !!t.done, doneAt: t.doneAt || '', created: t.created, cat: t.cat || '', rec: t.rec || '',
      anchor: t.anchor || 0, note: t.note || '', nextId: t.nextId || '', pos: typeof t.pos === 'number' ? t.pos : null, items: t.items || [],
      upd: t.upd || 0 };
  }
  function loadLocal() {
    try {
      var a = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
      tasks = new Map(a.map(function (t) { return [t.id, norm(t.id, t)]; }));
    } catch (e) { tasks = new Map(); }
    try { gone = JSON.parse(localStorage.getItem(LS_GONE) || '{}') || {}; } catch (e) { gone = {}; }
  }
  function saveLocal() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(Array.from(tasks.values()))); localStorage.setItem(LS_GONE, JSON.stringify(gone)); } catch (e) {}
  }
  function put(t, quiet) {
    t = Object.assign({}, t, { upd: Date.now() });   // Zeitpunkt der letzten Änderung: entscheidet beim Abgleich
    tasks.set(t.id, t);
    if (!quiet) render();
    if (mode === 'konto') {
      db.doc(base + '/' + t.id).set(clean(t)).catch(function () { setStand('SPEICHERN FEHLGESCHLAGEN'); });
    } else { saveLocal(); soon(); }
  }
  function remove(id) {
    tasks.delete(id);
    gone[id] = Date.now();                          // Grabstein, damit die Löschung auch auf dem anderen Gerät ankommt
    if (sel === id) sel = null;
    render();
    if (mode === 'konto') {
      db.doc(base + '/' + id).delete().catch(function () { setStand('LÖSCHEN FEHLGESCHLAGEN'); });
    } else { saveLocal(); soon(); }
  }
  function setStand(s) { $('stand').textContent = s; }
  function standText() {
    if (mode === 'lokal' && syncOn()) { setStand(syncMsg); return; }
    setStand(mode === 'konto' ? 'IM KONTO GESPEICHERT' : mode === 'lokal' ? 'NUR AUF DIESEM GERÄT' : 'LÄDT');
  }
  function cur(id) { return tasks.get(id); }

  function goLocal() {
    if (mode === 'konto') return;
    mode = 'lokal'; loadLocal(); standText(); render(); sync();
  }
  async function start() {
    var timer = setTimeout(goLocal, 10000);
    try {
      if (!self.claude || !self.claude.use) { clearTimeout(timer); goLocal(); return; }
      var d = await self.claude.use('db');
      var u = await self.claude.use('user');
      var uid = u && u.id ? await u.id() : null;
      if (!d || !uid) { clearTimeout(timer); goLocal(); return; }
      db = d; base = 'data/users/' + uid;
      db.collection(base).onSnapshot(function (snap) {
        clearTimeout(timer);
        var m = new Map();
        snap.docs.forEach(function (x) { var v = x.data(); if (v && typeof v.text === 'string') m.set(x.id, norm(x.id, v)); });
        tasks = m; mode = 'konto'; standText(); render();
      }, function () { clearTimeout(timer); goLocal(); });
    } catch (e) { clearTimeout(timer); goLocal(); }
  }

  /* ---------- Abgleich über ein privates GitHub-Repo (19.12.2026) ----------
     Wie bei GÄPP: eine JSON-Datei im privaten Repo, Adresse und Token bleiben im Browser.
     Anders als GÄPP wird pro Aufgabe zusammengeführt statt ganze Stände ersetzt: jede Aufgabe trägt
     den Zeitpunkt ihrer letzten Änderung (upd), die jüngere Fassung gewinnt. Gelöschtes bleibt
     als Grabstein (gone) 90 Tage in der Datei, damit es nicht vom anderen Gerät zurückkommt.
     So gehen Änderungen auf Handy und PC nicht verloren, auch wenn beide offline gearbeitet haben. */
  var SYNC_VOR = { repo: '', pfad: 'tagwerk-daten.json', zweig: 'main', token: '' };
  var syncMsg = 'NUR AUF DIESEM GERÄT', syncBusy = false, syncAgain = false, syncTimer = null, syncDetail = '';
  function syncConf() {
    try { return Object.assign({}, SYNC_VOR, JSON.parse(localStorage.getItem(LS_SYNC) || '{}')); } catch (e) { return Object.assign({}, SYNC_VOR); }
  }
  function syncOn() { var c = syncConf(); return !!(c.repo && c.token); }
  function setSync(msg, detail) { syncMsg = msg; if (detail != null) syncDetail = detail; if (mode === 'lokal') standText(); }
  function soon() { if (!syncOn()) return; clearTimeout(syncTimer); syncTimer = setTimeout(sync, 1500); }
  function b64dec(b) { return new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\n/g, '')), function (c) { return c.charCodeAt(0); })); }
  function b64enc(t) {
    var by = new TextEncoder().encode(t), bin = '';
    for (var i = 0; i < by.length; i += 0x8000) bin += String.fromCharCode.apply(null, by.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function apiUrl(c) { return 'https://api.github.com/repos/' + c.repo.trim() + '/contents/' + encodeURIComponent(c.pfad).replace(/%2F/g, '/'); }
  function hdr(c) { return { Authorization: 'Bearer ' + c.token.trim(), Accept: 'application/vnd.github+json' }; }
  async function holen(c) {
    var a = await fetch(apiUrl(c) + '?ref=' + encodeURIComponent(c.zweig), { cache: 'no-store', headers: hdr(c) });
    if (a.status === 404) return { data: null, sha: null };
    if (!a.ok) throw new Error('HTTP ' + a.status);
    var j = await a.json();
    return { data: JSON.parse(b64dec(j.content)), sha: j.sha };
  }
  function pruneGone(g) {
    var cut = Date.now() - 90 * 864e5, o = {};
    Object.keys(g).forEach(function (k) { if (g[k] > cut) o[k] = g[k]; });
    return o;
  }
  function stand(list, g) {                         // vergleichbarer Abdruck eines Stands
    var a = list.map(function (t) { var c = clean(t); c.id = t.id; return c; }).sort(function (x, y) { return x.id < y.id ? -1 : 1; });
    var gg = {}; Object.keys(g).sort().forEach(function (k) { gg[k] = g[k]; });
    return { tasks: a, gone: gg };
  }
  function zusammen(remote) {                       // remote in den lokalen Stand mischen; true, wenn sich lokal etwas änderte
    var changed = false, rg = (remote && remote.gone) || {};
    Object.keys(rg).forEach(function (id) { if (!(gone[id] >= rg[id])) gone[id] = rg[id]; });
    ((remote && remote.tasks) || []).forEach(function (v) {
      if (!v || !v.id || typeof v.text !== 'string') return;
      var r = norm(v.id, v), l = tasks.get(r.id);
      if (gone[r.id] && gone[r.id] >= r.upd) return;
      if (!l || r.upd > l.upd) { tasks.set(r.id, r); changed = true; }
    });
    tasks.forEach(function (t, id) { if (gone[id] && gone[id] >= t.upd) { tasks.delete(id); changed = true; } });
    gone = pruneGone(gone);
    return changed;
  }
  /* Eine Datei holen, mischen und bei Unterschied zurückschreiben. q: mischen(data), meins(), ihres(data), leer() (optional) */
  async function dateiAbgleichen(c, q) {
    for (var versuch = 0; versuch < 3; versuch++) {
      var r = await holen(c);
      if (r.data) q.mischen(r.data);
      var mine = q.meins();
      if (r.data ? JSON.stringify(mine) === JSON.stringify(q.ihres(r.data)) : q.leer && q.leer()) return;
      var body = Object.assign({ version: 1, app: 'Tagwerk', geaendert: new Date().toISOString() }, mine);
      var a = await fetch(apiUrl(c), { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, hdr(c)),
        body: JSON.stringify({ message: 'Tagwerk ' + new Date().toLocaleString('de-CH'), content: b64enc(JSON.stringify(body, null, 1)),
          branch: c.zweig, sha: r.sha || undefined }) });
      if (a.status === 409 || a.status === 422) continue;   // jemand war schneller: neu holen und noch einmal mischen
      if (!a.ok) throw new Error('HTTP ' + a.status);
      return;
    }
  }
  async function sync() {
    if (mode !== 'lokal' || !syncOn()) return;
    if (syncBusy) { syncAgain = true; return; }
    if (!navigator.onLine) { setSync('OFFLINE · ABGLEICH SPÄTER'); return; }
    syncBusy = true; syncAgain = false; clearTimeout(syncTimer);
    var c = syncConf();
    setSync('GLEICHT AB …');
    try {
      await dateiAbgleichen(c, {
        mischen: function (data) { if (zusammen(data)) { saveLocal(); render(); } },
        meins: function () { return stand(Array.from(tasks.values()), gone); },
        ihres: function (data) {
          return stand((data.tasks || []).filter(function (v) { return v && v.id && typeof v.text === 'string'; })
            .map(function (v) { return norm(v.id, v); }), data.gone || {});
        }
      });
      // Gewohnheiten liegen in einer eigenen Datei neben den Aufgaben (js/gewohnheiten.js)
      if (gewohnheiten) await dateiAbgleichen(Object.assign({}, c, { pfad: c.pfad.replace(/[^\/]*$/, 'gewohnheiten.json') }), gewohnheiten);
      var z = new Date();
      setSync('ABGEGLICHEN ' + pad(z.getHours()) + ':' + pad(z.getMinutes()), 'Zuletzt abgeglichen um ' + z.toLocaleTimeString('de-CH') + '.');
    } catch (e) {
      var m = String(e && e.message || e);
      setSync('ABGLEICH MISSLANG', /401|403/.test(m) ? 'Token ungültig oder ohne Schreibrecht (' + m + ').' : /404/.test(m) ? 'Repo nicht gefunden (' + m + ').' : 'Fehler: ' + m);
    }
    syncBusy = false;
    if (syncAgain) sync();
  }
  window.addEventListener('online', function () { sync(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') sync(); });
  setInterval(function () { if (document.visibilityState === 'visible') sync(); }, 120000);

  /* Einstellungen: Tippen auf den Stand oben rechts */
  function syncDialog() {
    var d = $('syncdlg'), c = syncConf();
    $('s-repo').value = c.repo; $('s-token').value = c.token; $('s-pfad').value = c.pfad;
    $('s-info').textContent = syncOn() ? (syncDetail || syncMsg) : 'Nicht verbunden. Die Aufgaben liegen nur in diesem Browser.';
    $('s-trennen').hidden = !syncOn();
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
  }
  $('stand').addEventListener('click', function () { if (mode === 'lokal') syncDialog(); });
  $('s-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var c = syncConf();
    c.repo = $('s-repo').value.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
    c.token = $('s-token').value.trim(); c.pfad = $('s-pfad').value.trim() || SYNC_VOR.pfad;
    try { localStorage.setItem(LS_SYNC, JSON.stringify(c)); } catch (x) {}
    $('syncdlg').close();
    sync();
  });
  $('s-trennen').addEventListener('click', function () {
    var c = syncConf(); c.token = '';
    try { localStorage.setItem(LS_SYNC, JSON.stringify(c)); } catch (x) {}
    $('syncdlg').close(); setSync('NUR AUF DIESEM GERÄT', '');
    standText();
  });
  $('s-zu').addEventListener('click', function () { $('syncdlg').close(); });

  /* ---------- Anzeige ---------- */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(cls, text, fn, extra) {
    var b = el('button', cls, text); b.type = 'button';
    b.addEventListener('click', function () { if (document.activeElement && document.activeElement !== b && document.activeElement.blur) document.activeElement.blur(); fn(); });
    if (extra) Object.keys(extra).forEach(function (k) { b.setAttribute(k, extra[k]); });
    return b;
  }
  function sortTasks(a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return (a.pos != null ? a.pos : a.created || 0) - (b.pos != null ? b.pos : b.created || 0);   // von Hand verschoben (pos) oder nach Erfassung
  }
  function cnt(n) { return n + (n === 1 ? ' AUFGABE' : ' AUFGABEN'); }

  function dow(s) { return (parse(s).getDay() + 6) % 7; }
  function range(v, t0) {            // null = alles
    var we = addDays(t0, 6 - dow(t0));
    if (v === 'heute') return [t0, t0];
    if (v === 'morgen') return [addDays(t0, 1), addDays(t0, 1)];
    if (v === 'woche') return [t0, we];
    if (v === 'naechste') return [addDays(we, 1), addDays(we, 7)];
    return null;
  }
  function counts() {
    var t0 = today(), c = { heute: 0, morgen: 0, woche: 0, naechste: 0, alle: 0 }, we = addDays(t0, 6 - dow(t0)), t1 = addDays(t0, 1), nw = addDays(we, 7);
    tasks.forEach(function (t) {
      if (t.done || (filter && t.cat !== filter)) return;
      c.alle++;
      if (!t.date) return;
      if (t.date <= t0) c.heute++;
      if (t.date === t1) c.morgen++;
      if (t.date <= we) c.woche++;
      if (t.date > we && t.date <= nw) c.naechste++;
    });
    return c;
  }
  function showCounts() {
    var c = counts();
    document.querySelectorAll('#ansicht button').forEach(function (b) { b.querySelector('.zahl').textContent = c[b.dataset.v]; });
  }
  function groups() {
    var t0 = today(), horizont = addDays(t0, 6);
    var vis = Array.from(tasks.values()).filter(function (t) {
      if (filter && t.cat !== filter) return false;
      if (!t.done) return true;
      var ref = t.doneAt && t.doneAt > (t.date || '') ? t.doneAt : (t.date || t.doneAt || t0);
      return ref >= t0;                              // Erledigtes verschwindet, wenn sein Tag vorbei ist
    });
    var out = [];
    var r = range(view, t0);
    var over = vis.filter(function (t) { return !t.done && t.date && t.date < t0; });
    if (view === 'morgen' || view === 'naechste') over = [];
    if (over.length) out.push({ key: 'over', name: 'Überfällig', meta: over.length + ' OFFEN', list: over, over: true });
    var n0 = r ? Math.round((parse(r[0]) - parse(t0)) / 864e5) : 0, n1 = r ? Math.round((parse(r[1]) - parse(t0)) / 864e5) : 6;
    for (var i = n0; i <= n1; i++) {
      var day = addDays(t0, i);
      var list = vis.filter(function (t) { return t.date === day || (i === 0 && t.done && t.date && t.date < t0); }); // heute Erledigtes bleibt heute sichtbar
      if (i < 2 && (!r || view !== 'woche' || i === 0) && (!r || view !== 'naechste') && (!r || view !== 'morgen' || i === 1) && (!r || view !== 'heute' || i === 0) || list.length || (!r && i < 2)) {
        out.push({ key: day, name: i === 0 ? 'Heute' : i === 1 ? 'Morgen' : weekday(day), meta: nice(day), list: list, day: day,
          empty: i === 0 ? 'Nichts offen für heute.' : 'Noch nichts geplant.' });
      }
    }
    var later = r ? [] : vis.filter(function (t) { return t.date && t.date > horizont; });
    if (later.length) out.push({ key: 'later', name: 'Später', meta: cnt(later.length), list: later });
    var none = r ? [] : vis.filter(function (t) { return !t.date; });
    if (none.length) out.push({ key: 'none', name: 'Ohne Tag', meta: cnt(none.length), list: none });
    out.forEach(function (g) {
      g.list.sort(g.key === 'later' ? function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : sortTasks(a, b); } : sortTasks);
      var open = g.list.filter(function (t) { return !t.done; }).length;
      if (g.day) g.meta = g.meta + (g.list.length ? ' · ' + open + ' OFFEN' : '');
    });
    return out;
  }

  function metaOf(t) {
    var p = [];
    if (t.cat) p.push(t.cat);
    if (t.rec) p.push(REC[t.rec]);
    if (t.items.length) p.push(t.items.filter(function (x) { return x.d; }).length + '/' + t.items.length);
    if (t.note) p.push('Notiz');
    return p.join(' · ');
  }

  function toggleDone(id) {
    var t = cur(id); if (!t) return;
    if (!t.done) {
      var n = Object.assign({}, t, { done: true, doneAt: today() });
      if (t.rec) {
        var nid = newId();
        n.nextId = nid;
        put({ id: nid, text: t.text, date: nextDate(t), done: false, doneAt: '', created: Date.now(), cat: t.cat, rec: t.rec,
          anchor: t.anchor || (t.date ? parse(t.date).getDate() : 0), note: t.note, nextId: '',
          items: t.items.map(function (x) { return { t: x.t, d: false }; }) }, true);
      }
      put(n);
    } else {
      var o = Object.assign({}, t, { done: false, doneAt: '' });
      var nx = t.nextId && cur(t.nextId);
      if (nx && !nx.done) { o.nextId = ''; put(o, true); remove(nx.id); } else { put(o); }
    }
  }

  function chips(list, value, fn, label) {
    var w = el('div', 'wahl klein'); w.setAttribute('role', 'group'); w.setAttribute('aria-label', label);
    list.forEach(function (c) {
      var b = el('button', null, c); b.type = 'button';
      b.setAttribute('aria-pressed', value === c ? 'true' : 'false');
      b.addEventListener('click', function () { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); fn(c); });
      w.appendChild(b);
    });
    return w;
  }

  var sub = null;                       // welcher Bereich der gewählten Aufgabe offen ist
  function panel(t) {
    var id = t.id;
    var p = el('div', 'panel');

    /* Zeile 1: Text und Reihenfolge */
    var z1 = el('div', 'panel-zeile');
    var f = el('input', 'eingabe'); f.type = 'text'; f.value = t.text; f.maxLength = 200; f.setAttribute('aria-label', 'Text ändern');
    function commitText(quiet) { var c = cur(id), v = f.value.trim(); if (c && v && v !== c.text) put(Object.assign({}, c, { text: v }), quiet); }
    f.addEventListener('keydown', function (e) { if (e.key === 'Enter') { f.blur(); } });
    f.addEventListener('blur', function () { commitText(true); });
    z1.appendChild(f);
    z1.appendChild(button('neben pfeil', '↑', function () { move(id, -1); }, { 'aria-label': 'Nach oben' }));
    z1.appendChild(button('neben pfeil', '↓', function () { move(id, 1); }, { 'aria-label': 'Nach unten' }));
    p.appendChild(z1);

    /* Zeile 2: Eigenschaften als ruhige Zeile, jeweils nur ein Bereich offen */
    var done = t.items.filter(function (x) { return x.d; }).length;
    var tagTxt = !t.date ? 'Ohne Tag' : t.date === today() ? 'Heute' : t.date === addDays(today(), 1) ? 'Morgen' : nice(t.date);
    var defs = [
      ['tag', tagTxt], ['kat', t.cat || 'Kategorie'], ['wdh', t.rec ? REC[t.rec] : 'Wiederkehr'],
      ['notiz', t.note ? 'Notiz ●' : 'Notiz'], ['liste', t.items.length ? 'Liste ' + done + '/' + t.items.length : 'Liste']
    ];
    var z2 = el('div', 'eigen');
    defs.forEach(function (d) {
      var b = button('eig', d[1], function () { sub = sub === d[0] ? null : d[0]; render(); }, { 'aria-pressed': sub === d[0] ? 'true' : 'false' });
      z2.appendChild(b);
    });
    p.appendChild(z2);

    var box = el('div', 'bereich');
    if (sub === 'tag') {
      var k = el('div', 'panel-knoepfe');
      k.appendChild(button('neben', 'Heute', function () { var c = cur(id); if (c) put(withDate(c, today())); }));
      k.appendChild(button('neben', 'Morgen', function () { var c = cur(id); if (c) put(withDate(c, addDays(today(), 1))); }));
      k.appendChild(button('neben', 'Ohne Tag', function () { var c = cur(id); if (c && !c.rec) put(withDate(c, '')); }));
      var di = el('input', 'datum'); di.type = 'date'; di.value = t.date || ''; di.setAttribute('aria-label', 'Datum ändern');
      di.addEventListener('change', function () { var c = cur(id); if (c && di.value) { di.blur(); put(withDate(c, di.value)); } });
      k.appendChild(di);
      box.appendChild(k);
    } else if (sub === 'kat') {
      box.appendChild(chips(CATS, t.cat, function (c) {
        var x = cur(id); if (x) put(Object.assign({}, x, { cat: x.cat === c ? '' : c }));
      }, 'Kategorie'));
    } else if (sub === 'wdh') {
      var s = el('select', 'auswahl'); s.setAttribute('aria-label', 'Wiederholung');
      [['', 'Nie']].concat(Object.keys(REC).map(function (k2) { return [k2, REC[k2]]; })).forEach(function (o) {
        var op = el('option', null, o[1]); op.value = o[0]; if (o[0] === t.rec) op.selected = true; s.appendChild(op);
      });
      s.addEventListener('change', function () {
        var c = cur(id); if (!c) return;
        var v = s.value;
        s.blur();
        var u = Object.assign({}, c, { rec: v });
        if (v && !c.date) u = withDate(u, today());          // Wiederkehrendes braucht einen Starttag
        else if (v && !c.anchor) u.anchor = parse(c.date).getDate();
        put(u);
      });
      box.appendChild(s);
    } else if (sub === 'notiz') {
      var n = el('textarea', 'notiz'); n.value = t.note; n.maxLength = 2000; n.rows = 3; n.setAttribute('aria-label', 'Notiz');
      n.addEventListener('blur', function () { var c = cur(id); if (c && n.value !== c.note) put(Object.assign({}, c, { note: n.value }), true); });
      box.appendChild(n);
    } else if (sub === 'liste') {
      var ul = el('ul', 'punkte');
      t.items.forEach(function (it, i) {
        var li = el('li', 'punkt' + (it.d ? ' erledigt' : ''));
        var k3 = button('kreis', '', function () {
          var c = cur(id); if (!c) return;
          put(Object.assign({}, c, { items: c.items.map(function (x, j) { return j === i ? { t: x.t, d: !x.d } : x; }) }));
        }, { 'aria-label': (it.d ? 'Wieder öffnen: ' : 'Abhaken: ') + it.t });
        k3.appendChild(document.createElement('i'));
        li.appendChild(k3); li.appendChild(el('span', 'ptext', it.t));
        li.appendChild(button('weg', '×', function () {
          var c = cur(id); if (!c) return;
          put(Object.assign({}, c, { items: c.items.filter(function (x, j) { return j !== i; }) }));
        }, { 'aria-label': 'Punkt entfernen: ' + it.t }));
        ul.appendChild(li);
      });
      box.appendChild(ul);
      var ni = el('input', 'eingabe punkt-neu'); ni.type = 'text'; ni.maxLength = 200; ni.placeholder = 'Punkt hinzufügen'; ni.enterKeyHint = 'done';
      ni.setAttribute('aria-label', 'Neuer Punkt der Checkliste');
      ni.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        var v = ni.value.trim(), c = cur(id);
        if (!v || !c) return;
        ni.value = ''; ni.blur();
        put(Object.assign({}, c, { items: c.items.concat([{ t: v, d: false }]) }));
        var again = document.querySelector('.panel .punkt-neu'); if (again) again.focus();
      });
      box.appendChild(ni);
    }
    if (sub) p.appendChild(box);

    var armed = delArm === id;
    p.appendChild(button('loeschen', armed ? 'Sicher löschen?' : 'Löschen', function () {
      if (armed) { delArm = null; remove(id); } else { delArm = id; render(); }
    }));
    return p;
  }

  function move(id, dir) {            // innerhalb der Gruppe um eine Stelle verschieben
    var g = groups().filter(function (x) { return x.list.some(function (t) { return t.id === id; }); })[0];
    if (!g || g.key === 'later') return;   // «Später» ist nach Datum geordnet
    var list = g.list.slice(), i = list.findIndex(function (t) { return t.id === id; }), j = i + dir;
    if (j < 0 || j >= list.length || list[j].done || list[i].done) return;
    var tmp = list[i]; list[i] = list[j]; list[j] = tmp;
    list.forEach(function (t, n) { var c = cur(t.id); if (c && c.pos !== n) put(Object.assign({}, c, { pos: n }), true); });
    render();
  }
  function row(t, g) {
    var li = el('li', 'zeile' + (t.done ? ' erledigt' : '') + (sel === t.id ? ' offen-sel' : ''));
    li.dataset.id = t.id;
    if (!t.done && g.key !== 'later') li.dataset.drag = '1';   // «Später» ist nach Datum geordnet
    var kopf = el('div', 'zeile-kopf');
    var kreis = button('kreis', '', function () { toggleDone(t.id); },
      { 'aria-label': t.done ? 'Wieder öffnen: ' + t.text : 'Abhaken: ' + t.text });
    kreis.appendChild(document.createElement('i'));
    var txt = button('text', '', function () { sel = sel === t.id ? null : t.id; sub = null; delArm = null; render(); }, { 'aria-expanded': sel === t.id ? 'true' : 'false' });
    txt.appendChild(el('span', 't', t.text));
    var m = metaOf(t);
    if (m) txt.appendChild(el('span', 'm', m));
    kopf.appendChild(kreis); kopf.appendChild(txt); li.appendChild(kopf);
    if (sel === t.id) li.appendChild(panel(t));
    return li;
  }

  function fieldFocused() {
    var a = document.activeElement;
    return !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && $('tage').contains(a));
  }
  function render() {
    if (fieldFocused() || drag) { pending = true; return; }   // ein Feld im Fokus oder eine gezogene Zeile wird nicht neu gebaut
    pending = false;
    lastDay = today();
    var frag = document.createDocumentFragment();
    groups().forEach(function (g) {
      var s = el('div', 'tag');
      var kopf = el('div', 'tag-kopf');
      var links = el('div');
      links.appendChild(el('div', 'kat', g.name));
      links.appendChild(el('div', 'meta', g.meta));
      kopf.appendChild(links);
      if (g.over) {
        kopf.appendChild(button('neben', 'Alle auf heute', function () {
          var t0 = today();
          g.list.forEach(function (t) { var c = cur(t.id); if (c) put(withDate(c, t0), true); });
          render();
        }));
      }
      s.appendChild(kopf);
      if (g.list.length) {
        var ul = el('ul', 'liste');
        g.list.forEach(function (t) { ul.appendChild(row(t, g)); });
        s.appendChild(ul);
      } else if (g.empty) {
        s.appendChild(el('p', 'leer', g.empty));
      }
      frag.appendChild(s);
    });
    if (!frag.childNodes.length) frag.appendChild(el('p', 'leer', 'Nichts offen.'));
    $('tage').replaceChildren(frag);
    showCounts();
    if (gewohnheiten) gewohnheiten.zeigen(view, mode);
  }
  document.addEventListener('focusout', function () {
    if (pending) setTimeout(function () { if (pending && !fieldFocused()) render(); }, 0);
  });

  /* ---------- Ziehen (19.12.2026) ----------
     Finger: Zeile kurz gedrückt halten, dann ziehen. Maus: Zeile packen und ziehen.
     Nur innerhalb einer Gruppe, nur offene Aufgaben; ↑ ↓ im Bearbeiten bleiben als Rückfall. */
  var drag = null, press = null, eatClick = false;
  var HOLD = 380, SLOP = 8;
  function dragRow(target) {
    if (!target.closest || !target.closest('.zeile-kopf')) return null;
    var li = target.closest('.zeile');
    return li && li.dataset.drag ? li : null;
  }
  function begin(li, clientY) {
    var ul = li.parentNode;
    var rows = Array.prototype.filter.call(ul.children, function (r) { return r.dataset.drag; });
    if (rows.length < 2) return false;
    var sy = window.scrollY;
    drag = { li: li, rows: rows, from: rows.indexOf(li), to: rows.indexOf(li), y0: clientY + sy, cy: clientY, h: li.offsetHeight,
      mids: rows.map(function (r) { var b = r.getBoundingClientRect(); return b.top + b.height / 2 + sy; }) };
    li.classList.add('zieht'); ul.classList.add('beim-ziehen'); document.body.classList.add('am-ziehen');
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
    requestAnimationFrame(edgeScroll);
    return true;
  }
  function update(clientY) {
    var d = drag; if (!d) return;
    d.cy = clientY;
    var dy = clientY + window.scrollY - d.y0, c = d.mids[d.from] + dy, to = d.from, n = d.rows.length;
    while (to + 1 < n && c > d.mids[to + 1]) to++;
    while (to - 1 >= 0 && c < d.mids[to - 1]) to--;
    d.to = to;
    d.li.style.transform = 'translateY(' + dy + 'px)';
    d.rows.forEach(function (r, i) {
      if (i === d.from) return;
      var s = d.from < i && i <= to ? -d.h : to <= i && i < d.from ? d.h : 0;
      r.style.transform = s ? 'translateY(' + s + 'px)' : '';
    });
  }
  function edgeScroll() {
    if (!drag) return;
    var e = 64, v = drag.cy < e ? -(e - drag.cy) / 4 : drag.cy > innerHeight - e ? (drag.cy - innerHeight + e) / 4 : 0;
    if (v) { window.scrollBy(0, v); update(drag.cy); }
    requestAnimationFrame(edgeScroll);
  }
  function finish() {
    var d = drag; if (!d) return;
    drag = null;
    eatClick = true; setTimeout(function () { eatClick = false; }, 60);
    d.rows.forEach(function (r) { r.style.transform = ''; });
    d.li.classList.remove('zieht'); d.li.parentNode.classList.remove('beim-ziehen'); document.body.classList.remove('am-ziehen');
    if (d.to !== d.from) {
      var order = d.rows.slice(); order.splice(d.to, 0, order.splice(d.from, 1)[0]);
      order.forEach(function (r, n) { var c = cur(r.dataset.id); if (c && c.pos !== n) put(Object.assign({}, c, { pos: n }), true); });
    }
    render();
  }
  function cancelPress() { if (press) { clearTimeout(press.timer); press = null; } }
  var tage = $('tage');
  tage.addEventListener('touchstart', function (e) {
    cancelPress();
    if (drag || e.touches.length !== 1) return;
    var li = dragRow(e.target); if (!li) return;
    var t0 = e.touches[0];
    press = { li: li, x: t0.clientX, y: t0.clientY, timer: setTimeout(function () {
      if (press && press.li === li) { var y = press.y; press = null; begin(li, y); }
    }, HOLD) };
  }, { passive: true });
  tage.addEventListener('touchmove', function (e) {
    var t0 = e.touches[0];
    if (drag) { e.preventDefault(); update(t0.clientY); return; }
    if (press && (Math.abs(t0.clientX - press.x) > SLOP || Math.abs(t0.clientY - press.y) > SLOP)) cancelPress();
  }, { passive: false });
  tage.addEventListener('touchend', function (e) { cancelPress(); if (drag) { e.preventDefault(); finish(); } });
  tage.addEventListener('touchcancel', function () { cancelPress(); finish(); });
  tage.addEventListener('contextmenu', function (e) { if (dragRow(e.target)) e.preventDefault(); });
  var mouse = null;
  tage.addEventListener('mousedown', function (e) {
    if (e.button !== 0 || drag) return;
    var li = dragRow(e.target); if (li) mouse = { li: li, y: e.clientY };
  });
  document.addEventListener('mousemove', function (e) {
    if (drag && mouse) { e.preventDefault(); update(e.clientY); return; }
    if (mouse && Math.abs(e.clientY - mouse.y) > 5) { if (!begin(mouse.li, mouse.y)) { mouse = null; return; } update(e.clientY); }
  });
  document.addEventListener('mouseup', function () { if (mouse) { mouse = null; finish(); } });
  document.addEventListener('click', function (e) { if (eatClick) { eatClick = false; e.stopPropagation(); e.preventDefault(); } }, true);

  /* ---------- Formular und Filter ---------- */
  function pressed(root, attr, val) {
    document.querySelectorAll(root + ' button').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset[attr] === val ? 'true' : 'false'); });
  }
  function setMode(m) {
    addMode = m; pressed('#wahl', 'w', m);
    var d = $('datum'); d.hidden = m !== 'datum';
    if (m === 'datum' && !d.value) d.value = addDays(today(), 2);
  }
  function setCat(c) { addCat = c; pressed('#kat', 'k', c); }
  function setView(v) {
    view = v; pressed('#ansicht', 'v', v);
    try { localStorage.setItem(LS_VIEW, v); } catch (e) {}
    render();
  }
  document.querySelectorAll('#ansicht button').forEach(function (b) { b.addEventListener('click', function () { setView(b.dataset.v); }); });
  function setFilter(f) {
    filter = f; pressed('#filter', 'f', f);
    try { localStorage.setItem(LS_FILTER, f); } catch (e) {}
    setCat(f);                                     // neue Aufgaben folgen der gewählten Kategorie
    render();
  }
  document.querySelectorAll('#wahl button').forEach(function (b) { b.addEventListener('click', function () { setMode(b.dataset.w); }); });
  document.querySelectorAll('#kat button').forEach(function (b) { b.addEventListener('click', function () { setCat(addCat === b.dataset.k ? '' : b.dataset.k); }); });
  document.querySelectorAll('#filter button').forEach(function (b) { b.addEventListener('click', function () { setFilter(b.dataset.f); }); });
  var breit = window.matchMedia('(min-width: 980px)');      // Desktop: Erfassen steht immer offen in der linken Spalte
  function breiteAnpassen() { if (breit.matches) $('neubox').open = true; }
  if (breit.addEventListener) breit.addEventListener('change', breiteAnpassen);
  breiteAnpassen();
  document.addEventListener('click', function (e) {          // Tippen ausserhalb schliesst das Erfassen-Fenster
    var box = $('neubox');
    if (!breit.matches && box.open && !box.contains(e.target)) box.open = false;
  });
  $('neu').addEventListener('input', function () { $('anlegen').disabled = !$('neu').value.trim(); });
  $('formular').addEventListener('submit', function (e) {
    e.preventDefault();
    var text = $('neu').value.trim();
    if (!text) return;
    var rec = $('wdh').value;
    var date = addMode === 'heute' ? today() : addMode === 'morgen' ? addDays(today(), 1) : addMode === 'datum' ? ($('datum').value || today()) : '';
    if (rec && !date) date = today();               // Wiederkehrendes braucht einen Starttag
    put({ id: newId(), text: text, date: date, done: false, doneAt: '', created: Date.now(), cat: addCat, rec: rec,
      anchor: date ? parse(date).getDate() : 0, note: '', nextId: '', items: [] });
    $('neu').value = ''; $('anlegen').disabled = true; $('wdh').value = ''; if (breit.matches) { $('neu').focus(); } else { $('neu').blur(); $('neubox').open = false; }
  });

  function checkDay() { if (lastDay && lastDay !== today()) render(); }
  document.addEventListener('visibilitychange', checkDay);
  setInterval(checkDay, 60000);

  try { var f0 = localStorage.getItem(LS_FILTER); if (f0 && CATS.indexOf(f0) >= 0) { filter = f0; pressed('#filter', 'f', f0); setCat(f0); } } catch (e) {}
  try { var v0 = localStorage.getItem(LS_VIEW); if (v0 && ['heute','morgen','woche','naechste','alle'].indexOf(v0) >= 0) { view = v0; pressed('#ansicht', 'v', v0); } } catch (e) {}
  self.Tagwerk = {
    el: el, button: button, newId: newId, today: today, addDays: addDays, dow: dow, nice: nice, pruneGone: pruneGone, soon: soon,
    anmelden: function (g) { gewohnheiten = g; g.zeigen(view, mode); sync(); }
  };
  standText();
  render();
  start();
})();
