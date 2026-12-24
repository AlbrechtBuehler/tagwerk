/* Gewohnheiten (24.12.2026): eigener Block unter den Aufgaben.
   Abgrenzung zur Wiederkehr: Eine wiederkehrende Aufgabe wird überfällig, eine Gewohnheit nicht. Gezählt wird
   pro Woche (Mo bis So) gegen ein Ziel von 1 bis 7 Tagen; ein verpasster Tag staut sich nicht an.
   Speicher: eigene Datei gewohnheiten.json neben tagwerk-daten.json. So bleibt das Format der Aufgaben gleich,
   und ein Gerät mit alter App-Fassung kann die Gewohnheiten nicht überschreiben.
   log: { 'JJJJ-MM-TT': Zeitpunkt }, positiv = gemacht, negativ = zurückgenommen. Beim Abgleich gewinnt pro Tag
   der jüngere Zeitpunkt, bei Name und Ziel die jüngere Fassung (upd). */
(function () {
  'use strict';

  var T = self.Tagwerk, el = T.el, button = T.button;
  var LS_KEY = 'tagwerk.gewohnheiten', WOCHEN = 5;
  var TAGE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  var root = document.getElementById('gew');
  var habits = new Map(), gone = {};
  var sel = null, delArm = null, neu = false, sichtbar = false, pending = false;

  /* ---------- Speicher ---------- */
  function norm(v) {
    var log = {}, src = v.log && typeof v.log === 'object' ? v.log : {};
    Object.keys(src).sort().forEach(function (d) { if (/^\d{4}-\d\d-\d\d$/.test(d) && typeof src[d] === 'number' && src[d]) log[d] = src[d]; });
    var z = Math.round(v.ziel);
    return { id: String(v.id), name: String(v.name), ziel: z >= 1 && z <= 7 ? z : 7, created: v.created || 0, upd: v.upd || 0, log: log };
  }
  function gueltig(v) { return !!(v && v.id && typeof v.name === 'string'); }
  function stand(list, g) {
    var gg = {}; Object.keys(g).sort().forEach(function (k) { gg[k] = g[k]; });
    return { habits: list.map(norm).sort(function (a, b) { return a.id < b.id ? -1 : 1; }), gone: gg };
  }
  function laden() {
    try {
      var o = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
      (o.habits || []).filter(gueltig).forEach(function (v) { habits.set(String(v.id), norm(v)); });
      gone = o.gone || {};
    } catch (e) {}
  }
  function sichern() { try { localStorage.setItem(LS_KEY, JSON.stringify(stand(Array.from(habits.values()), gone))); } catch (e) {} }
  function geaendert() { sichern(); render(); T.soon(); }

  function mischen(data) {
    var rg = data.gone || {};
    Object.keys(rg).forEach(function (id) { if (!(gone[id] >= rg[id])) gone[id] = rg[id]; });
    (data.habits || []).filter(gueltig).forEach(function (v) {
      var r = norm(v), l = habits.get(r.id);
      if (!l) { habits.set(r.id, r); return; }
      var log = Object.assign({}, l.log);
      Object.keys(r.log).forEach(function (d) { if (!log[d] || Math.abs(r.log[d]) > Math.abs(log[d])) log[d] = r.log[d]; });
      habits.set(r.id, norm(Object.assign({}, r.upd > l.upd ? r : l, { log: log })));
    });
    Object.keys(gone).forEach(function (id) { habits.delete(id); });   // gelöscht ist endgültig, Kennungen werden nie neu vergeben
    gone = T.pruneGone(gone);
    sichern(); render();
  }

  /* ---------- Zählen ---------- */
  function gemacht(h, d) { return h.log[d] > 0; }
  function montag(d) { return T.addDays(d, -T.dow(d)); }
  function woche(h, mo) { var n = 0; for (var i = 0; i < 7; i++) if (gemacht(h, T.addDays(mo, i))) n++; return n; }
  function umschalten(id, d) {
    var h = habits.get(id); if (!h || d > T.today()) return;
    var log = Object.assign({}, h.log);
    log[d] = gemacht(h, d) ? -Date.now() : Date.now();
    habits.set(id, norm(Object.assign({}, h, { log: log })));
    geaendert();
  }
  function aendern(id, was) {
    var h = habits.get(id); if (!h) return;
    habits.set(id, norm(Object.assign({}, h, was, { upd: Date.now() })));
    geaendert();
  }

  /* ---------- Anzeige ---------- */
  function zielWahl(wert) {
    var s = el('select', 'auswahl'); s.setAttribute('aria-label', 'Wie oft pro Woche');
    for (var z = 7; z >= 1; z--) {
      var o = el('option', null, z === 7 ? 'Täglich' : z + '× pro Woche'); o.value = z; o.selected = z === wert; s.appendChild(o);
    }
    return s;
  }
  function formular() {
    var f = el('form', 'gew-neu'); f.autocomplete = 'off';
    var n = el('input', 'eingabe'); n.type = 'text'; n.maxLength = 80; n.placeholder = 'Welche Gewohnheit?'; n.enterKeyHint = 'done';
    n.setAttribute('aria-label', 'Name der neuen Gewohnheit');
    var z = zielWahl(7), los = el('button', 'los', 'Anlegen'); los.type = 'submit'; los.disabled = true;
    n.addEventListener('input', function () { los.disabled = !n.value.trim(); });
    f.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = n.value.trim(); if (!name) return;
      var id = T.newId(), t = Date.now();
      habits.set(id, norm({ id: id, name: name, ziel: +z.value, created: t, upd: t, log: {} }));
      neu = false;
      if (document.activeElement) document.activeElement.blur();
      geaendert();
    });
    var fuss = el('div', 'gew-neu-fuss'); fuss.appendChild(z); fuss.appendChild(los);
    f.appendChild(n); f.appendChild(fuss);
    return f;
  }
  function kalender(h) {                               // letzte Wochen, jeder vergangene Tag lässt sich nachtragen
    var g = el('div', 'gew-kal'), t0 = T.today(), mo = montag(t0);
    TAGE.forEach(function (t) { g.appendChild(el('span', 'gew-wt', t)); });
    g.appendChild(el('span', 'gew-wt', ''));
    for (var w = WOCHEN - 1; w >= 0; w--) {
      var start = T.addDays(mo, -7 * w);
      for (var i = 0; i < 7; i++) (function (d) {
        var an = gemacht(h, d);
        var b = button('gew-tag' + (an ? ' an' : '') + (d === t0 ? ' heute' : ''), String(+d.slice(8)), function () { umschalten(h.id, d); },
          { 'aria-label': T.nice(d), 'aria-pressed': an ? 'true' : 'false' });
        b.disabled = d > t0;
        g.appendChild(b);
      })(T.addDays(start, i));
      g.appendChild(el('span', 'gew-summe', woche(h, start) + '/' + h.ziel));
    }
    return g;
  }
  function panel(h) {
    var p = el('div', 'panel');
    var f = el('input', 'eingabe'); f.type = 'text'; f.value = h.name; f.maxLength = 80; f.setAttribute('aria-label', 'Name ändern');
    f.addEventListener('keydown', function (e) { if (e.key === 'Enter') f.blur(); });
    f.addEventListener('blur', function () { var v = f.value.trim(), c = habits.get(h.id); if (c && v && v !== c.name) aendern(h.id, { name: v }); });
    p.appendChild(f);
    p.appendChild(kalender(h));
    var z = zielWahl(h.ziel);
    z.addEventListener('change', function () { var v = +z.value; z.blur(); aendern(h.id, { ziel: v }); });
    p.appendChild(z);
    var armed = delArm === h.id;
    p.appendChild(button('loeschen', armed ? 'Samt Verlauf löschen?' : 'Löschen', function () {
      if (!armed) { delArm = h.id; render(); return; }
      delArm = sel = null; habits.delete(h.id); gone[h.id] = Date.now(); geaendert();
    }));
    return p;
  }
  function zeile(h) {
    var t0 = T.today(), mo = montag(t0), n = woche(h, mo), an = gemacht(h, t0), auf = sel === h.id;
    var li = el('li', 'zeile gewohnheit' + (an ? ' gemacht' : '') + (auf ? ' offen-sel' : ''));
    var kopf = el('div', 'zeile-kopf');
    var k = button('kreis', '', function () { umschalten(h.id, t0); }, { 'aria-label': 'Heute gemacht: ' + h.name, 'aria-pressed': an ? 'true' : 'false' });
    k.appendChild(document.createElement('i'));
    var txt = button('text', '', function () { sel = auf ? null : h.id; delArm = null; render(); }, { 'aria-expanded': auf ? 'true' : 'false' });
    txt.appendChild(el('span', 't', h.name));
    txt.appendChild(el('span', 'm', n + ' von ' + h.ziel + (n >= h.ziel ? ' · Ziel erreicht' : ' diese Woche')));
    var punkte = el('span', 'gew-woche'); punkte.setAttribute('aria-hidden', 'true');
    for (var i = 0; i < 7; i++) {
      var d = T.addDays(mo, i);
      punkte.appendChild(el('i', (gemacht(h, d) ? 'an' : '') + (d === t0 ? ' heute' : '')));
    }
    kopf.appendChild(k); kopf.appendChild(txt); kopf.appendChild(punkte); li.appendChild(kopf);
    if (auf) li.appendChild(panel(h));
    return li;
  }
  function feldAktiv() {
    var a = document.activeElement;
    return !!(a && /^(INPUT|SELECT)$/.test(a.tagName) && root.contains(a));
  }
  function render() {
    root.hidden = !sichtbar;
    if (!sichtbar) return;
    if (feldAktiv()) { pending = true; return; }       // wie bei den Aufgaben: ein Feld im Fokus wird nicht neu gebaut
    var entwurf = root.querySelector('.gew-neu');      // angefangene Eingabe übersteht ein Neuzeichnen
    pending = false;
    var list = Array.from(habits.values()).sort(function (a, b) { return a.created - b.created; }), t0 = T.today();
    var frag = document.createDocumentFragment(), kopf = el('div', 'tag-kopf'), links = el('div');
    links.appendChild(el('div', 'kat', 'Gewohnheiten'));
    if (list.length) links.appendChild(el('div', 'meta', list.filter(function (h) { return gemacht(h, t0); }).length + ' von ' + list.length + ' heute'));
    kopf.appendChild(links);
    kopf.appendChild(button('neben', neu ? 'Abbrechen' : '+ Neu', function () {
      neu = !neu; render();
      if (neu) root.querySelector('.gew-neu .eingabe').focus();
    }, { 'aria-label': neu ? 'Abbrechen' : 'Neue Gewohnheit' }));
    frag.appendChild(kopf);
    if (neu) frag.appendChild(entwurf || formular());
    if (list.length) {
      var ul = el('ul', 'liste');
      list.forEach(function (h) { ul.appendChild(zeile(h)); });
      frag.appendChild(ul);
    } else if (!neu) frag.appendChild(el('p', 'leer', 'Noch keine Gewohnheit.'));
    root.replaceChildren(frag);
  }
  document.addEventListener('focusout', function () {
    if (pending) setTimeout(function () { if (pending && !feldAktiv()) render(); }, 0);
  });

  laden();
  T.anmelden({
    zeigen: function (view, mode) { sichtbar = mode === 'lokal' && view !== 'morgen' && view !== 'naechste'; render(); },
    mischen: mischen,
    meins: function () { return stand(Array.from(habits.values()), gone); },
    ihres: function (data) { return stand((data.habits || []).filter(gueltig), data.gone || {}); },
    leer: function () { return !habits.size && !Object.keys(gone).length; }
  });
})();
