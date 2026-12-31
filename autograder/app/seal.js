// Codes, encryption, fingerprints and the signed time stamp.
const enc = new TextEncoder(), S = crypto.subtle;
const alphabet = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const toBase64 = (b) => { let s = ''; b = new Uint8Array(b); for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); };
export const fromBase64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
export const fingerprint = async (data) => hex(await S.digest('SHA-256', typeof data === 'string' ? enc.encode(data) : data));

export function newCode() {
  let code = '';
  while (code.length < 8) { const [n] = crypto.getRandomValues(new Uint8Array(1)); if (n < 240) code += alphabet[n % 30]; }
  return showCode(code);
}
export const cleanCode = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);
export const showCode = (s) => cleanCode(s).replace(/(.{4})(?=.)/g, '$1-');

async function keys(code) {
  const base = await S.importKey('raw', enc.encode(cleanCode(code)), 'PBKDF2', false, ['deriveBits']);
  const master = await S.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('autograder assignment v1'), iterations: 600000 }, base, 256);
  const mac = await S.importKey('raw', master, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const part = (label) => S.sign('HMAC', mac, enc.encode(label));
  const [id, a, m] = await Promise.all([part('name'), part('lock'), part('check')]);
  return { id: hex(id).slice(0, 24), lock: await S.importKey('raw', a, 'AES-CTR', false, ['encrypt', 'decrypt']), check: await S.importKey('raw', m, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']) };
}
const pipe = async (data, stream) => new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
export async function lock(code, object) {
  const k = await keys(code), iv = crypto.getRandomValues(new Uint8Array(16)); iv.fill(0, 12);
  const body = new Uint8Array(await S.encrypt({ name: 'AES-CTR', counter: iv, length: 32 }, k.lock, await pipe(enc.encode(JSON.stringify(object)), new CompressionStream('gzip'))));
  const front = new Uint8Array(16 + body.length); front.set(iv); front.set(body, 16);
  const tag = new Uint8Array(await S.sign('HMAC', k.check, front)), out = new Uint8Array(front.length + 32); out.set(front); out.set(tag, front.length);
  return { id: k.id, data: out };
}
export async function unlock(code, get) {
  const k = await keys(code), data = await get(k.id);
  if (!data) return null;
  const front = data.subarray(0, -32);
  if (!(await S.verify('HMAC', k.check, data.subarray(-32), front))) return null;
  return JSON.parse(new TextDecoder().decode(await pipe(await S.decrypt({ name: 'AES-CTR', counter: front.subarray(0, 16), length: 32 }, k.lock, front.subarray(16)), new DecompressionStream('gzip'))));
}

// ---- time stamps ----
const signedText = (digest, time) => enc.encode(`autograder-stamp-v1\n${digest}\n${time}`);
export async function getStamp(url, receipt) {
  const digest = await fingerprint(receipt);
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ digest }), signal: AbortSignal.timeout(15000), referrerPolicy: 'no-referrer', credentials: 'omit' });
  if (!r.ok) throw new Error('No stamp');
  const { time, signature } = await r.json();
  if (typeof time !== 'string' || typeof signature !== 'string') throw new Error('No stamp');
  return { digest, time, signature };
}
export async function checkStamp(publicKey, receipt, stamp) {
  try {
    if (!stamp || (await fingerprint(receipt)) !== stamp.digest) return false;
    const key = await S.importKey('jwk', publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return await S.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64(stamp.signature), signedText(stamp.digest, stamp.time));
  } catch { return false; }
}
