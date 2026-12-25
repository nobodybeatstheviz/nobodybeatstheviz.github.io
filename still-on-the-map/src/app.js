(function () {
  'use strict';

  // Still on the Map? -- the 2011 minor league map against 2026.
  //
  // Two flat published sources, joined here on team name + season:
  //   baseball-teams-2011-2026         one row per team per season: place, level, club (parent)
  //   baseball-team-changes-2011-2026  each 2011 farm team matched to 2026: the status color
  // `parent` always comes from the teams source, which uses short club names in both years.
  //
  // The site answers parallel queries with 429, so queries run one at a time, with retries.
  // Everything on screen is counted from the rows; no totals are typed in.

  var TEAMS = 'baseball-teams-2011-2026';
  var CHANGES = 'baseball-team-changes-2011-2026';
  var RETRY_WAITS = [1000, 2000, 4000];
  var REACH = 18;   // px: how close the pointer must be to pick up a dot
  var SVG = 'http://www.w3.org/2000/svg';

  var STATUS = {
    'same name': { key: 'same', label: 'Still here, same name' },
    'new name or club, same area': { key: 'renamed', label: 'Still here, new name or club' },
    'no 2026 affiliate': { key: 'gone', label: 'Gone: no affiliate in 2026' },
    'new area since 2011': { key: 'added', label: 'New area since 2011' }
  };

  // Mark size = level, as in the 2011 original.
  var SIZES = [
    { label: 'Majors', r: 8.5, levels: ['MLB'] },
    { label: 'AAA', r: 7, levels: ['AAA'] },
    { label: 'AA', r: 5.75, levels: ['AA'] },
    { label: 'A', r: 4.5, levels: ['High-A', 'Low-A', 'Single-A', 'Short-Season A'] },
    { label: 'Rookie', r: 3.5, levels: ['Rookie'], only: 2011 }
  ];
  // The climb, top rung first. Low-A was renamed Single-A, so they share a rung.
  var RUNGS = [
    { label: 'Majors', levels: ['MLB'] },
    { label: 'AAA', levels: ['AAA'] },
    { label: 'AA', levels: ['AA'] },
    { label: 'High-A', levels: ['High-A'] },
    { label: 'Low-A (now Single-A)', levels: ['Low-A', 'Single-A'] },
    { label: 'Short-Season A', levels: ['Short-Season A'] },
    { label: 'Rookie', levels: ['Rookie'] }
  ];

  // One dark-enough brand color per club; light ones (Astros, Giants, Pirates) use their second color.
  var CLUB_COLORS = {
    Angels: '#BA0021', Astros: '#002D62', Athletics: '#003831', 'Blue Jays': '#134A8E', Braves: '#CE1141',
    Brewers: '#12284B', Cardinals: '#C41E3A', Cubs: '#0E3386', Diamondbacks: '#A71930', Dodgers: '#005A9C',
    Giants: '#27251F', Guardians: '#00385D', Mariners: '#005C5C', Marlins: '#0077A8', Mets: '#002D72',
    Nationals: '#AB0003', Orioles: '#CF4102', Padres: '#2F241D', Phillies: '#D31145', Pirates: '#27251F',
    Rangers: '#003278', Rays: '#092C5C', 'Red Sox': '#BD3039', Reds: '#C6011F', Rockies: '#333366',
    Royals: '#004687', Tigers: '#0C2340', Twins: '#002B5C', 'White Sox': '#27251F', Yankees: '#0C2340'
  };
  // The rungs every club has in both years, so the two totals compare fairly.
  var CLIMB = ['Low-A (now Single-A)', 'High-A', 'AA', 'AAA', 'Majors'];
  var OPENING_EXAMPLE = 'Yankees';

  var RADIUS = {};
  SIZES.forEach(function (s) { s.levels.forEach(function (l) { RADIUS[l] = s.r; }); });

  var root = document.getElementById('app');
  var map = window.BASEMAP;
  var year = 2011;
  var places = [];
  var climbs = {};      // season -> club -> { miles, rank, of }
  var current = null;
  var club = null;      // the selected club's short name, or null for the whole map
  var els = {};

  // ---- queries: one at a time, retried ------------------------------------------------------

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function query(ds, fields, n) {
    n = n || 0;
    return ds.queryAsync({ fields: fields }).then(function (result) {
      if (!result || !Array.isArray(result.data) || !result.data.length) {
        throw new Error(ds.name + ' returned no rows');
      }
      return result.data;
    }).catch(function (err) {
      if (n >= RETRY_WAITS.length) { throw err; }
      return wait(RETRY_WAITS[n]).then(function () { return query(ds, fields, n + 1); });
    });
  }

  function find(list, name) {
    var hit = (list || []).filter(function (d) { return d.name === name; })[0];
    if (!hit) { throw new Error('data source "' + name + '" is not in this workbook'); }
    return hit;
  }

  function field(name) { return { fieldCaption: name }; }
  function avg(name) { return { fieldCaption: name, function: 'AVG', fieldAlias: name }; }

  function load() {
    return tableau.extensions.workbook.getAllDataSourcesAsync().then(function (list) {
      var teams = find(list, TEAMS), changes = find(list, CHANGES);
      return query(teams, ['season', 'team', 'level', 'parent', 'stadium', 'city', 'state'].map(field)
        .concat([avg('lat'), avg('lon')])).then(function (teamRows) {
        return query(changes, ['status', 'team_2011', 'team_2026'].map(field)).then(function (changeRows) {
          return join(teamRows, changeRows);
        });
      });
    });
  }

  // ---- join: one entry per place, holding its team in each year -------------------------------

  function project(lat, lon) {
    var p = map.projection, rad = Math.PI / 180;
    var rho = Math.sqrt(p.c - 2 * p.n * Math.sin(lat * rad)) / p.n;
    var theta = p.n * (lon - p.lon0) * rad;
    return { x: p.k * rho * Math.sin(theta) + p.tx, y: -p.k * (p.rho0 - rho * Math.cos(theta)) + p.ty };
  }

  function join(teamRows, changeRows) {
    var byTeam = {}, clubs = {}, out = [];
    teamRows.forEach(function (row) {
      var at = project(Number(row.lat), Number(row.lon));
      var team = {
        season: Number(row.season), name: row.team, level: row.level, parent: row.parent,
        stadium: row.stadium, city: row.city, state: row.state, lat: Number(row.lat), lon: Number(row.lon), x: at.x, y: at.y, r: RADIUS[row.level]
      };
      if (!team.r) { throw new Error('unknown level "' + row.level + '"'); }
      byTeam[team.season + '|' + team.name] = team;
      if (team.level === 'MLB') {
        clubs[team.parent] = clubs[team.parent] || { key: 'majors' };
        clubs[team.parent][team.season] = team;
      }
    });

    function lookup(season, name) {
      if (!name) { return null; }
      var team = byTeam[season + '|' + name];
      if (!team) { throw new Error(name + ' (' + season + ') is missing from ' + TEAMS); }
      return team;
    }

    changeRows.forEach(function (row) {
      var status = STATUS[row.status];
      if (!status) { throw new Error('unknown status "' + row.status + '"'); }
      out.push({ key: status.key, 2011: lookup(2011, row.team_2011), 2026: lookup(2026, row.team_2026) });
    });
    Object.keys(clubs).forEach(function (c) { out.push(clubs[c]); });
    [2011, 2026].forEach(function (season) {
      separate(out, season);
      climbs[season] = measure(teamRows.map(function (row) { return byTeam[Number(row.season) + '|' + row.team]; })
        .filter(function (t) { return t.season === season; }));
    });
    return out;
  }

  // Straight-line miles between two parks.
  function miles(a, b) {
    var rad = Math.PI / 180;
    var h = Math.pow(Math.sin((b.lat - a.lat) * rad / 2), 2) +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.pow(Math.sin((b.lon - a.lon) * rad / 2), 2);
    return 7917.5 * Math.asin(Math.sqrt(h));
  }

  // Each club's climb: Low-A to High-A to AA to AAA to the majors, park to park.
  function measure(teams) {
    var steps = CLIMB.map(function (label) { return RUNGS.filter(function (r) { return r.label === label; })[0]; });
    var byClub = {};
    teams.forEach(function (t) { (byClub[t.parent] = byClub[t.parent] || []).push(t); });
    var list = Object.keys(byClub).map(function (name) {
      var path = steps.map(function (step) {
        return byClub[name].filter(function (t) { return step.levels.indexOf(t.level) >= 0; })[0];
      });
      if (path.indexOf(undefined) >= 0) { throw new Error(name + ' is missing a rung'); }
      var total = 0;
      for (var i = 1; i < path.length; i += 1) { total += miles(path[i - 1], path[i]); }
      return { club: name, miles: total };
    }).sort(function (a, b) { return b.miles - a.miles; });
    var out = {};
    list.forEach(function (c, i) { out[c.club] = { miles: c.miles, rank: i + 1, of: list.length }; });
    return out;
  }

  // 2011 locations are only good to a few miles, so round to the nearest 10.
  function climbCell(season) {
    var c = climbs[season][club];
    return add(el('td', 'climb'), el('strong', null, (Math.round(c.miles / 10) * 10).toLocaleString('en-US') + ' miles'),
      el('div', 'story', rankText(c.rank, c.of)));
  }

  function rankText(rank, of) {
    if (rank === 1) { return 'longest of ' + of; }
    if (rank === of) { return 'shortest of ' + of; }
    var tail = rank % 100 > 10 && rank % 100 < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[rank % 10] || 'th';
    return rank + tail + ' longest of ' + of;
  }

  // Teams that share a park would hide each other, so set them side by side.
  function separate(all, season) {
    var groups = {};
    all.forEach(function (p) {
      var t = p[season];
      if (!t) { return; }
      var id = Math.round(t.x) + ',' + Math.round(t.y);
      (groups[id] = groups[id] || []).push(t);
    });
    Object.keys(groups).forEach(function (id) {
      var g = groups[id];
      if (g.length !== 2) { return; }
      var gap = (g[0].r + g[1].r) / 2;
      g[0].x -= gap;
      g[1].x += gap;
    });
  }

  // What a place shows in the chosen year. A gone place stays on the 2026 map as an empty ring.
  function shown(p) {
    return p[year] || (p.key === 'gone' ? p[2011] : null);
  }

  function count(key, season) {
    return places.filter(function (p) { return p[season] && (key ? p.key === key : p.key !== 'majors'); }).length;
  }

  function rookieNote() {
    var rookies = places.filter(function (p) { return p[2011] && p[2011].level === 'Rookie'; });
    var gone = rookies.filter(function (p) { return p.key === 'gone'; }).length;
    return gone ? ', including ' + (gone === rookies.length ? 'all ' + gone : gone + ' of the ' + rookies.length) + ' rookie teams' : '';
  }

  function clubPlaces(season) {
    return places.filter(function (p) { return p[season] && p[season].parent === club; });
  }

  function farm(season) {
    return clubPlaces(season).filter(function (p) { return p.key !== 'majors'; });
  }

  // The same place, with the same club, in 2011 and 2026.
  function kept(p) {
    return Boolean(p[2011] && p[2026] && p[2011].parent === p[2026].parent);
  }

  // ---- DOM (textContent only; no HTML from data) --------------------------------------------

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) { e.className = cls; }
    if (text != null) { e.textContent = text; }
    return e;
  }

  function svg(tag, attrs) {
    var e = document.createElementNS(SVG, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    return e;
  }

  function add(parent) {
    for (var i = 1; i < arguments.length; i += 1) { parent.appendChild(arguments[i]); }
    return parent;
  }

  function message(text, cls) {
    root.textContent = '';
    add(root, el('h1', null, 'Still on the Map?'), el('p', cls, text));
  }

  function swatch(cls, r) {
    var s = svg('svg', { width: 20, height: 20, viewBox: '-10 -10 20 20', 'aria-hidden': 'true' });
    return add(s, svg('circle', { class: 'dot ' + cls, r: r }));
  }

  function build() {
    root.textContent = '';
    var header = el('header');
    add(header, el('h1', null, 'In 2011 I mapped ' + count(null, 2011) + ' minor league teams. ' +
      count('gone', 2011) + ' of those places have no affiliate today.'));

    var toggle = el('div', 'toggle');
    toggle.setAttribute('role', 'group');
    toggle.setAttribute('aria-label', 'Season');
    els.buttons = [2011, 2026].map(function (y) {
      var b = el('button', null, String(y));
      b.type = 'button';
      b.addEventListener('click', function () { setYear(y); });
      toggle.appendChild(b);
      return b;
    });
    els.caption = el('p', 'caption');
    els.caption.setAttribute('aria-live', 'polite');
    add(header, add(el('div', 'controls'), toggle, els.caption));

    var stage = el('div', 'stage');
    els.svg = svg('svg', {
      class: 'map', viewBox: '0 0 ' + map.width + ' ' + map.height, width: map.width, height: map.height,
      tabindex: '0', role: 'application', 'aria-label': 'Map of affiliated teams. Arrow keys step through them, west to east. Enter shows the club. Escape shows every club.'
    });
    add(els.svg, svg('path', { class: 'neighbors', d: map.neighbors }));
    map.states.forEach(function (d) { els.svg.appendChild(svg('path', { class: 'state', d: d })); });
    // Largest first, so a small dot is never buried under a big one.
    places.sort(function (a, b) { return (b[2011] || b[2026]).r - (a[2011] || a[2026]).r; });
    places.forEach(function (p) {
      p.dot = svg('circle');
      els.svg.appendChild(p.dot);
    });
    // Name the biggest places that are gone, so the red dots mean somewhere.
    els.labels = svg('g', { class: 'labels', 'aria-hidden': 'true' });
    places.forEach(function (p) {
      if (p.key !== 'gone' || p[2011].level !== 'AAA') { return; }
      var label = svg('text', { x: (p[2011].x + 4).toFixed(1), y: (p[2011].y + 15).toFixed(1) });
      label.textContent = p[2011].city;
      els.labels.appendChild(label);
    });
    els.svg.appendChild(els.labels);
    els.tip = el('div', 'tip');
    els.tip.setAttribute('role', 'status');
    els.tip.hidden = true;
    add(stage, els.svg, els.tip);
    els.side = el('aside');
    add(root, header, add(el('main'), stage, els.side), footer());

    els.svg.addEventListener('pointermove', onPointer);
    els.svg.addEventListener('pointerdown', onPointer);
    els.svg.addEventListener('click', function () { setClub(current ? shown(current).parent : null); });
    els.svg.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') { point(null); } });
    els.svg.addEventListener('blur', function () { point(null); });
    els.svg.addEventListener('keydown', onKey);
    setYear(year);
  }

  function footer() {
    var f = el('footer');
    add(f,
      el('p', null, '“Gone” = no MLB affiliate; many towns still have independent or summer-league ball. ' +
        '“Still here” = a 2026 park within 30 km. Spring-complex rookie teams are left out.'),
      el('p', null, '2026 teams: MLB (statsapi.mlb.com). 2011 teams: my original Tableau workbook. ' +
        'Outlines: US Census Bureau, Natural Earth.'));
    return f;
  }

  function legendRow(cls, label, n) {
    return add(el('li'), swatch(cls, 6), el('span', 'name', label), el('span', 'n', String(n)));
  }

  function drawSide() {
    var side = els.side, total = count(null, year), gone = count('gone', 2011);
    side.textContent = '';
    add(side, add(el('p', 'total'), el('strong', null, String(total)), el('span', null, ' farm teams in ' + year)));
    var list = el('ul');
    Object.keys(STATUS).forEach(function (s) {
      var key = STATUS[s].key;
      if (key !== 'gone' && count(key, year)) { list.appendChild(legendRow(key, STATUS[s].label, count(key, year))); }
    });
    if (year === 2011) {
      list.appendChild(legendRow('gone', STATUS['no 2026 affiliate'].label, gone));
      side.appendChild(list);
    } else {
      add(side, list, el('p', 'aside-label', 'Not in the ' + total));
      add(side, add(el('ul'), legendRow('gone empty', 'Gone since 2011', gone)));
    }
    add(side, el('h2', null, 'Size = level'));
    var sizes = el('ul', 'sizes');
    SIZES.forEach(function (s) {
      if (s.only && s.only !== year) { return; }
      sizes.appendChild(add(el('li'), swatch(s.label === 'Majors' ? 'majors' : 'sample', s.r), el('span', 'name', s.label)));
    });
    side.appendChild(sizes);
    add(side, el('h2', null, 'The climb'), el('p', null, 'Click any team to see its club’s path to the majors, and how many miles it is.'),
      button('Show the ' + OPENING_EXAMPLE, function () { setClub(OPENING_EXAMPLE); }));
  }

  function button(label, onClick) {
    var b = el('button', 'link', label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  // ---- the club ladder: 2011 beside 2026 ----------------------------------------------------

  // What became of a 2011 place, or where a 2026 one came from.
  function story(p, season) {
    if (p.key === 'majors') { return ''; }
    if (kept(p)) { return 'both years'; }
    if (season === 2011) { return p[2026] ? 'now ' + p[2026].parent : 'gone'; }
    return p[2011] ? 'was ' + p[2011].parent : 'new area';
  }

  function rungCell(rung, season) {
    var cell = el('td');
    clubPlaces(season).forEach(function (p) {
      var t = p[season];
      if (rung.levels.indexOf(t.level) < 0) { return; }
      var dot = swatch('club', t.r);
      add(cell, add(el('div', 'team' + (kept(p) ? ' kept' : '')), dot,
        add(el('div'), el('div', 'name', t.name), el('div', 'story', story(p, season)))));
    });
    if (!cell.firstChild) { cell.className = 'none'; cell.textContent = '–'; }
    return cell;
  }

  function drawLadder() {
    var side = els.side;
    side.textContent = '';
    add(side, add(el('div', 'club-head'), el('strong', null, club),
      button('Show all clubs', function () { setClub(null); })));
    var table = el('table', 'ladder');
    table.setAttribute('aria-label', club + ' ladder to the majors, 2011 beside 2026');
    var years = el('tr');
    [2011, 2026].forEach(function (y) {
      var th = el('th', y === year ? 'now' : null, String(y));
      th.scope = 'col';
      years.appendChild(th);
    });
    var body = el('tbody');
    var climbLabel = el('th', null, 'The climb, Low-A to the majors');
    climbLabel.colSpan = 2;
    climbLabel.scope = 'rowgroup';
    add(body, add(el('tr', 'rung'), climbLabel), add(el('tr'), climbCell(2011), climbCell(2026)));
    RUNGS.forEach(function (rung) {
      var label = el('th', null, rung.label);
      label.colSpan = 2;
      label.scope = 'rowgroup';
      add(body, add(el('tr', 'rung'), label), add(el('tr'), rungCell(rung, 2011), rungCell(rung, 2026)));
    });
    add(side, add(table, add(el('thead'), years), body));
  }

  function clubCaption() {
    var both = farm(2011).filter(kept).length;
    return 'The ' + club + ' had ' + farm(2011).length + ' farm teams in 2011 and ' + farm(2026).length + ' in 2026. ' +
      (both === 0 ? 'No place is' : both === 1 ? 'Only 1 place is' : both + ' places are') + ' in both.';
  }

  function setClub(name) {
    if (name === club) { return; }
    club = name;
    if (club) { root.style.setProperty('--club', CLUB_COLORS[club] || '#1A1A1A'); }
    // Lift the club's dots above the faded ones; put them back in size order afterwards.
    places.filter(function (p) { return !club || clubOf(p); }).forEach(function (p) { els.svg.appendChild(p.dot); });
    draw();
  }

  // Is this place on the selected club's map in the chosen year?
  function clubOf(p) {
    var t = shown(p);
    return Boolean(t && t.parent === club);
  }

  function setYear(y) {
    year = y;
    point(null);
    draw();
  }

  function draw() {
    els.buttons.forEach(function (b) { b.setAttribute('aria-pressed', String(b.textContent === String(year))); });
    places.forEach(function (p) {
      var t = shown(p);
      var at = t || p[2026];
      p.dot.setAttribute('class', 'dot ' + p.key + (t ? '' : ' absent') + (t && !p[year] ? ' empty' : '') +
        (club ? (clubOf(p) ? ' club' : ' faded') : '') + (p === current ? ' on' : ''));
      p.dot.setAttribute('r', at.r);
      p.dot.style.transform = 'translate(' + at.x.toFixed(1) + 'px,' + at.y.toFixed(1) + 'px)';
    });
    els.labels.setAttribute('visibility', club ? 'hidden' : 'visible');
    if (club) {
      els.caption.textContent = clubCaption();
      drawLadder();
      return;
    }
    els.caption.textContent = year === 2011
      ? 'Red dots are the places with no affiliate in 2026' + rookieNote() + '.'
      : count(null, 2011) + ' teams − ' + count('gone', 2011) + ' gone + ' + count('added', 2026) + ' in new areas = ' +
        count(null, 2026) + ' today.';
    drawSide();
  }

  // ---- hover, touch and keyboard ------------------------------------------------------------

  function onPointer(e) {
    var box = els.svg.getBoundingClientRect();
    var x = (e.clientX - box.left) * map.width / box.width;
    var y = (e.clientY - box.top) * map.height / box.height;
    var best = null, bestD = REACH;
    places.forEach(function (p) {
      var t = shown(p);
      if (!t) { return; }
      var d = Math.hypot(t.x - x, t.y - y);
      if (d < bestD) { bestD = d; best = p; }
    });
    point(best);
  }

  function onKey(e) {
    var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (e.key === 'Escape') { setClub(null); }
    if (e.key === 'Enter' && current) { setClub(shown(current).parent); }
    if (!step) { return; }
    e.preventDefault();
    var order = places.filter(shown).sort(function (a, b) { return shown(a).x - shown(b).x; });
    var i = current ? order.indexOf(current) + step : (step > 0 ? 0 : order.length - 1);
    point(order[(i + order.length) % order.length]);
  }

  function teamLine(t) {
    return add(el('div', 'season'), el('span', 'yr', String(t.season)),
      add(el('div'), el('strong', null, t.name),
        el('div', null, t.level === 'MLB' ? 'Majors' : t.level + ', ' + t.parent),
        el('div', null, t.stadium + ', ' + t.city)));
  }

  function point(p) {
    if (p === current) { return; }
    if (current) { current.dot.classList.remove('on'); }
    current = p;
    els.tip.hidden = !p;
    if (!p) { return; }
    p.dot.classList.add('on');
    var t = shown(p), tip = els.tip;
    tip.textContent = '';
    if (p[2011]) { tip.appendChild(teamLine(p[2011])); }
    if (p[2026]) { tip.appendChild(teamLine(p[2026])); }
    if (p.key === 'gone') { tip.appendChild(el('div', 'note', 'No MLB affiliate here in 2026')); }
    if (p.key === 'added') { tip.appendChild(el('div', 'note', 'No affiliate from the 2011 map here')); }
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var left = t.x + 16 + w > map.width ? t.x - 16 - w : t.x + 16;
    tip.style.left = Math.max(0, left) + 'px';
    tip.style.top = Math.max(0, Math.min(map.height - h, t.y - h / 2)) + 'px';
  }

  // ---- start --------------------------------------------------------------------------------

  function boot() {
    if (!window.tableau || !tableau.extensions) { message('Extensions API not loaded', 'error'); return; }
    message('Loading the teams…', 'loading');
    tableau.extensions.initializeAsync().then(load).then(function (joined) {
      places = joined;
      build();
    }).catch(function (err) {
      message('Live query unavailable: ' + ((err && (err.message || err.errorCode)) || String(err)), 'error');
    });
  }

  boot();
})();
