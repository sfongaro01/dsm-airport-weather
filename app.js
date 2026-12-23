{
const LAT = 41.5341, LON = -93.6631, STN = 'KDSM', TZ = 'America/Chicago';
const NWS = 'https://api.weather.gov';
const AWC = 'https://aviationweather.gov/api/data';
const FAA = 'https://nasstatus.faa.gov/api/airport-status-information';
const RADAR = 'https://radar.weather.gov/ridge/standard/KDMX_loop.gif';
const EVERY = 60000;

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => (v === null || v === undefined || Number.isNaN(+v)) ? null : +v;
const cToF = c => c == null ? null : c * 9 / 5 + 32;
const kmhKt = k => k == null ? null : k * 0.539957;
const ktMph = k => k == null ? null : k * 1.150779;
const mToMi = m => m == null ? null : m / 1609.344;
const mmIn = m => m == null ? null : m / 25.4;
const r0 = v => v == null ? '--' : Math.round(v);
const fmtT = (d, o) => new Intl.DateTimeFormat('en-US', Object.assign({timeZone: TZ, hour: 'numeric', minute: '2-digit'}, o || {})).format(d);
const fmtDay = d => new Intl.DateTimeFormat('en-US', {timeZone: TZ, weekday: 'long', month: 'short', day: 'numeric'}).format(d);
const tzAbbr = d => (new Intl.DateTimeFormat('en-US', {timeZone: TZ, timeZoneName: 'short'}).formatToParts(d).find(p => p.type === 'timeZoneName') || {}).value || '';
function ago(d) {
  const m = Math.round((Date.now() - d.getTime()) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.floor(m / 60);
  return h + ' hr ' + (m % 60) + ' min ago';
}
const stamp = (label, d) => d ? label + ' ' + fmtT(d) + ' ' + tzAbbr(d) + ' (' + ago(d) + ')' : label + ' unknown';
const windTxt = (dir, kt, mph) => (dir == null ? '' : dir + ' ') + r0(mph) + ' mph (' + r0(kt) + ' kt)';
const compass = deg => deg == null ? 'Var' : ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'][Math.round(deg / 22.5) % 16];

async function get(url, type) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 20000);
  try {
    const res = await fetch(url, {signal: ac.signal, cache: 'no-store', headers: {Accept: type || 'application/geo+json'}});
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return type === 'text' ? await res.text() : await res.json();
  } finally { clearTimeout(t); }
}
const failMsg = (what, e) => '<p class="err">Couldn\'t load ' + esc(what) + ' just now (' + esc(e && e.message || e) + '). It will try again within a minute.</p>';

// ---------- NWS grid parsing ----------
function dur(s) {
  const m = /P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/.exec(s || '');
  return m ? (+(m[1] || 0) * 24 + +(m[2] || 0) + +(m[3] || 0) / 60) : 1;
}
function series(layer) {
  return ((layer && layer.values) || []).map(v => {
    const [a, b] = v.validTime.split('/');
    const start = new Date(a).getTime(), hrs = Math.max(dur(b), 1);
    return {start, end: start + hrs * 3600000, hrs, value: num(v.value)};
  });
}
const at = (s, t) => s.find(x => t >= x.start && t < x.end);
const perHour = (s, t) => { const x = at(s, t); return x && x.value != null ? x.value / x.hrs : null; };
const level = (s, t) => { const x = at(s, t); return x ? x.value : null; };

// ---------- state ----------
const S = {grid: null, obs: null, metar: null};
let gridUrls = null;

async function points() {
  if (gridUrls) return gridUrls;
  const p = await get(NWS + '/points/' + LAT + ',' + LON);
  gridUrls = {hourly: p.properties.forecastHourly, grid: p.properties.forecastGridData};
  return gridUrls;
}

// ---------- alerts ----------
async function loadAlerts() {
  const box = $('alerts');
  try {
    const j = await get(NWS + '/alerts/active?point=' + LAT + ',' + LON);
    const f = (j.features || []).map(x => x.properties);
    if (!f.length) {
      box.innerHTML = '<div class="okalert"><div class="alert">No active NWS watches, warnings or advisories for the airport. Checked ' + esc(fmtT(new Date())) + '.</div></div>';
      return;
    }
    box.innerHTML = f.map(a => {
      const ends = a.ends || a.expires;
      return '<div class="alert"><h3>' + esc(a.event) + '</h3>' +
        '<p>' + esc(a.headline || '') + '</p>' +
        (ends ? '<p><b>In effect until:</b> ' + esc(fmtDay(new Date(ends)) + ', ' + fmtT(new Date(ends)) + ' ' + tzAbbr(new Date(ends))) + '</p>' : '') +
        '<details><summary>Full text from ' + esc(a.senderName || 'the NWS') + '</summary><pre>' + esc(a.description || '') + (a.instruction ? '\n\n' + esc(a.instruction) : '') + '</pre></details>' +
        '<p class="src" style="color:#fff">Issued ' + esc(fmtT(new Date(a.sent)) + ' ' + tzAbbr(new Date(a.sent))) + '</p></div>';
    }).join('');
  } catch (e) {
    box.innerHTML = '<div class="alert">' + failMsg('NWS warnings', e) + '<p><a style="color:#fff" href="https://www.weather.gov/dmx/" target="_blank" rel="noopener">Check the NWS Des Moines page</a></p></div>';
  }
}

// ---------- observation ----------
async function loadObs() {
  try {
    const j = await get(NWS + '/stations/' + STN + '/observations/latest');
    const p = j.properties, t = new Date(p.timestamp);
    const kt = kmhKt(num(p.windSpeed && p.windSpeed.value)), gk = kmhKt(num(p.windGust && p.windGust.value));
    const o = {
      time: t, raw: p.rawMessage, desc: p.textDescription,
      f: cToF(num(p.temperature.value)), dew: cToF(num(p.dewpoint.value)),
      chill: cToF(num(p.windChill && p.windChill.value)),
      dir: num(p.windDirection && p.windDirection.value), kt, gk,
      vis: mToMi(num(p.visibility && p.visibility.value)),
      ceil: (p.cloudLayers || []).filter(c => /BKN|OVC|VV/.test(c.amount)).map(c => num(c.base && c.base.value))[0],
      pres: num(p.barometricPressure && p.barometricPressure.value)
    };
    S.obs = o;
    $('temp').textContent = r0(o.f) + '°F';
    $('desc').textContent = o.desc || '';
    const cells = [
      ['Wind', o.kt == null ? '--' : windTxt(compass(o.dir), o.kt, ktMph(o.kt))],
      ['Gusts', o.gk == null ? 'None reported' : r0(ktMph(o.gk)) + ' mph (' + r0(o.gk) + ' kt)'],
      ['Feels like', o.chill == null ? r0(o.f) + '°F' : r0(o.chill) + '°F wind chill'],
      ['Visibility', o.vis == null ? '--' : (o.vis >= 10 ? '10+ mi' : o.vis.toFixed(o.vis < 3 ? 2 : 1) + ' mi')],
      ['Cloud ceiling', o.ceil == null ? 'None' : Math.round(o.ceil * 3.28084 / 100) * 100 + ' ft'],
      ['Dew point', r0(o.dew) + '°F']
    ];
    $('nowgrid').innerHTML = cells.map(c => '<div><b>' + esc(c[0]) + '</b><span>' + esc(c[1]) + '</span></div>').join('');
    $('obsSrc').textContent = 'NWS airport observation. ' + stamp('Observed', t) + '.';
  } catch (e) {
    S.obs = null;
    $('obsSrc').innerHTML = failMsg('the airport observation', e);
  }
}

// ---------- grid totals + hourly ----------
async function loadForecast() {
  let urls;
  try { urls = await points(); } catch (e) {
    $('gridSrc').innerHTML = failMsg('the NWS forecast', e); $('hourSrc').innerHTML = ''; return;
  }
  const [g, h] = await Promise.allSettled([get(urls.grid), get(urls.hourly)]);
  let G = null;
  if (g.status === 'fulfilled') {
    const p = g.value.properties;
    G = {snow: series(p.snowfallAmount), ice: series(p.iceAccumulation), gust: series(p.windGust), chill: series(p.windChill), upd: new Date(p.updateTime)};
    S.grid = G;
    const now = new Date(); now.setMinutes(0, 0, 0);
    const h0 = now.getTime();
    const sum = (s, n) => { let t = 0; for (let i = 0; i < n; i++) { const v = perHour(s, h0 + i * 3600000); if (v) t += v; } return t; };
    const max = (s, n) => { let m = null; for (let i = 0; i < n; i++) { const v = level(s, h0 + i * 3600000); if (v != null && (m == null || v > m)) m = v; } return m; };
    const min = (s, n) => { let m = null; for (let i = 0; i < n; i++) { const v = level(s, h0 + i * 3600000); if (v != null && (m == null || v < m)) m = v; } return m; };
    const inch = mm => { const v = mmIn(mm); return v < 0.05 ? '0' : v.toFixed(1); };
    const g48 = max(G.gust, 48), c48 = min(G.chill, 48), i48 = mmIn(sum(G.ice, 48));
    const tiles = [
      ['Snow, next 6 hr', inch(sum(G.snow, 6)) + ' in', '', sum(G.snow, 6) > 25],
      ['Snow, next 12 hr', inch(sum(G.snow, 12)) + ' in', '', sum(G.snow, 12) > 50],
      ['Snow, next 24 hr', inch(sum(G.snow, 24)) + ' in', '', sum(G.snow, 24) > 75],
      ['Snow, next 48 hr', inch(sum(G.snow, 48)) + ' in', '', sum(G.snow, 48) > 75],
      ['Ice, next 48 hr', (i48 < 0.01 ? '0' : i48.toFixed(2)) + ' in', 'freezing rain glaze', i48 >= 0.01],
      ['Top gust, 48 hr', g48 == null ? '--' : r0(g48 * 0.621371) + ' mph', g48 == null ? '' : r0(kmhKt(g48)) + ' kt', g48 != null && g48 >= 56],
      ['Lowest wind chill, 48 hr', c48 == null ? '--' : r0(cToF(c48)) + '°F', '', c48 != null && cToF(c48) <= 0]
    ];
    $('totals').innerHTML = tiles.map(t => '<div class="tile' + (t[3] ? ' hot' : '') + '"><b>' + esc(t[0]) + '</b><span>' + esc(t[1]) + '</span>' + (t[2] ? '<small>' + esc(t[2]) + '</small>' : '') + '</div>').join('');
    $('gridSrc').textContent = 'NWS Des Moines forecast grid for the airport. ' + stamp('Forecast updated', G.upd) + '.';
  } else {
    S.grid = null;
    $('gridSrc').innerHTML = failMsg('the NWS snow, ice and wind forecast', g.reason);
  }
  if (h.status === 'fulfilled') {
    const per = (h.value.properties.periods || []).filter(p => new Date(p.endTime) > new Date()).slice(0, 48);
    S.hourly = per;
    let lastDay = '';
    const rows = per.map(p => {
      const t = new Date(p.startTime), tm = t.getTime(), day = fmtDay(t);
      const mph = num((/(\d+)/.exec(p.windSpeed || '') || [])[1]);
      const gst = G ? level(G.gust, tm) : null;
      const ch = G ? level(G.chill, tm) : null;
      const sn = G ? mmIn(perHour(G.snow, tm)) : null;
      const ic = G ? mmIn(perHour(G.ice, tm)) : null;
      const pop = p.probabilityOfPrecipitation ? p.probabilityOfPrecipitation.value : null;
      let out = '';
      if (day !== lastDay) { out += '<tr class="day"><td colspan="9">' + esc(day) + '</td></tr>'; lastDay = day; }
      return out + '<tr><td>' + esc(fmtT(t, {minute: undefined})) + '</td><td class="wx">' + esc(p.shortForecast) + '</td><td>' + esc(p.temperature) + '°F</td><td>' + (ch == null ? '' : esc(r0(cToF(ch))) + '°F') + '</td><td>' + esc((p.windDirection || '') + ' ' + (mph == null ? '' : mph + ' mph')) + '</td><td class="' + (gst != null && gst >= 56 ? 'gust' : '') + '">' + (gst == null ? '' : esc(r0(gst * 0.621371)) + ' mph') + '</td><td>' + (pop == null ? '' : esc(pop) + '%') + '</td><td class="' + (sn >= 0.05 ? 'snow' : '') + '">' + (sn == null ? '' : sn < 0.05 ? '0' : esc(sn.toFixed(1)) + ' in') + '</td><td class="' + (ic >= 0.01 ? 'ice' : '') + '">' + (ic == null ? '' : ic < 0.01 ? '0' : esc(ic.toFixed(2)) + ' in') + '</td></tr>';
    }).join('');
    $('hourly').tBodies[0].innerHTML = rows;
    $('hourSrc').textContent = 'NWS hourly forecast. ' + stamp('Updated', new Date(h.value.properties.updateTime || h.value.properties.generatedAt)) + '.';
  } else {
    S.hourly = null;
    $('hourSrc').innerHTML = failMsg('the NWS hourly forecast', h.reason);
  }
}

// ---------- METAR / TAF ----------
function parseMetar(raw) {
  const w = /\b(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/.exec(raw) || [];
  const tp = /\s(M?\d{2})\/(M?\d{2})?\s/.exec(' ' + raw + ' ') || [];
  const vs = /\s(M)?(\d+\s\d\/\d|\d\/\d|\d+)SM\b/.exec(' ' + raw) || [];
  const c = s => s == null ? null : (s[0] === 'M' ? -1 : 1) * +s.replace('M', '');
  let vis = null;
  if (vs[2]) vis = vs[2].split(' ').reduce((a, x) => a + (x.includes('/') ? (+x.split('/')[0] / +x.split('/')[1]) : +x), 0);
  return {dir: w[1] === 'VRB' ? null : num(w[1]), kt: num(w[2]), gk: num(w[3]), f: cToF(c(tp[1])), vis};
}
async function nwsMetars() {
  const j = await get(NWS + '/stations/' + STN + '/observations?limit=12');
  return (j.features || []).map(f => f.properties).filter(p => p.rawMessage).sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp)).map(p => ({raw: p.rawMessage, time: new Date(p.timestamp)}));
}
async function nwsTaf() {
  const list = await get(NWS + '/products/types/TAF/locations/DSM');
  const first = (list['@graph'] || [])[0];
  if (!first) throw new Error('no TAF listed');
  const prod = await get(first['@id']);
  return {text: String(prod.productText || '').replace(/^[\s\S]*?(TAF)/, '$1').trim(), time: new Date(prod.issuanceTime)};
}
async function loadAwc() {
  const [m, t] = await Promise.allSettled([get(AWC + '/metar?ids=' + STN + '&format=json&hours=3', 'application/json'), get(AWC + '/taf?ids=' + STN + '&format=json', 'application/json')]);
  const srcs = [];
  let mets = null, mSrc = '';
  if (m.status === 'fulfilled' && m.value.length) {
    mets = m.value.slice().sort((a, b) => (b.obsTime || 0) - (a.obsTime || 0)).map(x => ({raw: x.rawOb, time: x.obsTime ? new Date(x.obsTime * 1000) : new Date(x.reportTime)}));
    mSrc = 'Aviation Weather Center';
  } else {
    try { mets = await nwsMetars(); mSrc = 'National Weather Service'; } catch (e) { mets = null; }
  }
  if (mets && mets.length) {
    S.metar = Object.assign(parseMetar(mets[0].raw), {time: mets[0].time, raw: mets[0].raw, src: mSrc});
    $('metar').innerHTML = '<b>Latest METARs, newest first (from the ' + esc(mSrc) + ')</b><code>' + mets.slice(0, 3).map(x => esc(x.raw)).join('\n') + '</code>';
    srcs.push(stamp('METAR observed', mets[0].time));
  } else {
    S.metar = null;
    $('metar').innerHTML = '<b>METAR</b>' + failMsg('the METAR', 'no source answered');
  }
  let taf = null, tSrc = '';
  if (t.status === 'fulfilled' && t.value.length) {
    taf = {text: String(t.value[0].rawTAF || ''), time: t.value[0].issueTime ? new Date(t.value[0].issueTime) : null}; tSrc = 'Aviation Weather Center';
  } else {
    try { taf = await nwsTaf(); tSrc = 'National Weather Service'; } catch (e) { taf = null; }
  }
  if (taf && taf.text) {
    const txt = taf.text.replace(/\s+/g, ' ').replace(/\s+(FM\d{6}|TEMPO|BECMG|PROB\d{2})/g, '\n  $1').replace(/=\s*$/, '');
    $('taf').innerHTML = '<b>TAF, the airport forecast for pilots (from the ' + esc(tSrc) + ')</b><code>' + esc(txt) + '</code>';
    if (taf.time && !isNaN(taf.time)) srcs.push(stamp('TAF issued', taf.time));
  } else {
    $('taf').innerHTML = '<b>TAF</b><p>The TAF didn\'t load just now.</p><a href="https://aviationweather.gov/data/metar/?id=KDSM&hours=6&decoded=yes&taf=yes" target="_blank" rel="noopener">Open KDSM on the Aviation Weather Center</a>';
  }
  $('awcSrc').textContent = srcs.length ? srcs.join('. ') + '.' : '';
}

// ---------- FAA ----------
async function loadFaa() {
  const box = $('faa');
  try {
    const xml = await get(FAA, 'text');
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const upd = (doc.querySelector('Update_Time') || {}).textContent || '';
    const hits = [...doc.getElementsByTagName('ARPT')].filter(a => a.textContent.trim().toUpperCase() === 'DSM').map(a => a.parentElement);
    if (!hits.length) {
      box.innerHTML = '<div class="faa"><b>No FAA delays, ground stops or closures listed for DSM.</b></div>';
    } else {
      box.innerHTML = hits.map(el => {
        const type = (el.closest('Delay_type') && el.closest('Delay_type').querySelector('Name') || {}).textContent || el.tagName.replace(/_/g, ' ');
        const parts = [...el.querySelectorAll('*')].filter(c => !c.children.length && c.tagName !== 'ARPT' && c.textContent.trim()).map(c => esc(c.tagName.replace(/_/g, ' ')) + ': ' + esc(c.textContent.trim()));
        return '<div class="faa bad"><b>' + esc(type) + '</b><br>' + parts.join('<br>') + '</div>';
      }).join('');
    }
    $('faaSrc').textContent = 'FAA National Airspace System status.' + (upd ? ' FAA update time: ' + upd + '.' : '') + ' Checked ' + fmtT(new Date()) + ' ' + tzAbbr(new Date()) + '.';
  } catch (e) {
    box.innerHTML = '<div class="faa"><p>The FAA doesn\'t let other websites load its live status feed, so it can\'t show inside this page. Check delays, ground stops and closures for DSM on the FAA\'s own page.</p><a href="https://nasstatus.faa.gov/" target="_blank" rel="noopener">Open FAA airport status</a></div>';
    $('faaSrc').textContent = '';
  }
}

// ---------- cross-check ----------
function crossCheck() {
  const o = S.obs, m = S.metar, out = [];
  const add = (cls, txt) => out.push('<li class="' + cls + '">' + esc(txt) + '</li>');
  if (o && m) {
    const dt = Math.round(Math.abs(o.time - m.time) / 60000);
    if (dt <= 2) add('ok', 'Same airport report: the latest observation and the latest METAR' + (m.src ? ' (' + m.src + ')' : '') + ' are both the ' + fmtT(m.time) + ' observation.');
    else add('diff', 'Different report times: the latest observation is from ' + fmtT(o.time) + ' and the latest METAR from ' + fmtT(m.time) + '. Between hourly METARs the airport sensor also sends shorter readings, so the newer one is ' + (m.time > o.time ? 'the METAR' : 'the observation at the top of this page') + '.');
    if (o.f != null && m.f != null) Math.abs(o.f - m.f) >= 2 ? add('diff', 'Temperature differs: observation ' + r0(o.f) + '°F, METAR ' + r0(m.f) + '°F.') : add('ok', 'Temperature agrees: ' + r0(m.f) + '°F.');
    if (o.kt != null && m.kt != null) Math.abs(o.kt - m.kt) >= 5 ? add('diff', 'Wind differs: observation ' + r0(o.kt) + ' kt, METAR ' + m.kt + ' kt.') : add('ok', 'Wind agrees: about ' + m.kt + ' kt' + (m.gk ? ', gusting ' + m.gk + ' kt' : '') + '.');
    if ((o.gk != null) !== (m.gk != null)) add('diff', 'Gusts: ' + (m.gk != null ? 'METAR reports gusts to ' + m.gk + ' kt, the latest observation shows none.' : 'the observation shows gusts to ' + r0(o.gk) + ' kt, METAR shows none.'));
    if (o.vis != null && m.vis != null && Math.abs(Math.min(o.vis, 10) - Math.min(m.vis, 10)) >= 1) add('diff', 'Visibility differs: observation ' + o.vis.toFixed(1) + ' mi, METAR ' + m.vis + ' mi.');
  } else {
    add('na', 'Can\'t compare the two observation feeds right now, because one of them didn\'t load.');
  }
  if (o && S.hourly && S.hourly.length) {
    const p = S.hourly.find(x => new Date(x.startTime) <= o.time && new Date(x.endTime) > o.time) || S.hourly[0];
    if (o.f != null) {
      const d = o.f - p.temperature;
      Math.abs(d) >= 3 ? add('diff', 'Forecast vs actual: NWS forecast ' + p.temperature + '°F for this hour, the airport reads ' + r0(o.f) + '°F (' + (d > 0 ? 'warmer' : 'colder') + ' than forecast).') : add('ok', 'Forecast vs actual: the airport temperature is within a few degrees of the NWS forecast for this hour.');
    }
  }
  $('xcheck').innerHTML = out.join('');
}

// ---------- radar ----------
function loadRadar() { $('radar').src = RADAR + '?t=' + Math.floor(Date.now() / 60000); }

// ---------- loop ----------
let busy = false;
async function run() {
  if (busy) return; busy = true;
  $('refresh').disabled = true;
  loadRadar();
  await Promise.allSettled([loadAlerts(), loadObs(), loadForecast(), loadFaa()]);
  await loadAwc();
  crossCheck();
  const n = new Date();
  $('checked').textContent = 'Last checked ' + fmtT(n, {second: '2-digit'}) + ' ' + tzAbbr(n);
  $('refresh').disabled = false;
  busy = false;
}
$('refresh').addEventListener('click', run);
run();
setInterval(run, EVERY);
document.addEventListener('visibilitychange', () => { if (!document.hidden) run(); });
}
