'use strict';
// Links that come from a page, a chat model or an agent may only lead to the public web, never to this PC,
// the router or anything else on the home network. A name is looked up first, because a public-looking
// name can point at a private address.
const net = require('node:net');
const dns = require('node:dns').promises;

const v4 = (ip) => ip.split('.').map(Number);
/** True for an address that is not on the public internet. */
function privateIp(ip) {
  let a = String(ip || '').toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (net.isIPv6(a)) {
    const m = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
    if (m) a = m[1];
    else if (hex) { const [h, l] = [parseInt(hex[1], 16), parseInt(hex[2], 16)]; a = [h >> 8, h & 255, l >> 8, l & 255].join('.'); }
    else return !/^[23]/.test(a) || /^2001:(?:0?:|db8:)/.test(a) || /^2002:/.test(a);
  }
  if (!net.isIPv4(a)) return true;
  const [x, y, z] = v4(a);
  return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 100 && y >= 64 && y < 128) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y < 32)
    || (x === 192 && (y === 168 || (y === 0 && (z === 0 || z === 2)))) || (x === 198 && (y === 18 || y === 19 || (y === 51 && z === 100))) || (x === 203 && y === 0 && z === 113);
}
/** The link as a URL when it is http(s) and does not name this PC or a private address outright, else null. */
function webUrl(link) {
  let u; try { u = new URL(String(link || '').trim()); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!h || /(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(h)) return null;
  if (net.isIP(h.replace(/^\[|\]$/g, ''))) return privateIp(h) ? null : u;
  return h.includes('.') ? u : null;
}
/** Looks the name up as well: true only when every address it has is on the public internet. */
async function isPublic(link, { lookup = (h) => dns.lookup(h, { all: true }) } = {}) {
  const u = webUrl(link); if (!u) return false;
  const h = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(h)) return true;
  try { const all = await lookup(h); return all.length > 0 && all.every((r) => !privateIp(r.address)); } catch { return false; }
}
module.exports = { privateIp, webUrl, isPublic };
