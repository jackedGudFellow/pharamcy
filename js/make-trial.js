// make-trial.html: signs trial and licence links with the private key the
// issuer loads from a file. The key is kept only in this browser's storage (if
// "remember" is ticked) and is never sent anywhere. js/licence.js checks the
// links with the matching public key in licence-config.js.
import { LICENCE_KEYS } from './licence-config.js';
import { verifyToken } from './licence-verify.js';

const $ = (s) => document.querySelector(s);
const KEY = 'pharmacy3d.signingKey', HIST = 'pharmacy3d.trialLinks', CONTACT = 'pharmacy3d.trialContact';
const DAY = 864e5;
let signKey = null, kid = '';

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fmt = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function state(text, kind = '') { const el = $('#keyState'); el.textContent = text; el.className = `state ${kind}`; }

async function useKey(jwk, remember) {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d) throw new Error('This is not a Pharmacy 3D signing key.');
  const pub = LICENCE_KEYS.find((k) => k.kid === jwk.kid && k.x === jwk.x && k.y === jwk.y);
  if (!pub) throw new Error('This key does not belong to this app (its public half is not in licence-config.js).');
  signKey = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d, ext: false }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  kid = jwk.kid;
  if (remember) localStorage.setItem(KEY, JSON.stringify(jwk));
  state(`Key ${kid} loaded${remember ? ' and remembered on this browser' : ' for this visit'}.`, 'ok');
  $('#make').disabled = false;
  $('#forget').hidden = !localStorage.getItem(KEY);
}

async function sign(payload) {
  const body = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signKey, new TextEncoder().encode(body)));
  return `${body}.${b64url(sig)}`;
}

function renderHistory() {
  const rows = JSON.parse(localStorage.getItem(HIST) || '[]');
  $('#history tbody').innerHTML = rows.slice().reverse().map((r) => `<tr><td>${esc(r.name || '—')}</td><td>${r.k === 'licence' ? 'Licence' : 'Trial'}</td><td>${esc(fmt(r.iat))}</td><td>${esc(fmt(r.exp))}${r.exp < Date.now() ? ' (ended)' : ''}</td></tr>`).join('') || '<tr><td colspan="4">None yet.</td></tr>';
}

$('#keyFile').addEventListener('change', async (e) => {
  const f = e.target.files?.[0]; if (!f) return;
  try { await useKey(JSON.parse(await f.text()), $('#remember').checked); }
  catch (err) { state(err.message || 'Could not read that file.', 'bad'); }
  e.target.value = '';
});
$('#forget').addEventListener('click', () => {
  localStorage.removeItem(KEY); signKey = null; $('#make').disabled = true; $('#forget').hidden = true;
  state('Key forgotten on this browser.');
});
$('#kind').addEventListener('change', () => { $('#days').value = $('#kind').value === 'licence' ? 365 : 7; });

$('#make').addEventListener('click', async () => {
  const days = Math.round(Number($('#days').value));
  if (!(days >= 1 && days <= 3650)) { alert('Days must be between 1 and 3650.'); return; }
  const contact = $('#contact').value.trim();
  localStorage.setItem(CONTACT, contact);
  const iat = Date.now();
  const payload = { v: 1, k: $('#kind').value, exp: iat + days * DAY, iat, name: $('#name').value.trim().slice(0, 80), contact: contact.slice(0, 120), id: b64url(crypto.getRandomValues(new Uint8Array(6))), kid };
  const token = await sign(payload);
  if (!(await verifyToken(token))) { alert('The link did not pass its own check. Nothing was made.'); return; }
  const link = new URL(`./?key=${token}`, location.href).href;
  $('#link').value = link;
  $('#outInfo').textContent = `${payload.k === 'licence' ? 'Licence' : 'Free trial'} for ${payload.name || 'this client'}: works until ${fmt(payload.exp)}.`;
  $('#outInfo').className = 'state ok';
  const msg = `${payload.name ? payload.name + ': ' : ''}your ${days}-day ${payload.k === 'licence' ? 'licence' : 'free trial'} of Pharmacy 3D. Open this link on the computer or tablet you will use as the till:\n${link}`;
  $('#wa').href = `https://wa.me/?text=${encodeURIComponent(msg)}`;
  $('#out').hidden = false;
  const hist = JSON.parse(localStorage.getItem(HIST) || '[]');
  hist.push({ name: payload.name, k: payload.k, iat, exp: payload.exp, id: payload.id });
  localStorage.setItem(HIST, JSON.stringify(hist.slice(-500)));
  renderHistory();
});
$('#copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('#link').value); $('#copy').textContent = 'Copied'; }
  catch (_) { $('#link').select(); document.execCommand?.('copy'); $('#copy').textContent = 'Copied'; }
  setTimeout(() => { $('#copy').textContent = 'Copy link'; }, 1500);
});

$('#contact').value = localStorage.getItem(CONTACT) || '';
renderHistory();
const saved = localStorage.getItem(KEY);
if (saved) useKey(JSON.parse(saved), false).then(() => state(`Key ${kid} remembered on this browser.`, 'ok')).catch(() => state('The remembered key is no longer valid. Load the key file again.', 'bad'));
if (!crypto?.subtle) state('This page needs a secure (https) address to make links.', 'bad');
