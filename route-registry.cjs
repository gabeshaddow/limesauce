// Versioned route/task alias contract for the primary-destination redesign
// (docs/redesign/PLAN.md, slice 2). This module is the registry-level
// enforcement point:
//
//   * Every legacy rail destination (the 18 old rail ids) and the hidden
//     aliases (xport, mission) resolve to one of the primary destinations:
//     Home, Create, Figgsfield, Music, Tools, Library, YouTube, Projects,
//     Control. Figgsfield owns the studio view (the OpenHiggsfield composer);
//     the studio/higgsfield/creative-studio aliases resolve to it. Music and
//     Tools became destinations of their own in the 2026-12-18 ship pass; the
//     old Create links (create?tab=music, create?tab=tools) land on them.
//   * At most railMax primary destinations (nine today) and at most ONE level of
//     section selector per destination. Sections are flat strings; a section
//     value that looks nested is a contract error.
//   * Unknown routes never dead-end: they resolve to the declared fallback
//     destination with a reason, and record routes (project:ID) plus
//     config-driven workspace records (hidden xport and friends) stay
//     directly addressable as records of their destination.
//
// Shared data lives in config/route-aliases.json (the renderer can read the
// same file, like config/capabilities.json). This module owns validation and
// resolution only; no persistence, engine, job or provider state.

'use strict';

const fs = require('fs');
const path = require('path');

const CONTRACT_PATH = path.join(__dirname, 'config', 'route-aliases.json');

function loadContract() {
  return JSON.parse(fs.readFileSync(CONTRACT_PATH, 'utf8'));
}

/** Validate a contract object. Returns { ok, errors } and never throws. */
function validateContract(contract) {
  const errors = [];
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) {
    return { ok: false, errors: ['contract must be an object'] };
  }
  if (!Number.isInteger(contract.version) || contract.version < 1) {
    errors.push('version must be a positive integer');
  }
  const railMax = Number.isInteger(contract.railMax) && contract.railMax >= 1 ? contract.railMax : 0;
  if (!railMax) errors.push('railMax must be a positive integer');

  const dests = Array.isArray(contract.destinations) ? contract.destinations : [];
  if (dests.length === 0) errors.push('destinations must not be empty');
  if (dests.length > railMax) {
    errors.push(`destinations has ${dests.length} entries; the primary maximum is ${railMax}`);
  }

  const byId = new Map();
  for (const d of dests) {
    if (!d || typeof d.id !== 'string' || !d.id.trim()) {
      errors.push('every destination needs a non-empty string id');
      continue;
    }
    if (byId.has(d.id)) {
      errors.push(`duplicate destination id "${d.id}"`);
      continue;
    }
    byId.set(d.id, d);
    const sections = d.sections;
    if (!Array.isArray(sections)) {
      errors.push(`destination "${d.id}": sections must be an array (may be empty)`);
      continue;
    }
    const seen = new Set();
    for (const s of sections) {
      if (typeof s !== 'string' || !s.trim()) {
        errors.push(`destination "${d.id}": sections must be flat non-empty strings — one level only, no nested selectors`);
        continue;
      }
      if (s.includes(':')) {
        errors.push(`destination "${d.id}": section "${s}" looks nested; sections are one level only`);
      }
      if (seen.has(s)) errors.push(`destination "${d.id}": duplicate section "${s}"`);
      seen.add(s);
    }
  }

  const checkTarget = (where, t) => {
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      errors.push(`${where}: must be an object with a destination`);
      return;
    }
    if (!byId.has(t.destination)) {
      errors.push(`${where}: destination "${t.destination}" is not one of the ${byId.size} primary destinations`);
      return;
    }
    if (t.section != null && !byId.get(t.destination).sections.includes(t.section)) {
      errors.push(`${where}: section "${t.section}" is not declared by destination "${t.destination}"`);
    }
  };

  const aliases =
    contract.aliases && typeof contract.aliases === 'object' && !Array.isArray(contract.aliases)
      ? contract.aliases
      : {};
  if (Object.keys(aliases).length === 0) errors.push('aliases must not be empty');
  for (const [id, entry] of Object.entries(aliases)) {
    checkTarget(`alias "${id}"`, entry);
    const tabs = entry && entry.tabs;
    if (tabs != null && (typeof tabs !== 'object' || Array.isArray(tabs))) {
      errors.push(`alias "${id}": tabs must be an object`);
    } else if (tabs) {
      for (const [tab, t] of Object.entries(tabs)) checkTarget(`alias "${id}" tab "${tab}"`, t);
    }
  }

  const legacy = Array.isArray(contract.legacyRailIds) ? contract.legacyRailIds : [];
  if (legacy.length === 0) errors.push('legacyRailIds must not be empty');
  for (const id of legacy) {
    if (!aliases[id]) errors.push(`legacy rail id "${id}" has no alias entry — old routes must keep working`);
  }

  const prefixes =
    contract.recordPrefixes && typeof contract.recordPrefixes === 'object' && !Array.isArray(contract.recordPrefixes)
      ? contract.recordPrefixes
      : {};
  for (const [prefix, t] of Object.entries(prefixes)) checkTarget(`record prefix "${prefix}"`, t);

  // places: the one source for section and place names (labels, hints, search keywords).
  // Every declared section needs a label here; a key must be a destination, a section, an
  // alias, or an in-view place that names its destination ("of") and its route.
  const places =
    contract.places && typeof contract.places === 'object' && !Array.isArray(contract.places) ? contract.places : null;
  if (places) {
    const sections = new Set(dests.flatMap(d => (Array.isArray(d.sections) ? d.sections : [])));
    for (const s of sections) {
      if (!places[s] || typeof places[s].label !== 'string' || !places[s].label.trim()) errors.push(`section "${s}" has no label in places`);
    }
    for (const [id, p] of Object.entries(places)) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) { errors.push(`place "${id}": must be an object`); continue; }
      for (const k of ['label', 'hint', 'keywords', 'of', 'route']) {
        if (p[k] != null && (typeof p[k] !== 'string' || !p[k].trim())) errors.push(`place "${id}": ${k} must be a non-empty string`);
      }
      if (p.of != null || p.route != null) {
        if (!byId.has(p.of)) errors.push(`place "${id}": "of" must name a declared destination`);
        if (typeof p.route !== 'string' || !p.label) errors.push(`place "${id}": an in-view place needs a label and a route`);
      } else if (!byId.has(id) && !sections.has(id) && !aliases[id]) {
        errors.push(`place "${id}" is not a destination, a section or an alias`);
      }
    }
  }

  if (contract.workspaceDestination != null && !byId.has(contract.workspaceDestination)) {
    errors.push(`workspaceDestination "${contract.workspaceDestination}" is not a declared destination`);
  }
  if (!contract.fallback || !byId.has(contract.fallback.destination)) {
    errors.push('fallback must point at a declared destination; unknown routes need a recoverable landing');
  }

  return { ok: errors.length === 0, errors };
}

/** Throw with every validation error; used by tests and startup checks. */
function assertContract(contract) {
  const { ok, errors } = validateContract(contract === undefined ? loadContract() : contract);
  if (!ok) throw new Error('route alias contract is invalid:\n  ' + errors.join('\n  '));
}

/** The declared primary destinations (order preserved from the data file). */
function destinations(contract) {
  const c = contract === undefined ? loadContract() : contract;
  return (Array.isArray(c.destinations) ? c.destinations : []).map(d => ({ ...d }));
}

/**
 * Resolve a route id (or alias, or "alias:section", or a legacy hash such as
 * "#/studio?tab=assets") against a contract.
 *
 * Returns { destination, section, record, alias, known, fallback, reason }:
 *   destination — always one of the declared primaries; never null when the
 *                 contract declares destinations.
 *   section     — the one-level selector value, or null when the route opens
 *                 the destination default.
 *   record      — { kind, id, label? } for project:ID and workspace records.
 *   known       — true when the id is a declared alias, record or workspace.
 *   fallback    — true when the id was unknown and the fallback destination
 *                 (recoverable state) was used.
 *   reason      — human-readable note for fallbacks and rejected sections.
 */
function resolveWithContract(contract, input, options) {
  const workspaces = options && Array.isArray(options.workspaces) ? options.workspaces : [];
  const byId = new Map(
    (Array.isArray(contract.destinations) ? contract.destinations : []).map(d => [d.id, d])
  );
  const fallbackDest =
    contract.fallback && byId.has(contract.fallback.destination)
      ? contract.fallback.destination
      : byId.size
        ? byId.keys().next().value
        : null;

  const out = {
    destination: null,
    section: null,
    record: null,
    alias: null,
    known: false,
    fallback: false,
    reason: null,
  };
  if (!fallbackDest) {
    out.reason = 'contract declares no destinations';
    return out;
  }
  const recover = reason => {
    out.destination = fallbackDest;
    out.known = false;
    out.fallback = true;
    out.reason = reason;
    return out;
  };

  if (typeof input !== 'string' || !input.trim()) return recover('empty route');
  const raw = input.trim().replace(/^#\/?/, '');
  const [rawPath, query = ''] = raw.split('?');
  let explicit = null;
  if (query) {
    const q = new URLSearchParams(query);
    explicit = q.get('tab') || q.get('section') || null;
  }

  let id = rawPath;
  let pathSection = null;
  const colon = id.indexOf(':');
  if (colon > 0) {
    const prefix = id.slice(0, colon);
    const rec = contract.recordPrefixes && contract.recordPrefixes[prefix];
    if (rec && byId.has(rec.destination)) {
      const recId = id.slice(colon + 1);
      if (!recId) return recover(`record route "${id}" is missing its id`);
      out.destination = rec.destination;
      out.record = { kind: prefix, id: recId };
      out.alias = id;
      out.known = true;
      out.reason = `record route via prefix "${prefix}"`;
      return out;
    }
    pathSection = id.slice(colon + 1);
    if (pathSection === '') pathSection = null;
    id = prefix;
  }
  const section = explicit != null ? explicit : pathSection;

  const aliases =
    contract.aliases && typeof contract.aliases === 'object' && !Array.isArray(contract.aliases)
      ? contract.aliases
      : {};
  const entry = aliases[id];
  if (!entry) {
    // Config-driven workspace records (hidden xport, future local tools) keep
    // working when explicitly linked: they open as records of their
    // destination, not as a new navigation tier.
    const ws = workspaces.find(w => w && w.id === id);
    if (ws && contract.workspaceDestination && byId.has(contract.workspaceDestination)) {
      out.destination = contract.workspaceDestination;
      out.record = {
        kind: 'workspace',
        id: ws.id,
        label: typeof ws.label === 'string' ? ws.label : null,
      };
      out.alias = id;
      out.known = true;
      out.reason = 'config-driven workspace record stays directly addressable';
      return out;
    }
    return recover(`unknown route "${id}"`);
  }

  out.alias = id;
  let target = entry;
  if (section != null && entry.tabs && typeof entry.tabs === 'object' && entry.tabs[section]) {
    target = entry.tabs[section];
  }
  if (!byId.has(target.destination)) {
    return recover(`alias "${id}" points at missing destination "${target.destination}"`);
  }

  out.destination = target.destination;
  out.known = true;
  if (target.section) {
    out.section = target.section;
    if (section != null && section !== target.section) {
      out.reason = `section "${section}" is not a declared "${id}" section; using the destination default`;
    }
  } else if (section != null) {
    const dest = byId.get(out.destination);
    if (dest && Array.isArray(dest.sections) && dest.sections.includes(section)) {
      out.section = section;
    } else {
      out.reason = `section "${section}" is not a declared ${out.destination} section; opening the destination without it`;
    }
  }
  return out;
}

/** Resolve against the shipped contract (config/route-aliases.json). */
function resolveRoute(input, options) {
  return resolveWithContract(loadContract(), input, options);
}

module.exports = {
  CONTRACT_PATH,
  loadContract,
  validateContract,
  assertContract,
  destinations,
  resolveWithContract,
  resolveRoute,
};
