/* Fish On — fishing companion. Tides: NOAA harmonics via neaps (MIT). Moon/sun: SunCalc (BSD-2). */
(() => {
'use strict';
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem('fo.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('fo.' + k, JSON.stringify(v)); } catch {} }
};
const HOUR = 3600e3, DAY = 864e5;
const fmtT = d => d ? d.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}) : '—';
const fmtTs = d => fmtT(d).replace(/\s?([AP])M$/i, (m, a) => a.toLowerCase());
const fmtD = d => d.toLocaleDateString([], {weekday:'short', month:'short', day:'numeric'});
const ft = v => (Math.round(v * 10) / 10).toFixed(1) + ' ft';
const midnight = d => { const x = new Date(d); x.setHours(0,0,0,0); return x; };
const dur = ms => { const m = Math.max(0, Math.round(ms / 60000)); const h = Math.floor(m / 60); return h ? `${h}h ${m % 60}m` : `${m}m`; };
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2,'0')}:${ss}` : `${m}:${ss}`; };
const safeUrl = u => /^https:\/\//i.test(u || '') ? u : '';

/* ---------- settings & state ---------- */
const DEF_MODELS = { id: 'auto', reg: 'auto' };
const FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3-flash-preview'];
const DEFAULT_SPOTS = [
  {id:'bg', name:'Boca Grande Pass', lat:26.7172, lon:-82.2595},
  {id:'ch', name:'Charlotte Harbor', lat:26.8600, lon:-82.1300},
  {id:'pi', name:'Ponce Inlet', lat:29.0640, lon:-80.9140}
];
const S = Object.assign({key:'', mId:DEF_MODELS.id, mReg:DEF_MODELS.reg, waters:'inshore', night:false}, LS.get('settings', {}));
const saveS = () => LS.set('settings', S);
if ((S.v | 0) < 2) { S.mId = 'auto'; S.mReg = 'auto'; S.v = 2; saveS(); }
let spots = LS.get('spots', null) || DEFAULT_SPOTS.slice();
let loc = LS.get('loc', null);
let env = {place:'', state:'', tideNow:'', waterF:null, waterSrc:'', moon:'', rowId:null};
let lastId = null;

const toast = (msg, ms = 4200) => { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, ms); };

/* ---------- navigation ---------- */
function go(v) {
  $$('.view').forEach(s => s.hidden = s.id !== 'v-' + v);
  $$('nav.tabs button').forEach(b => { if (b.dataset.go === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  LS.set('view', v); window.scrollTo(0, 0);
  if (v === 'today') renderToday();
  if (v === 'log') renderLog();
  if (v === 'id') $('#keyHint').hidden = !!S.key;
  if (v === 'set') renderSettings();
}
document.addEventListener('click', e => {
  const g = e.target.closest('[data-go]'); if (g) { e.preventDefault(); go(g.dataset.go); }
  const c = e.target.closest('[data-close]'); if (c) c.closest('dialog').close();
});

/* ---------- night mode ---------- */
function applyNight() {
  document.documentElement.toggleAttribute('data-night', !!S.night);
  $('meta[name=theme-color]').setAttribute('content', S.night ? '#000000' : '#0e3a47');
  const ch = $('#nightChk'); if (ch) ch.checked = !!S.night;
}
$('#nightBtn').addEventListener('click', () => { S.night = !S.night; saveS(); applyNight(); renderToday(); });
$('#nightChk').addEventListener('change', e => { S.night = e.target.checked; saveS(); applyNight(); });

/* ---------- tide stations ---------- */
let ST = null, stLoading = null;
function loadStations() {
  if (ST) return Promise.resolve(ST);
  return stLoading ||= fetch('stations.json').then(r => r.json()).then(j => ST = j);
}
function hav(a, b, c, d) {
  const R = 6371, r = Math.PI / 180, dA = (c - a) * r, dB = (d - b) * r;
  const x = Math.sin(dA / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(dB / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
function nearStations(lat, lon, n = 6, maxKm = 65) {
  return ST.st.map(r => [r, hav(lat, lon, r[2], r[3])]).filter(x => x[1] <= maxKm).sort((a, b) => a[1] - b[1]).slice(0, n);
}
function buildStation(row) {
  const [id, name, lat, lon, region, tz, cd, msl, mllw, ref, off] = row;
  const flat = ST.refs[ref], hc = [];
  for (let i = 0; i < flat.length; i += 3) hc.push({name: ST.names[flat[i]], amplitude: flat[i + 1], phase: flat[i + 2]});
  const datums = {}; if (msl != null) datums.MSL = msl; if (mllw != null) datums.MLLW = mllw;
  const st = {id: 'noaa/' + id, name, latitude: lat, longitude: lon, timezone: tz, region,
    chart_datum: (msl != null && mllw != null) ? 'MLLW' : '', datums, harmonic_constituents: hc, type: off ? 'subordinate' : 'reference'};
  if (off) st.offsets = {reference: 'noaa/' + ref, height: {type: off[0] ? 'ratio' : 'fixed', high: off[1], low: off[2]}, time: {high: off[3], low: off[4]}};
  return st;
}
function tideData(row, day) {
  const st = Tide.useStation(buildStation(row));
  const start = new Date(day), end = new Date(day.getTime() + DAY);
  const ext = st.getExtremesPrediction({start: new Date(start - 8 * HOUR), end: new Date(end.getTime() + 34 * HOUR), units: 'feet'}).extremes;
  const tl = st.getTimelinePrediction({start, end, timeFidelity: 600, units: 'feet'}).timeline;
  const lvl = t => st.getWaterLevelAtTime({time: t, units: 'feet'}).level;
  return {ext, tl, lvl, mllw: !!st.defaultDatum};
}

/* ---------- moon, sun, solunar ---------- */
function phaseName(p) {
  if (p < .03 || p > .97) return 'New moon'; if (p < .22) return 'Waxing crescent'; if (p < .28) return 'First quarter';
  if (p < .47) return 'Waxing gibbous'; if (p < .53) return 'Full moon'; if (p < .72) return 'Waning gibbous';
  if (p < .78) return 'Last quarter'; return 'Waning crescent';
}
function nextPhase(target, from) {
  let prev = SunCalc.getMoonIllumination(from).phase;
  for (let h = 3; h < 24 * 32; h += 3) {
    const t = new Date(from.getTime() + h * HOUR), p = SunCalc.getMoonIllumination(t).phase;
    const hit = target === 0 ? (p < prev) : (prev < .5 && p >= .5);
    if (hit) return t; prev = p;
  }
  return null;
}
function solunar(day, lat, lon) {
  const t0 = day.getTime(), pts = [];
  for (let m = -10; m <= 24 * 60 + 10; m += 5) { const d = new Date(t0 + m * 60e3); pts.push([d, SunCalc.getMoonPosition(d, lat, lon).altitude]); }
  const periods = [];
  for (let i = 1; i < pts.length - 1; i++) {
    const [d, a] = pts[i], inDay = d >= day && d < new Date(t0 + DAY);
    if (!inDay) continue;
    if (a > pts[i - 1][1] && a >= pts[i + 1][1]) periods.push({k: 'maj', t: d, what: 'Moon overhead'});
    if (a < pts[i - 1][1] && a <= pts[i + 1][1]) periods.push({k: 'maj', t: d, what: 'Moon underfoot'});
  }
  const mt = SunCalc.getMoonTimes(day, lat, lon);
  if (mt.rise) periods.push({k: 'min', t: mt.rise, what: 'Moonrise'});
  if (mt.set) periods.push({k: 'min', t: mt.set, what: 'Moonset'});
  periods.forEach(p => { const w = p.k === 'maj' ? HOUR : HOUR / 2; p.a = new Date(p.t - w); p.b = new Date(p.t.getTime() + w); });
  periods.sort((a, b) => a.t - b.t);
  const sun = SunCalc.getTimes(new Date(t0 + 12 * HOUR), lat, lon);
  const ill = SunCalc.getMoonIllumination(new Date(t0 + 12 * HOUR));
  const p = ill.phase, phaseScore = 1 - Math.min(p, 1 - p, Math.abs(p - .5)) / .25;
  const near = (x, s) => s && Math.abs(x - s) <= HOUR;
  const overlap = periods.some(q => near(q.t, sun.sunrise) || near(q.t, sun.sunset) || (sun.sunrise >= q.a && sun.sunrise <= q.b) || (sun.sunset >= q.a && sun.sunset <= q.b));
  const score = Math.min(4, 1 + Math.round(Math.max(0, phaseScore) * 2) + (overlap ? 1 : 0));
  return {periods, sun, ill, score, mt};
}
function moonSvg(p, frac) {
  const cx = 50, cy = 50, r = 44, rx = r * Math.abs(Math.cos(2 * Math.PI * p));
  let d;
  if (p <= .5) d = `M${cx} ${cy - r}A${r} ${r} 0 0 1 ${cx} ${cy + r}A${rx} ${r} 0 0 ${p < .25 ? 0 : 1} ${cx} ${cy - r}Z`;
  else d = `M${cx} ${cy - r}A${r} ${r} 0 0 0 ${cx} ${cy + r}A${rx} ${r} 0 0 ${p < .75 ? 0 : 1} ${cx} ${cy - r}Z`;
  const dark = S.night ? '#2a0303' : '#24414b', lit = S.night ? '#ff5b4d' : '#f2e6c4';
  return `<circle cx="50" cy="50" r="${r}" style="fill:${dark}"/>${frac > .005 ? `<path d="${d}" style="fill:${lit}"/>` : ''}<circle cx="50" cy="50" r="${r}" fill="none" stroke="currentColor" stroke-opacity=".25"/>`;
}

/* ---------- location ---------- */
function setLoc(l, keepStation) {
  loc = {lat: l.lat, lon: l.lon, name: l.name, src: l.src || 'spot', acc: l.acc || null, rowId: keepStation ? loc?.rowId : null};
  env.place = ''; env.state = ''; env.waterF = null; env.waterSrc = '';
  LS.set('loc', loc);
  renderLocBar();
  renderToday(true);
}
function renderLocBar() {
  if (!loc) return;
  $('#locName').textContent = loc.src === 'gps' ? (env.place ? 'Near ' + env.place : 'My location') : loc.name;
  const ll = `${Math.abs(loc.lat).toFixed(3)}°${loc.lat >= 0 ? 'N' : 'S'} ${Math.abs(loc.lon).toFixed(3)}°${loc.lon >= 0 ? 'E' : 'W'}`;
  $('#locSub').textContent = (loc.src === 'gps' ? 'GPS · ' : 'Saved spot · ') + ll;
}
function useGPS(quiet) {
  if (!navigator.geolocation) { if (!quiet) toast('This phone did not offer GPS. Pick a saved spot instead.'); return; }
  if (!quiet) { $('#locName').textContent = 'Finding you…'; }
  navigator.geolocation.getCurrentPosition(p => {
    setLoc({lat: p.coords.latitude, lon: p.coords.longitude, name: 'My location', src: 'gps', acc: p.coords.accuracy});
  }, e => {
    renderLocBar();
    if (!quiet) toast(e.code === 1 ? 'Location is blocked. Allow it for this app in your phone settings, or pick a saved spot.' : 'Could not get a GPS fix. Try again, or pick a saved spot.', 6000);
  }, {enableHighAccuracy: true, timeout: 20000, maximumAge: 60000});
}
$('#gpsBtn').addEventListener('click', () => useGPS(false));
$('#locBtn').addEventListener('click', openSpots);
function openSpots() {
  const box = $('#spotPick');
  box.innerHTML = `<button type="button" data-gps class="btn-acc"><span>Use my GPS location</span></button>` +
    spots.map((s, i) => `<button type="button" data-i="${i}"><span>${esc(s.name)}</span><small class="hint">${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}</small></button>`).join('') +
    `<p class="hint">Add your own spots in Settings: stand at the spot, then tap Save.</p>`;
  $('#spotDlg').showModal();
}
$('#spotPick').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  $('#spotDlg').close();
  if (b.hasAttribute('data-gps')) return useGPS(false);
  const s = spots[+b.dataset.i]; if (s) setLoc({...s, src: 'spot'});
});

/* ---------- Today ---------- */
let todayBusy = false, wxKey = '';
async function renderToday(fresh) {
  if (!loc || $('#v-today').hidden && !fresh) return;
  if (todayBusy) return; todayBusy = true;
  try {
    await loadStations();
    const now = new Date(), day = midnight(now);
    const sl = solunar(day, loc.lat, loc.lon);
    renderTide(now, day, sl);
    renderFeed(now, day, sl);
    renderMoon(now, sl);
    const k = `${loc.lat.toFixed(2)},${loc.lon.toFixed(2)}`;
    if (fresh || wxKey !== k) { wxKey = k; loadWeather(); }
  } catch (e) { console.error(e); }
  finally { todayBusy = false; }
}

function renderTide(now, day, sl) {
  const near = nearStations(loc.lat, loc.lon);
  const sel = $('#stnSel');
  if (!near.length) {
    $('#tNow').textContent = 'No tides'; $('#tNowSub').textContent = 'No tide station within 40 miles';
    $('#tNext').textContent = '—'; $('#tNextIn').textContent = ''; $('#tNextLab').textContent = 'Next tide';
    $('#tideSvg').innerHTML = ''; sel.innerHTML = ''; sel.parentElement.hidden = true;
    $('#tideTable').innerHTML = '<p class="hint">Lakes and rivers inland have no tides. Feeding times and the moon still apply.</p>';
    $('#tideNote').textContent = ''; env.tideNow = ''; env.rowId = null;
    return;
  }
  sel.parentElement.hidden = false;
  let pick = near.find(x => x[0][0] === loc.rowId) || near[0];
  sel.innerHTML = near.map(([r, km]) => `<option value="${esc(r[0])}"${r === pick[0] ? ' selected' : ''}>${esc(r[1])} · ${(km * 0.621).toFixed(1)} mi</option>`).join('');
  const row = pick[0]; env.rowId = row[0];
  const {ext, tl, lvl, mllw} = tideData(row, day);
  const cur = lvl(now), soon = lvl(new Date(now.getTime() + 10 * 60e3)), rising = soon > cur;
  const next = ext.find(e => e.time > now);
  $('#tNow').textContent = rising ? 'Rising' : 'Falling';
  $('#tNowSub').textContent = ft(cur) + (rising ? ' · incoming' : ' · outgoing');
  if (next) {
    $('#tNextLab').textContent = 'Next ' + (next.high ? 'high' : 'low');
    $('#tNext').textContent = fmtT(next.time);
    $('#tNextIn').textContent = 'in ' + dur(next.time - now) + ' · ' + ft(next.level);
  }
  env.tideNow = `${rising ? 'rising' : 'falling'}, ${ft(cur)}${next ? `, next ${next.high ? 'high' : 'low'} ${fmtT(next.time)}` : ''}`;
  drawTide(tl, ext.filter(e => e.time >= day && e.time < new Date(day.getTime() + DAY)), sl.sun, now, day);
  const tom = new Date(day.getTime() + DAY), tom2 = new Date(day.getTime() + 2 * DAY);
  const col = (t, a, b) => `<div><h3>${t}</h3>${ext.filter(e => e.time >= a && e.time < b).map(e => `<p><span class="${e.high ? 'hl-h' : ''}">${e.high ? 'High' : 'Low'}</span><span>${fmtT(e.time)}</span><span>${ft(e.level)}</span></p>`).join('') || '<p class="hint">—</p>'}</div>`;
  $('#tideTable').innerHTML = `<div class="ttab">${col('Today', day, tom)}${col(fmtD(tom), tom, tom2)}</div>`;
  $('#tideNote').textContent = `Heights ${mllw ? 'above mean lower low water (MLLW)' : 'relative to mean sea level'}. Calculated from NOAA data for ${row[1]}. Wind can push water higher or lower than predicted.`;
}

let tideArgs = null;
function drawTide(tl, ext, sun, now, day) {
  tideArgs = [tl, ext, sun, now, day];
  const svg = $('#tideSvg'), W = Math.max(280, svg.clientWidth || 340), H = 200, top = 30, bot = 42;
  const lv = tl.map(p => p.level).concat(ext.map(e => e.level));
  let mn = Math.min(...lv), mx = Math.max(...lv); if (mx - mn < .3) { const m = (mx + mn) / 2; mn = m - .15; mx = m + .15; }
  const x = t => (t - day) / DAY * W, y = v => top + (1 - (v - mn) / (mx - mn)) * (H - top - bot);
  const ink = S.night ? '#ff5b4d' : '#f4eee3';
  let s = '';
  if (sun.sunrise && sun.sunset) {
    s += `<rect x="0" y="0" width="${x(sun.sunrise).toFixed(1)}" height="${H - bot}" fill="#000" opacity=".18"/>`;
    s += `<rect x="${x(sun.sunset).toFixed(1)}" y="0" width="${(W - x(sun.sunset)).toFixed(1)}" height="${H - bot}" fill="#000" opacity=".18"/>`;
  }
  const line = tl.map((p, i) => `${i ? 'L' : 'M'}${x(p.time).toFixed(1)} ${y(p.level).toFixed(1)}`).join('');
  s += `<path d="${line}L${W} ${H - bot}L0 ${H - bot}Z" fill="${ink}" opacity=".13"/><path d="${line}" fill="none" stroke="${ink}" stroke-width="2.5"/>`;
  for (const e of ext) {
    const ex = x(e.time), ey = y(e.level), anchor = ex < 36 ? 'start' : ex > W - 36 ? 'end' : 'middle';
    const ty = e.high ? ey - 10 : ey + 17;
    s += `<circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="4" fill="${ink}"/>`;
    s += `<text x="${ex.toFixed(1)}" y="${ty.toFixed(1)}" fill="${ink}" font-size="12" font-weight="700" text-anchor="${anchor}">${esc(fmtTs(e.time))} · ${(Math.round(e.level * 10) / 10).toFixed(1)}</text>`;
  }
  const nx = x(now);
  if (nx >= 0 && nx <= W) {
    const nl = tl.reduce((a, p) => Math.abs(p.time - now) < Math.abs(a.time - now) ? p : a, tl[0]);
    s += `<line x1="${nx.toFixed(1)}" x2="${nx.toFixed(1)}" y1="${top - 8}" y2="${H - bot}" stroke="#ff6a3d" stroke-width="2"/><circle cx="${nx.toFixed(1)}" cy="${y(nl.level).toFixed(1)}" r="6" fill="#ff6a3d" stroke="${ink}" stroke-width="2"/>`;
  }
  [['12a', 0], ['6a', 6], ['12p', 12], ['6p', 18]].forEach(([l, h]) => s += `<text x="${(h / 24 * W + 2).toFixed(1)}" y="${H - 3}" fill="${ink}" opacity=".6" font-size="11">${l}</text>`);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = s;
}
const tideRO = new ResizeObserver(() => { if (tideArgs) drawTide(...tideArgs); });
tideRO.observe($('#tideSvg'));
$('#stnSel').addEventListener('change', e => { loc.rowId = e.target.value; LS.set('loc', loc); renderToday(); });

function renderFeed(now, day, sl) {
  const labels = ['', 'Fair', 'Good', 'Very good', 'Excellent'];
  $('#rateTxt').textContent = labels[sl.score] + ' day';
  $('#rateDots').innerHTML = [1, 2, 3, 4].map(i => `<i class="${i <= sl.score ? 'on' : ''}"></i>`).join('');
  const pct = t => Math.max(0, Math.min(100, (t - day) / DAY * 100));
  let h = '';
  if (sl.sun.sunrise) h += `<div class="night" style="left:0;width:${pct(sl.sun.sunrise)}%"></div>`;
  if (sl.sun.sunset) h += `<div class="night" style="left:${pct(sl.sun.sunset)}%;right:0"></div>`;
  sl.periods.forEach(p => h += `<div class="${p.k}" style="left:${pct(p.a)}%;width:${pct(p.b) - pct(p.a)}%" title="${esc(p.what)}"></div>`);
  h += `<div class="nowl" style="left:${pct(now)}%"></div>`;
  $('#dayline').innerHTML = h;
  const rows = sl.periods.map(p => `<li><span><b>${p.k === 'maj' ? 'Major' : 'Minor'}</b> · ${esc(p.what)}</span><span>${fmtT(p.a)}–${fmtT(p.b)}</span></li>`);
  rows.push(`<li><span>Sunrise / sunset</span><span>${fmtT(sl.sun.sunrise)} · ${fmtT(sl.sun.sunset)}</span></li>`);
  $('#feedList').innerHTML = rows.join('');
}

function renderMoon(now, sl) {
  const il = SunCalc.getMoonIllumination(now), name = phaseName(il.phase);
  $('#moonSvg').innerHTML = moonSvg(il.phase, il.fraction);
  const nf = nextPhase(.5, now), nn = nextPhase(0, now);
  env.moon = `${name}, ${Math.round(il.fraction * 100)}% lit`;
  $('#moonTxt').innerHTML = `<strong>${esc(name)}</strong><span class="hint">${Math.round(il.fraction * 100)}% lit</span>
    <div class="hint">Rise ${fmtT(sl.mt.rise)} · Set ${fmtT(sl.mt.set)}</div>
    <div class="hint">Full ${nf ? fmtD(nf) : '—'} · New ${nn ? fmtD(nn) : '—'}</div>`;
}

/* ---------- weather (NWS) & water temp (NOAA) ---------- */
async function loadWeather() {
  const box = $('#wx'), L = loc;
  const cacheKey = 'wx:' + L.lat.toFixed(2) + ',' + L.lon.toFixed(2);
  const cached = LS.get(cacheKey, null);
  if (cached) paintWx(cached, true);
  try {
    const pts = await (await fetch(`https://api.weather.gov/points/${L.lat.toFixed(4)},${L.lon.toFixed(4)}`)).json();
    const pr = pts.properties; if (!pr || !pr.forecast) throw new Error('no forecast');
    const rl = pr.relativeLocation?.properties;
    if (rl) { env.place = `${rl.city}, ${rl.state}`; env.state = rl.state; renderLocBar(); }
    const [f, hr] = await Promise.all([fetch(pr.forecast).then(r => r.json()), fetch(pr.forecastHourly).then(r => r.json()).catch(() => null)]);
    const data = {t: Date.now(), place: env.place, periods: (f.properties?.periods || []).slice(0, 4), hourly: (hr?.properties?.periods || []).slice(0, 1)};
    if (loc !== L) return;
    LS.set(cacheKey, data); paintWx(data, false);
  } catch (e) {
    if (!cached) box.innerHTML = '<p class="hint">No forecast here right now. The National Weather Service covers US land and nearshore points; you may be offshore or offline.</p>';
  }
  loadWaterTemp(L);
}
function paintWx(d, old) {
  if (d.place && !env.place) { env.place = d.place; env.state = d.place.split(', ').pop(); renderLocBar(); }
  const h = d.hourly?.[0], p = d.periods || [];
  const nowP = h || p[0];
  let s = '';
  if (nowP) s += `<div class="wxnow"><strong>${esc(nowP.temperature)}°${esc(nowP.temperatureUnit || 'F')}</strong><span class="wind">Wind ${esc(nowP.windDirection)} ${esc(nowP.windSpeed)}</span></div><p style="margin:4px 0 8px">${esc(nowP.shortForecast)}</p>`;
  s += `<p id="waterLine" class="hint">${env.waterF != null ? waterTxt() : 'Checking water temperature…'}</p>`;
  s += '<ul class="rows">' + p.slice(h ? 0 : 1, 4).map(q => `<li><span><b>${esc(q.name)}</b><br><small class="hint">${esc(q.shortForecast)}</small></span><span style="text-align:right">${esc(q.temperature)}°<br><small class="hint">${esc(q.windDirection)} ${esc(q.windSpeed)}</small></span></li>`).join('') + '</ul>';
  if (old) s += `<p class="hint">Saved forecast from ${fmtT(new Date(d.t))}.</p>`;
  $('#wx').innerHTML = s;
}
const waterTxt = () => `Water ${env.waterF.toFixed(1)}°F at ${env.waterSrc} (NOAA, live)`;
async function loadWaterTemp(L) {
  if (!ST) return;
  const cand = nearStations(L.lat, L.lon, 12, 60).filter(([r]) => !r[10]).slice(0, 4);
  for (const [r] of cand) {
    try {
      const u = `https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?date=latest&station=${encodeURIComponent(r[0])}&product=water_temperature&units=english&time_zone=lst_ldt&format=json&application=fish_on_app`;
      const j = await (await fetch(u)).json();
      const v = parseFloat(j?.data?.[0]?.v);
      if (!isNaN(v)) { if (loc !== L) return; env.waterF = v; env.waterSrc = r[1]; const w = $('#waterLine'); if (w) w.textContent = waterTxt(); return; }
    } catch {}
  }
  const w = $('#waterLine'); if (w) w.textContent = 'No live water temperature station nearby.';
}

/* ---------- Gemini ---------- */
class AIErr extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }
const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const deadModels = new Set(), noThink = new Set();
/* Ask Google which Gemini Flash models this key can use, newest first, so the app keeps working as Google retires old ones. */
async function discoverModels(force) {
  const c = LS.get('models', null);
  if (!force && c && Date.now() - c.t < 3 * DAY && c.list?.length) return c.list;
  try {
    const r = await fetch(API + '?pageSize=1000', {headers: {'x-goog-api-key': S.key}});
    if (r.ok) {
      const j = await r.json();
      const list = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => { const n = m.name.replace(/^models\//, ''), x = n.match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?(-preview)?$/); return x ? {n, v: parseFloat(x[1]), lite: x[2] ? 1 : 0, pre: x[3] ? 1 : 0} : null; })
        .filter(Boolean)
        .sort((a, b) => ((a.v < 3) - (b.v < 3)) || (a.pre - b.pre) || (a.lite - b.lite) || (b.v - a.v))
        .map(x => x.n);
      if (list.length) { LS.set('models', {t: Date.now(), list}); return list; }
    }
  } catch {}
  return c?.list?.length ? c.list : FALLBACK_MODELS;
}
async function modelList(field) {
  const v = (S[field] || 'auto').trim();
  return (!v || v === 'auto') ? discoverModels() : v.split(',').map(x => x.trim()).filter(Boolean);
}
async function gemini(list, parts, {urls = false, json = true, think = 'low'} = {}) {
  if (!S.key) throw new AIErr('nokey');
  let last = null, n404 = 0;
  const live = list.filter(m => !deadModels.has(m));
  for (const m of (live.length ? live : list)) {
    const body = {contents: [{role: 'user', parts}], generationConfig: {temperature: 0.2}};
    if (urls) body.tools = [{url_context: {}}]; else if (json) body.generationConfig.responseMimeType = 'application/json';
    /* Less "thinking" = much faster answers. Older models reject the setting, so retry without it. */
    const useThink = think && /gemini-[3-9]/.test(m) && !noThink.has(m);
    if (useThink) body.generationConfig.thinkingConfig = {thinkingLevel: think};
    const post = b => fetch(`${API}/${encodeURIComponent(m)}:generateContent`, {
      method: 'POST', headers: {'Content-Type': 'application/json', 'x-goog-api-key': S.key}, body: JSON.stringify(b)});
    let r, j;
    try {
      r = await post(body); j = await r.json().catch(() => ({}));
      if (useThink && r.status === 400 && /think/i.test(j.error?.message || '')) {
        noThink.add(m); delete body.generationConfig.thinkingConfig;
        r = await post(body); j = await r.json().catch(() => ({}));
      }
    } catch { throw new AIErr('offline'); }
    if (r.ok) {
      const c = j.candidates?.[0];
      const text = (c?.content?.parts || []).filter(p => !p.thought).map(p => p.text || '').join('');
      if (!text) { last = {status: 200, msg: c?.finishReason || 'empty answer'}; continue; }
      return {text, model: m, urlMeta: c?.urlContextMetadata?.urlMetadata || []};
    }
    const msg = j.error?.message || r.statusText || 'error';
    const reason = JSON.stringify(j.error?.details || '');
    last = {status: r.status, msg};
    if (r.status === 401 || /API_KEY_INVALID|api key not valid|api key expired/i.test(msg + reason)) throw new AIErr('badkey', msg);
    if (r.status === 404) { n404++; deadModels.add(m); }
    if ([400, 403, 404, 429, 500, 503].includes(r.status)) continue;
    throw new AIErr('api', msg);
  }
  if (n404) LS.set('models', null);
  throw new AIErr(last?.status === 429 ? 'quota' : 'api', last?.msg);
}
const parseJSON = t => { try { return JSON.parse(t); } catch {} const m = String(t).match(/\{[\s\S]*\}/); if (m) { try { return JSON.parse(m[0]); } catch {} } return null; };
function aiMsg(e) {
  switch (e.code) {
    case 'nokey': return 'Add your free Gemini key in Settings first.';
    case 'badkey': return 'Google did not accept the key. Re-copy it from aistudio.google.com and paste it in Settings.';
    case 'quota': return "Today's free Gemini limit is used up. It resets at midnight Pacific (3 AM Eastern).";
    case 'offline': return 'No internet connection right now. Tides, moon and your log still work offline.';
    default: return 'Gemini had a problem: ' + (e.message || 'unknown error');
  }
}
function ctx() {
  const d = new Date();
  const waters = {shore: 'from shore, a pier or a bridge', inshore: 'inshore (state waters)', offshore: 'offshore (likely federal waters)'}[S.waters];
  return `Date: ${d.toDateString()}, local time ${fmtT(d)}.
Location: ${loc.name}${env.place ? `, near ${env.place}` : ''} (latitude ${loc.lat.toFixed(3)}, longitude ${loc.lon.toFixed(3)}).
${env.rowId && ST ? `Nearest tide station: ${(ST.st.find(r => r[0] === env.rowId) || [])[1] || ''}.` : 'No tides here (likely freshwater).'}
${env.tideNow ? `Tide: ${env.tideNow}.` : ''}${env.waterF != null ? ` Water temperature: ${env.waterF.toFixed(0)}°F.` : ''}
The angler is fishing ${waters}.`;
}
const ID_SHAPE = `{"is_fish":true,"common_name":"","scientific_name":"","confidence":"high|medium|low","group":"shark|ray|bony fish|other","alternatives":[{"common_name":"","tell_apart":""}],"id_features":[""],"est_length_in":null}`;
const DETAIL_SHAPE = `{"scientific_name":"","bait":[{"bait":"","how":""}],"rig_and_technique":"","best_conditions":"","handling":"","table_fare":""}`;
/* Kept short on purpose: a small answer comes back fastest, so the species shows first. */
function idPrompt() {
  return `Identify the fish in this photo. You are a fisheries biologist.
${ctx()}
Use the location and season to judge which species are plausible here. Sharks and rays look alike in photos: give the most likely species and the look-alikes. If no fish is visible, set is_fish false and say what you see in common_name.
Reply with JSON in exactly this shape:
${ID_SHAPE}
Keep it short: id_features at most 3 brief items (for sharks, the features to check, such as snout shape, first dorsal position, interdorsal ridge, fin tips); alternatives at most 2. est_length_in: estimate from the photo or null.`;
}
function detailPrompt(sp, sci) {
  return `You are a veteran fishing guide. The angler caught: ${sp}${sci ? ` (${sci})` : ''}.
${ctx()}
Reply with JSON in exactly this shape:
${DETAIL_SHAPE}
Rules: short plain strings. bait: the 3 to 5 best baits for this species here and this time of year, with how to rig or present each. rig_and_technique: one or two sentences. best_conditions: tide, time of day and water temperature this species prefers here. handling: how to handle and release it so it survives (for sharks: keep it in the water when you can, never lift by the tail or gills, cut the leader close if the hook is deep, revive facing into the current).`;
}
const FWC = 'https://myfwc.com/fishing/saltwater/recreational/';
const FWC_MAP = [[/goliath|itajara/, 'goliath'], [/shark|hammerhead|carcharhinus|sphyrna|ginglymostoma|galeocerdo|negaprion|rhizoprionodon/, 'sharks'], [/snook|centropomus/, 'snook'], [/red ?drum|redfish|sciaenops/, 'red-drum'], [/black drum|pogonias/, 'black-drum'], [/sea ?trout|speckled trout|cynoscion nebulosus/, 'spotted-seatrout'], [/weakfish|cynoscion regalis/, 'weakfish'], [/tarpon|megalops/, 'tarpon'], [/grouper|\bgag\b|scamp|\bhind\b|epinephelus|mycteroperca|hyporthodus/, 'groupers'], [/snapper|lutjanus|rhomboplites|ocyurus|pristipomoides/, 'snappers'], [/cobia|rachycentron/, 'cobia'], [/king ?mackerel|kingfish|scomberomorus cavalla/, 'king-mackerel'], [/spanish mackerel|scomberomorus maculatus/, 'spanish-mackerel'], [/pompano|\bpermit\b|trachinotus|alectis/, 'permit'], [/sheepshead|archosargus/, 'sheepshead'], [/flounder|paralichthys/, 'flounder'], [/tripletail|lobotes/, 'tripletail'], [/barracuda|sphyraena/, 'barracuda'], [/bluefish|pomatomus/, 'bluefish'], [/bonefish|albula/, 'bonefish'], [/dolphin|mahi|coryphaena/, 'dolphinfish'], [/wahoo|acanthocybium/, 'wahoo'], [/amberjack|almaco|seriola/, 'amberjack'], [/sea bass|centropristis/, 'black-sea-bass'], [/hogfish|lachnolaimus/, 'hogfish'], [/triggerfish|balistes/, 'triggerfish'], [/tilefish|lopholatilus|caulolatilus/, 'tilefish'], [/porgy|pagrus/, 'red-porgy'], [/mullet|mugil/, 'mullet'], [/lionfish|pterois/, 'lionfish'], [/puffer|sphoeroides/, 'puffer'], [/tuna|marlin|sailfish|swordfish|spearfish|thunnus|istiophorus|xiphias|makaira|kajikia|katsuwonus|euthynnus/, 'billfish-tuna'], [/\bspot\b|croaker|leiostomus|micropogonias/, 'spot-croaker']];
const REEF = new Set(['groupers', 'snappers', 'amberjack', 'black-sea-bass', 'hogfish', 'triggerfish', 'tilefish', 'red-porgy', 'goliath']);
function stateHere() {
  if (env.state) return env.state;
  const row = env.rowId && ST ? ST.st.find(r => r[0] === env.rowId) : null;
  if (row && row[4]) return row[4];
  if (loc.lat > 24.2 && loc.lat < 31 && loc.lon > -87.6 && loc.lon < -79.7) return 'FL';
  if (loc.lat > 37.7 && loc.lat < 41.8 && loc.lon > -88.1 && loc.lon < -84.8) return 'IN';
  return '';
}
/* Official rule pages Gemini reads live for the "Can I keep it?" answer. */
function regSources(sp, sci) {
  const name = `${sp} ${sci || ''}`.toLowerCase(), st = stateHere(), fresh = !env.rowId;
  if (st === 'FL' && fresh) return {agency: 'FWC', urls: ['https://myfwc.com/fishing/freshwater/regulations/general/', 'https://myfwc.com/fishing/freshwater/regulations/special/']};
  if (st === 'FL') {
    const hit = FWC_MAP.find(([re]) => re.test(name)), urls = [FWC + (hit ? hit[1] : 'unregulated') + '/'];
    if (hit && REEF.has(hit[1])) urls.push(FWC + 'gear-rules/');
    if (S.waters === 'offshore') urls.push(FWC + 'federal-waters/');
    return {agency: 'FWC', urls};
  }
  if (st === 'IN') return {agency: 'Indiana DNR', urls: ['https://www.eregulations.com/indiana/fishing/fishing-regulations/']};
  return {agency: '', urls: []};
}
function regPrompt(sp, sci, urls) {
  return `${urls.length ? `Read these official regulation pages and base your answer on what they say:\n${urls.map(u => '- ' + u).join('\n')}\nIf a page cannot be read, say so in "notes" and answer from your own knowledge.` : 'From what you know, give'} the CURRENT recreational fishing regulations for this fish at this place and date.
Species: ${sp}${sci ? ` (${sci})` : ''}.
${ctx()}
Decide whether the angler may legally keep this fish today, here.
Reply with ONLY a JSON object, no other text:
{"verdict":"keep|release|closed|prohibited|check","headline":"","jurisdiction":"","season":"","size_limit":"","bag_limit":"","gear_and_handling":"","permits":"","notes":"","official_url":""}
verdict meanings: keep = legal to keep today if it meets size and bag limits; closed = season is closed today, release it; prohibited = harvest is never allowed, release it immediately (say if it must stay in the water); release = must be released for another reason; check = unclear, angler must verify.
headline: one short plain sentence answering "Can I keep it?". Mention any permit needed (for example Florida's shore-based shark fishing permit), required gear such as circle hooks, and whether a prohibited species must stay in the water. Use "" when something does not apply. official_url: the official rules page, https only.`;
}

/* ---------- Identify ---------- */
const segBtns = $$('#waterSeg button');
const paintSeg = () => segBtns.forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === S.waters)));
segBtns.forEach(b => b.addEventListener('click', () => { S.waters = b.dataset.v; saveS(); paintSeg(); }));
paintSeg();

async function prepImage(file) {
  const bmp = await createImageBitmap(file);
  const mk = (max, q) => {
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);
  };
  const full = mk(1024, .8), thumb = mk(360, .72);
  bmp.close?.();
  return {full, thumb, b64: full.split(',')[1]};
}
let idRun = 0, reloaded = false;
async function identify(file, typed) {
  if (!loc) return toast('Pick a spot or use GPS first.');
  if (!S.key) { $('#keyHint').hidden = false; toast(aiMsg({code: 'nokey'})); return; }
  const run = ++idRun, out = $('#idOut');
  let img = null;
  if (file) {
    try { img = await prepImage(file); } catch { return toast('Could not read that photo. Try another.'); }
  }
  const st = {img, typed, t0: Date.now(), id: null, idErr: null, det: null, detErr: null, reg: null, regErr: null, regLive: false, src: null};
  lastId = st;
  const paint = () => { if (run === idRun) { out.innerHTML = idHtml(st); tickEl(); } };
  paint();
  out.scrollIntoView({behavior: 'smooth', block: 'start'});
  if (typed) st.id = {is_fish: true, common_name: typed, group: /shark/i.test(typed) ? 'shark' : ''};
  else {
    try {
      const r = await gemini(await modelList('mId'), [{text: idPrompt()}, {inline_data: {mime_type: 'image/jpeg', data: img.b64}}], {json: true});
      st.id = parseJSON(r.text) || {is_fish: false, common_name: 'Could not read the answer. Try again.'};
    } catch (e) { st.idErr = aiMsg(e); paint(); return; }
  }
  paint();
  if (st.id.is_fish === false) return;
  const sp = st.id.common_name, sci = st.id.scientific_name;
  const details = (async () => {
    try {
      const r = await gemini(await modelList('mId'), [{text: detailPrompt(sp, sci)}], {json: true});
      st.det = parseJSON(r.text) || {};
      if (!st.id.scientific_name && st.det.scientific_name) st.id.scientific_name = st.det.scientific_name;
    } catch (e) { st.detErr = aiMsg(e); }
    paint();
  })();
  const rules = (async () => {
    const src = regSources(sp, sci); st.src = src;
    try {
      if (!src.urls.length) throw new AIErr('nourls');
      const r = await gemini(await modelList('mReg'), [{text: regPrompt(sp, sci, src.urls)}], {urls: true});
      st.reg = parseJSON(r.text);
      st.regLive = (r.urlMeta || []).some(u => /SUCCESS/.test(u.urlRetrievalStatus || ''));
      if (!st.reg) throw new AIErr('api', 'unreadable');
    } catch (e) {
      if (e.code === 'badkey' || e.code === 'offline') { st.regErr = aiMsg(e); paint(); return; }
      try {
        const r = await gemini(await modelList('mId'), [{text: regPrompt(sp, sci, [])}], {json: true});
        st.reg = parseJSON(r.text); st.regLive = false;
        if (!st.reg) throw new AIErr('api');
      } catch (e2) { st.regErr = aiMsg(e2.code === 'api' && e.code !== 'nourls' ? e : e2); }
    }
    paint();
  })();
  await Promise.all([details, rules]);
}
/* Seconds counter on each spinner, so a slow connection doesn't look frozen. */
function tickEl() { if (lastId) $$('#idOut .el').forEach(e => e.textContent = Math.round((Date.now() - lastId.t0) / 1000) + 's'); }
setInterval(tickEl, 1000);
function idHtml(st) {
  const spin = t => `<p><span class="spin"></span>${t} <span class="el hint"></span></p>`;
  let h = st.img ? `<img class="shot" src="${st.img.full}" alt="Your catch">` : '';
  if (st.idErr) return h + `<article class="card"><p>${esc(st.idErr)}</p></article>`;
  if (!st.id) return h + `<article class="card">${spin('Identifying your fish…')}</article>`;
  const d = st.id;
  if (d.is_fish === false) return h + `<article class="card"><strong>No fish found</strong><p>${esc(d.common_name)}</p><p class="hint">Try a side-on photo of the whole fish, in good light.</p></article>`;
  const conf = {high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence'}[d.confidence] || '';
  h += `<article class="card sp"><h2>${st.typed ? 'Species' : 'Best match'}</h2><strong>${esc(d.common_name)}</strong>${d.scientific_name ? `<em>${esc(d.scientific_name)}</em>` : ''}<div>${conf ? `<span class="chip">${conf}</span>` : ''}${d.group ? `<span class="chip">${esc(d.group)}</span>` : ''}${d.est_length_in ? `<span class="chip">About ${esc(d.est_length_in)} in</span>` : ''}</div>`;
  if (Array.isArray(d.id_features) && d.id_features.filter(Boolean).length) h += `<ul class="plain">${d.id_features.filter(Boolean).map(f => `<li>${esc(f)}</li>`).join('')}</ul>`;
  if (Array.isArray(d.alternatives) && d.alternatives.length) h += `<p class="hint" style="margin-top:10px"><b>Could also be:</b> ${d.alternatives.map(a => `${esc(a.common_name)}${a.tell_apart ? ` (${esc(a.tell_apart)})` : ''}`).join('; ')}</p>`;
  h += `</article>`;
  if (st.regErr) h += `<article class="card verdict v-check"><div class="vh">Couldn't check the rules</div><p>${esc(st.regErr)}</p>${offLinks()}</article>`;
  else if (!st.reg) h += `<article class="card verdict v-check"><h2>Can I keep it?</h2>${spin('Reading the official rules…')}</article>`;
  else {
    const r = st.reg, v = ['keep', 'release', 'closed', 'prohibited'].includes(r.verdict) ? r.verdict : 'check';
    const title = {keep: 'Legal to keep', release: 'Release it', closed: 'Season closed: release it', prohibited: 'Prohibited: release it', check: 'Check the rules'}[v];
    const kv = [['Size', r.size_limit], ['Bag limit', r.bag_limit], ['Season', r.season], ['Permits', r.permits], ['Gear and handling', r.gear_and_handling], ['Notes', r.notes], ['Rules from', r.jurisdiction]].filter(x => x[1]);
    h += `<article class="card verdict v-${v}"><h2>Can I keep it?</h2><div class="vh">${title}</div>${r.headline ? `<p style="margin:0">${esc(r.headline)}</p>` : ''}
      <dl class="kv">${kv.map(([k, val]) => `<dt>${k}</dt><dd>${esc(val)}</dd>`).join('')}</dl>
      ${st.regLive ? `<p class="hint"><b>Checked live</b> against the official ${esc(st.src?.agency || '')} rules page.</p>` : '<p class="hint"><b>Not checked live.</b> This answer is from Gemini\'s own knowledge, which may be out of date. Confirm on the official page before keeping.</p>'}
      ${srcHtml(st.src, r.official_url)}
      <p class="hint">AI can be wrong and rules change. Confirm before you keep a fish.</p></article>`;
  }
  const t = st.det || {};
  const bait = Array.isArray(t.bait) ? t.bait.filter(b => b && b.bait) : [];
  if (!st.det && !st.detErr) h += `<article class="card"><h2>Bait and handling</h2>${spin('Getting bait and release tips…')}</article>`;
  else if (st.detErr) h += `<article class="card"><h2>Bait and handling</h2><p class="hint">${esc(st.detErr)}</p></article>`;
  if (bait.length || t.rig_and_technique) h += `<article class="card"><h2>Bait and technique</h2><ul class="rows">${bait.map(b => `<li><span><b>${esc(b.bait)}</b><br><small class="hint">${esc(b.how)}</small></span></li>`).join('')}</ul>${t.rig_and_technique ? `<p>${esc(t.rig_and_technique)}</p>` : ''}${t.best_conditions ? `<p class="hint"><b>Best conditions:</b> ${esc(t.best_conditions)}</p>` : ''}</article>`;
  if (t.handling || t.table_fare) h += `<article class="card"><h2>Handling and release</h2>${t.handling ? `<p>${esc(t.handling)}</p>` : ''}${t.table_fare ? `<p class="hint"><b>On the table:</b> ${esc(t.table_fare)}</p>` : ''}</article>`;
  h += `<button class="big btn-acc" id="logThis" type="button">Log this catch</button>`;
  return h;
}
function offLinks() {
  return `<p class="src">Official rules: <a href="https://myfwc.com/fishing/saltwater/recreational/" target="_blank" rel="noopener">FWC saltwater</a> <a href="https://myfwc.com/fishing/freshwater/regulations/" target="_blank" rel="noopener">FWC freshwater</a> <a href="https://www.eregulations.com/indiana/fishing/fishing-regulations/" target="_blank" rel="noopener">Indiana</a></p>`;
}
function srcHtml(src, official) {
  const seen = new Set(), links = [];
  for (const u of [...(src?.urls || []), safeUrl(official)]) if (u && !seen.has(u)) { seen.add(u); links.push(u); }
  if (!links.length) return offLinks();
  const label = u => { try { const x = new URL(u); return x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/$/, '').replace(/^.*\//, '/'); } catch { return 'source'; } };
  return `<p class="src"><b>Official rules:</b> ${links.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(label(u))}</a>`).join('')}</p>`;
}
$('#camIn').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) identify(f); });
$('#galIn').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) identify(f); });
$('#typeForm').addEventListener('submit', e => { e.preventDefault(); const t = $('#typeIn').value.trim(); if (t) identify(null, t); });
$('#idOut').addEventListener('click', e => {
  if (!e.target.closest('#logThis') || !lastId?.id) return;
  const d = lastId.id;
  openCatch(null, {species: d.common_name, thumb: lastId.img?.thumb || '', shark: d.group === 'shark' || /shark/i.test(d.common_name || ''), len: d.est_length_in || ''});
});

/* ---------- catch log (IndexedDB) ---------- */
const DB = {
  db: null,
  open() { return this.db ||= new Promise((res, rej) => { const r = indexedDB.open('fishon', 1); r.onupgradeneeded = () => r.result.createObjectStore('catches', {keyPath: 'id'}); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async tx(mode, fn) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('catches', mode), s = t.objectStore('catches'); const q = fn(s); t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); }); },
  all() { return this.tx('readonly', s => s.getAll()).then(a => (a || []).sort((x, y) => y.time - x.time)); },
  put(o) { return this.tx('readwrite', s => s.put(o)); },
  del(id) { return this.tx('readwrite', s => s.delete(id)); }
};
navigator.storage?.persist?.().catch(() => {});

async function renderLog() {
  renderTimer();
  let all = [];
  try { all = await DB.all(); } catch { $('#logList').innerHTML = '<p class="hint">This browser blocked storage, so the log cannot be saved here.</p>'; return; }
  const rel = all.filter(c => c.outcome === 'released').length;
  $('#logStats').textContent = all.length ? `${all.length} catch${all.length === 1 ? '' : 'es'} · ${rel} released` : 'No catches yet. Tight lines.';
  $('#logList').innerHTML = all.map(c => {
    const d = new Date(c.time);
    const bits = [c.len ? c.len + ' in' : '', c.spot].filter(Boolean).join(' · ');
    return `<button class="ent" data-id="${esc(c.id)}">${c.thumb ? `<img src="${c.thumb}" alt="">` : '<span class="ph"></span>'}<span><b>${esc(c.species)}</b><small>${esc(fmtD(d))} ${esc(fmtT(d))}${bits ? ' · ' + esc(bits) : ''}</small><span class="tag">${c.outcome === 'kept' ? 'Kept' : 'Released'}${c.shark && c.fight ? ` · fight ${esc(c.fight)} min` : ''}${c.shark && c.rc ? ` · condition ${esc(c.rc)}` : ''}</span></span></button>`;
  }).join('');
  $('#speciesList').innerHTML = [...new Set(all.map(c => c.species))].map(s => `<option value="${esc(s)}">`).join('');
}
$('#logList').addEventListener('click', async e => {
  const b = e.target.closest('.ent'); if (!b) return;
  const all = await DB.all(); const c = all.find(x => x.id === b.dataset.id); if (c) openCatch(c);
});
$('#newCatch').addEventListener('click', () => openCatch(null, {}));

let editing = null, formThumb = '';
const toLocalInput = t => { const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
function openCatch(c, pre = {}) {
  editing = c;
  const T = LS.get('timer', {});
  const now = Date.now();
  const v = c || {
    species: pre.species || '', time: T.hooked && now - T.hooked < 6 * HOUR ? T.hooked : now, outcome: 'released', len: pre.len || '', wt: '', bait: '',
    water: env.waterF != null ? env.waterF.toFixed(1) : '', spot: loc ? $('#locName').textContent : '', lat: loc?.lat, lon: loc?.lon,
    tide: env.tideNow, moon: env.moon, shark: !!pre.shark || !!(T.hooked && T.released),
    fight: T.hooked && T.landed ? ((T.landed - T.hooked) / 60000).toFixed(1) : '',
    handle: T.landed && T.released ? ((T.released - T.landed) / 60000).toFixed(1) : '',
    air: '', sex: '', hook: '', circle: '', rc: '', tagno: '', notes: '', thumb: pre.thumb || ''
  };
  formThumb = v.thumb || '';
  $('#cTitle').textContent = c ? 'Edit catch' : 'Log a catch';
  $('#cSpecies').value = v.species; $('#cTime').value = toLocalInput(v.time); $('#cOutcome').value = v.outcome;
  $('#cLen').value = v.len; $('#cWt').value = v.wt; $('#cBait').value = v.bait; $('#cWater').value = v.water; $('#cSpot').value = v.spot;
  $('#cShark').checked = !!v.shark; $('#cFight').value = v.fight; $('#cHandle').value = v.handle; $('#cAir').value = v.air;
  $('#cSex').value = v.sex; $('#cHook').value = v.hook; $('#cCircle').value = v.circle; $('#cTagNo').value = v.tagno; $('#cNotes').value = v.notes;
  $$('#cCondR input').forEach(r => r.checked = r.value === String(v.rc));
  $('#cCond').textContent = [v.tide ? 'Tide: ' + v.tide : '', v.moon ? 'Moon: ' + v.moon : ''].filter(Boolean).join(' · ');
  $('#cDel').hidden = !c;
  paintThumb(); paintShark();
  $('#catchDlg').showModal();
  openCatch.cond = {tide: v.tide, moon: v.moon, lat: v.lat, lon: v.lon};
}
const paintThumb = () => { const i = $('#cThumb'); i.hidden = !formThumb; if (formThumb) i.src = formThumb; };
const paintShark = () => { $('#sharkBody').hidden = !$('#cShark').checked; };
$('#cShark').addEventListener('change', paintShark);
$('#cPhoto').addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; try { formThumb = (await prepImage(f)).thumb; paintThumb(); } catch { toast('Could not read that photo.'); } });
$('#catchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const sp = $('#cSpecies').value.trim(); if (!sp) { $('#cSpecies').focus(); return; }
  const rc = ($$('#cCondR input').find(r => r.checked) || {}).value || '';
  const t = $('#cTime').value ? new Date($('#cTime').value).getTime() : Date.now();
  const o = Object.assign({}, editing || {}, {
    id: editing?.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 6)), species: sp, time: t, outcome: $('#cOutcome').value,
    len: $('#cLen').value, wt: $('#cWt').value, bait: $('#cBait').value.trim(), water: $('#cWater').value, spot: $('#cSpot').value.trim(),
    shark: $('#cShark').checked, fight: $('#cFight').value, handle: $('#cHandle').value, air: $('#cAir').value, sex: $('#cSex').value,
    hook: $('#cHook').value, circle: $('#cCircle').value, rc, tagno: $('#cTagNo').value.trim(), notes: $('#cNotes').value.trim(), thumb: formThumb
  }, editing ? {} : openCatch.cond);
  try { await DB.put(o); } catch { toast('Could not save. Storage may be full.'); return; }
  if (!editing) { const T = LS.get('timer', {}); if (T.released) LS.set('timer', {}); }
  $('#catchDlg').close(); toast('Catch saved.'); go('log');
});
$('#cDel').addEventListener('click', async () => {
  if (!editing) return;
  if ($('#cDel').dataset.armed !== '1') { $('#cDel').dataset.armed = '1'; $('#cDel').textContent = 'Tap again to delete'; setTimeout(() => { $('#cDel').dataset.armed = ''; $('#cDel').textContent = 'Delete'; }, 3000); return; }
  await DB.del(editing.id); $('#cDel').dataset.armed = ''; $('#cDel').textContent = 'Delete';
  $('#catchDlg').close(); toast('Catch deleted.'); renderLog();
});

/* ---------- fight timer ---------- */
function timerAct(k) {
  const T = LS.get('timer', {}), n = Date.now();
  if (k === 'hook') { LS.set('timer', {hooked: n}); }
  if (k === 'land' && T.hooked && !T.landed) { T.landed = n; LS.set('timer', T); }
  if (k === 'rel' && T.hooked) { if (!T.landed) T.landed = n; T.released = n; LS.set('timer', T); openCatch(null, {shark: true, species: lastId?.id?.common_name || ''}); }
  if (k === 'reset') LS.set('timer', {});
  renderTimer();
}
$('#tHook').addEventListener('click', () => timerAct('hook'));
$('#tLand').addEventListener('click', () => timerAct('land'));
$('#tRel').addEventListener('click', () => timerAct('rel'));
$('#tReset').addEventListener('click', () => timerAct('reset'));
$('#timerbar').addEventListener('click', () => go('log'));
function renderTimer() {
  const T = LS.get('timer', {}), n = Date.now();
  let phase = 'Ready when you are', ms = 0, bar = '';
  if (T.hooked && !T.landed) { phase = 'Fighting'; ms = n - T.hooked; bar = `Fish on: fight ${clock(ms)}`; }
  else if (T.landed && !T.released) { phase = 'Handling'; ms = n - T.landed; bar = `Handling ${clock(ms)}: tap when released`; }
  else if (T.released) { phase = 'Released'; ms = T.released - T.hooked; }
  $('#tPhase').textContent = phase; $('#tClock').textContent = clock(ms);
  $('#tHook').disabled = !!(T.hooked && !T.released);
  $('#tLand').disabled = !(T.hooked && !T.landed);
  $('#tRel').disabled = !(T.hooked && !T.released);
  $('#tSplits').textContent = T.landed ? `Fight ${clock(T.landed - T.hooked)}${T.released ? ` · Handling ${clock(T.released - T.landed)}` : ''}` : '';
  const tb = $('#timerbar'); tb.hidden = !bar || !$('#v-log').hidden; tb.textContent = bar;
}
setInterval(renderTimer, 1000);

/* ---------- export / backup ---------- */
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type})); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const stamp = () => new Date().toISOString().slice(0, 10);
$('#expCsv').addEventListener('click', async () => {
  const all = await DB.all(); if (!all.length) return toast('Nothing to export yet.');
  const cols = [['Date', c => new Date(c.time).toLocaleDateString()], ['Time', c => fmtT(new Date(c.time))], ['Species', c => c.species], ['Outcome', c => c.outcome], ['Length in', c => c.len], ['Weight lb', c => c.wt], ['Spot', c => c.spot], ['Lat', c => c.lat?.toFixed?.(5) ?? ''], ['Lon', c => c.lon?.toFixed?.(5) ?? ''], ['Bait', c => c.bait], ['Water F', c => c.water], ['Tide', c => c.tide], ['Moon', c => c.moon], ['Shark', c => c.shark ? 'yes' : ''], ['Fight min', c => c.fight], ['Handling min', c => c.handle], ['Out of water sec', c => c.air], ['Hook location', c => c.hook], ['Circle hook', c => c.circle], ['Release condition', c => c.rc], ['Sex', c => c.sex], ['Tag', c => c.tagno], ['Notes', c => c.notes]];
  const q = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  download(`fish-on-log-${stamp()}.csv`, [cols.map(c => c[0]).join(','), ...all.map(c => cols.map(([, f]) => q(f(c))).join(','))].join('\n'), 'text/csv');
});
$('#expBak').addEventListener('click', async () => {
  const all = await DB.all();
  download(`fish-on-backup-${stamp()}.json`, JSON.stringify({app: 'fish-on', v: 1, catches: all, spots}), 'application/json');
});
$('#impBak').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text()); if (j.app !== 'fish-on') throw 0;
    for (const c of j.catches || []) if (c && c.id && c.species) await DB.put(c);
    if (Array.isArray(j.spots)) { const have = new Set(spots.map(s => s.name)); j.spots.forEach(s => { if (s && s.name && !have.has(s.name) && isFinite(s.lat) && isFinite(s.lon)) spots.push(s); }); LS.set('spots', spots); }
    toast(`Restored ${(j.catches || []).length} catches.`); renderLog();
  } catch { toast('That file is not a Fish On backup.'); }
});

/* ---------- settings ---------- */
function renderSettings() {
  $('#keyIn').value = S.key; $('#mId').value = S.mId; $('#mReg').value = S.mReg; $('#nightChk').checked = !!S.night;
  $('#keyMsg').textContent = S.key ? 'Key saved on this phone.' : 'No key yet.';
  $('#spotList').innerHTML = spots.map((s, i) => `<li class="spotli"><span>${esc(s.name)}<br><small class="hint">${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}</small></span><button data-del="${i}" aria-label="Delete ${esc(s.name)}">Delete</button></li>`).join('') || '<li class="hint">No saved spots.</li>';
}
$('#keyShow').addEventListener('click', () => { const i = $('#keyIn'); i.type = i.type === 'password' ? 'text' : 'password'; $('#keyShow').textContent = i.type === 'password' ? 'Show' : 'Hide'; });
$('#keySave').addEventListener('click', () => { S.key = $('#keyIn').value.trim(); saveS(); LS.set('models', null); $('#keyMsg').textContent = S.key ? 'Key saved. Tap Test key to check it.' : 'Key removed.'; $('#keyHint').hidden = !!S.key; });
$('#keyTest').addEventListener('click', async () => {
  S.key = $('#keyIn').value.trim(); saveS();
  $('#keyMsg').textContent = 'Testing…';
  try { const list = await discoverModels(true); const r = await gemini(list, [{text: 'Reply with the single word OK.'}], {json: false}); $('#keyMsg').textContent = `Key works. Using Google's ${r.model}. You're set.`; }
  catch (e) { $('#keyMsg').textContent = aiMsg(e); }
});
$('#spotList').addEventListener('click', e => {
  const b = e.target.closest('[data-del]'); if (!b) return;
  spots.splice(+b.dataset.del, 1); LS.set('spots', spots); renderSettings();
});
$('#addSpot').addEventListener('click', () => {
  const name = $('#spotName').value.trim();
  if (!loc) return toast('No location yet. Tap the GPS button first.');
  if (!name) { $('#spotName').focus(); return toast('Give the spot a name first.'); }
  spots.push({id: Date.now().toString(36), name, lat: +loc.lat.toFixed(5), lon: +loc.lon.toFixed(5)});
  LS.set('spots', spots); $('#spotName').value = '';
  if (loc.src === 'gps') { loc.name = name; LS.set('loc', loc); }
  renderSettings(); toast(`Saved "${name}". ${loc.src === 'gps' ? '' : 'Tip: use GPS at the spot for exact coordinates.'}`);
});
$('#mSave').addEventListener('click', () => { S.mId = $('#mId').value.trim() || 'auto'; S.mReg = $('#mReg').value.trim() || 'auto'; saveS(); toast('Models saved.'); });
$('#mReset').addEventListener('click', () => { S.mId = DEF_MODELS.id; S.mReg = DEF_MODELS.reg; saveS(); renderSettings(); toast('Back to defaults.'); });

/* ---------- start ---------- */
applyNight();
if (!loc) loc = {...DEFAULT_SPOTS[0], src: 'spot'};
renderLocBar();
go(LS.get('view', 'today') === 'set' && S.key ? 'today' : (S.key ? LS.get('view', 'today') : 'set'));
navigator.permissions?.query({name: 'geolocation'}).then(p => { if (p.state === 'granted') useGPS(true); }).catch(() => {});
setInterval(() => { if (!$('#v-today').hidden) renderToday(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('#v-today').hidden) renderToday(); });
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadSW = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadSW && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {});
}
})();
