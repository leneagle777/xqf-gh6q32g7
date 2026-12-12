{
const HKEY = 'video-naar-tekst-history';
const SKEY = 'video-naar-tekst-settings';
const $ = id => document.getElementById(id);
const main = $('main'), drop = $('drop'), fileIn = $('file'), vid = $('vid'), out = $('out');
let file = null, result = null, worker = null, timer = null, started = 0;

// ---------- offline support + keep the model from being cleared ----------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// ---------- settings (phones default to the fast model) ----------
function loadSettings() { try { return JSON.parse(localStorage.getItem(SKEY)) || {}; } catch (e) { return {}; } }
{
  const s = loadSettings();
  const phone = matchMedia('(pointer:coarse)').matches && Math.min(screen.width, screen.height) < 700;
  $('model').value = s.model || (phone ? 'onnx-community/whisper-base' : 'onnx-community/whisper-small');
  if (s.lang != null) $('lang').value = s.lang;
}
function saveSettings() { try { localStorage.setItem(SKEY, JSON.stringify({ model: $('model').value, lang: $('lang').value })); } catch (e) {} }
$('model').onchange = saveSettings;
$('lang').onchange = saveSettings;

// ---------- worker ----------
function getWorker() {
  if (!worker) {
    worker = new Worker('worker.js', { type: 'module' });
    worker.onmessage = onWorker;
    worker.onerror = e => { fail('De transcriptie-module kon niet starten. ' + (e.message || '')); worker = null; };
  }
  return worker;
}

// ---------- helpers ----------
const mb = n => (n / 1048576).toFixed(0) + ' MB';
const tc = s => { if (s == null || isNaN(s)) return '…'; s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.add('on'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('on'), 1600); }
function status(text, pct, err) {
  $('status').classList.add('on');
  const m = $('msg'); m.textContent = text; m.classList.toggle('err', !!err);
  const bar = $('bar'), fill = $('fill');
  bar.hidden = !!err;
  if (pct == null) { bar.classList.add('busy'); fill.style.width = ''; }
  else { bar.classList.remove('busy'); fill.style.width = pct + '%'; }
}
function stopTimer() { clearInterval(timer); timer = null; }
function fail(text) { stopTimer(); status(text, null, true); $('go').disabled = false; }

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch (e) { out.focus(); out.select(); document.execCommand('copy'); }
  toast('Gekopieerd');
}

// ---------- file selection ----------
function pick(f) {
  if (!f) return;
  file = f;
  main.classList.add('has-file');
  $('side').hidden = false;
  $('player').hidden = false;
  drop.querySelector('strong').textContent = 'Andere video kiezen';
  $('fname').textContent = ' · ' + f.name;
  if (vid.src) URL.revokeObjectURL(vid.src);
  vid.src = URL.createObjectURL(f);
  $('shots').innerHTML = '';
  $('result').classList.remove('on');
  $('status').classList.remove('on');
}
drop.onclick = () => fileIn.click();
drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileIn.click(); } };
fileIn.onchange = () => { pick(fileIn.files[0]); fileIn.value = ''; };
['dragenter', 'dragover'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => document.addEventListener(t, e => { e.preventDefault(); if (t === 'drop' || !e.relatedTarget) drop.classList.remove('over'); }));
document.addEventListener('drop', e => pick(e.dataTransfer.files[0]));

// A video shared to the app from the gallery arrives via the service worker.
if (new URLSearchParams(location.search).has('shared')) {
  history.replaceState(null, '', location.pathname);
  caches.open('vnt-share').then(async c => {
    const r = await c.match('shared');
    if (!r) return;
    const blob = await r.blob();
    const name = decodeURIComponent(r.headers.get('x-name') || 'gedeelde video');
    await c.delete('shared');
    pick(new File([blob], name, { type: blob.type }));
  }).catch(() => {});
}

// ---------- audio decoding (16 kHz mono, as Whisper wants) ----------
async function decode(f) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ac = new AC({ sampleRate: 16000 });
  try {
    const ab = await ac.decodeAudioData(await f.arrayBuffer());
    const a = ab.getChannelData(0);
    if (ab.numberOfChannels < 2) return new Float32Array(a);
    const b = ab.getChannelData(1), m = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) m[i] = (a[i] + b[i]) / 2;
    return m;
  } finally { ac.close(); }
}

// ---------- transcribe ----------
$('go').onclick = async () => {
  if (!file) return;
  $('go').disabled = true;
  status('Geluid uit de video halen…');
  let audio;
  try { audio = await decode(file); }
  catch (e) { return fail('Kon het geluid niet uit dit bestand halen. Probeer een mp4-bestand.'); }
  if (!audio.length) return fail('Deze video lijkt geen geluid te hebben.');
  started = Date.now();
  getWorker().postMessage({ audio, model: $('model').value, lang: $('lang').value }, [audio.buffer]);
};

function onWorker({ data: d }) {
  if (d.type === 'loading') status('Spraakmodel laden…');
  else if (d.type === 'dl') status('Spraakmodel downloaden (alleen de eerste keer): ' + mb(d.loaded) + ' van ' + mb(d.total), Math.round(d.loaded / d.total * 100));
  else if (d.type === 'working') {
    started = Date.now();
    const how = d.gpu ? 'met je videokaart' : 'met je processor, dit kan even duren';
    const tick = () => status('Bezig met uitschrijven (' + how + ')… ' + tc((Date.now() - started) / 1000));
    tick(); stopTimer(); timer = setInterval(tick, 1000);
  }
  else if (d.type === 'done') {
    stopTimer();
    result = { text: d.text.trim(), chunks: d.chunks };
    show();
    status('Klaar in ' + tc((Date.now() - started) / 1000) + '.', 100);
    $('go').disabled = false;
    save();
  }
  else if (d.type === 'error') {
    const offline = !navigator.onLine ? ' Je bent offline; de eerste keer is internet nodig om het model te downloaden.' : '';
    fail('Er ging iets mis: ' + d.message + offline);
    worker.terminate(); worker = null;
  }
}

function render(r) {
  if ($('stamps').checked && r.chunks && r.chunks.length)
    return r.chunks.map(c => '[' + tc(c.timestamp[0]) + '] ' + c.text.trim()).join('\n');
  return r.text;
}
function show() {
  out.value = render(result);
  $('result').classList.add('on');
  $('count').textContent = result.text.split(/\s+/).filter(Boolean).length + ' woorden';
  fit();
}
function fit() { if (out.classList.contains('open')) { out.style.height = 'auto'; out.style.height = out.scrollHeight + 4 + 'px'; } else out.style.height = ''; }
$('stamps').onchange = () => result && show();
$('toggle').onclick = () => {
  const open = out.classList.toggle('open');
  $('toggle').textContent = open ? 'Inklappen' : 'Alles tonen';
  fit();
};
$('copy').onclick = () => copyText(out.value);

// ---------- screenshots ----------
$('snap').onclick = () => {
  if (!vid.videoWidth) return toast('Video is nog niet geladen');
  const c = document.createElement('canvas');
  c.width = vid.videoWidth; c.height = vid.videoHeight;
  c.getContext('2d').drawImage(vid, 0, 0);
  const t = vid.currentTime;
  c.toBlob(blob => {
    const url = URL.createObjectURL(blob);
    const fig = document.createElement('figure');
    fig.innerHTML = '<img alt=""><figcaption><span></span><button data-a="copy">Kopieer</button><button data-a="save">Opslaan</button></figcaption>';
    fig.querySelector('img').src = url;
    fig.querySelector('span').textContent = tc(t);
    fig.onclick = async e => {
      const a = e.target.dataset.a;
      if (a === 'copy') {
        try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('Screenshot gekopieerd'); }
        catch (err) { toast('Kopiëren lukt hier niet, gebruik Opslaan'); }
      } else if (a === 'save') {
        const l = document.createElement('a');
        l.href = url; l.download = (file ? file.name.replace(/\.[^.]+$/, '') : 'screenshot') + '-' + tc(t).replace(':', 'm') + 's.png';
        l.click();
      }
    };
    $('shots').prepend(fig);
  }, 'image/png');
};

// ---------- history (kept on this device only) ----------
function loadHist() { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch (e) { return []; } }
function save() {
  const h = loadHist();
  h.unshift({ name: file ? file.name : 'video', at: new Date().toLocaleString('nl-NL'), text: result.text, chunks: result.chunks });
  try { localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 20))); } catch (e) {}
  drawHist();
}
function drawHist() {
  const h = loadHist(), ul = $('hist');
  $('histbox').hidden = !h.length;
  ul.innerHTML = '';
  h.forEach(it => {
    const li = document.createElement('li');
    const s = document.createElement('span');
    s.textContent = it.at + ' · ' + it.name;
    const b1 = document.createElement('button'); b1.textContent = 'Openen';
    const b2 = document.createElement('button'); b2.textContent = 'Kopieer';
    b1.onclick = () => { result = { text: it.text, chunks: it.chunks }; $('side').hidden = false; show(); out.scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    b2.onclick = () => copyText(it.text);
    li.append(s, b1, b2);
    ul.append(li);
  });
}
$('clear').onclick = () => { try { localStorage.removeItem(HKEY); } catch (e) {} drawHist(); toast('Geschiedenis gewist'); };
drawHist();
if (loadHist().length) $('side').hidden = false;
}
