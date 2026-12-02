// Built from https://sbomsignal.com sources by scripts/build-action.mjs. Do not edit.
// action/src/main.ts
import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// supabase/functions/_shared/distro.ts
var DISTRO_LICENCE = {
  "Debian": "CC-BY 4.0",
  "Red Hat": "CC-BY 4.0",
  "SUSE": "CC-BY 4.0",
  "Rocky Linux": "BSD",
  "AlmaLinux": "MIT"
};
var DISTRO_TYPES = /* @__PURE__ */ new Set(["deb", "rpm"]);
var NAMESPACE = {
  deb: { debian: "Debian" },
  rpm: {
    redhat: "Red Hat",
    rhel: "Red Hat",
    rocky: "Rocky Linux",
    "rocky-linux": "Rocky Linux",
    rockylinux: "Rocky Linux",
    almalinux: "AlmaLinux",
    opensuse: "SUSE",
    "opensuse-leap": "SUSE",
    "opensuse-tumbleweed": "SUSE",
    "opensuse-leap-micro": "SUSE",
    suse: "SUSE",
    sles: "SUSE"
  }
};
var DEBIAN_CODENAMES = {
  wheezy: 7,
  jessie: 8,
  stretch: 9,
  buster: 10,
  bullseye: 11,
  bookworm: 12,
  trixie: 13,
  forky: 14,
  duke: 15
};
function purlParts(purl) {
  if (!purl || !purl.startsWith("pkg:")) return null;
  let s = purl.slice(4);
  const hash = s.indexOf("#");
  if (hash >= 0) s = s.slice(0, hash);
  const qualifiers = {};
  const q = s.indexOf("?");
  if (q >= 0) {
    for (const kv of s.slice(q + 1).split("&")) {
      const eq = kv.indexOf("=");
      if (eq <= 0) continue;
      try {
        qualifiers[kv.slice(0, eq).toLowerCase()] = decodeURIComponent(kv.slice(eq + 1));
      } catch {
      }
    }
    s = s.slice(0, q);
  }
  const at = s.lastIndexOf("@");
  const path = at > 0 ? s.slice(0, at) : s;
  const parts = path.split("/");
  if (parts.length < 2) return null;
  try {
    return {
      type: parts[0].toLowerCase(),
      namespace: parts.length > 2 ? parts.slice(1, -1).map(decodeURIComponent).join("/").toLowerCase() : "",
      name: decodeURIComponent(parts[parts.length - 1]),
      version: at > 0 ? decodeURIComponent(s.slice(at + 1)) : "",
      qualifiers
    };
  } catch {
    return null;
  }
}
function distroFamily(type, namespace) {
  return NAMESPACE[type]?.[namespace.toLowerCase()] ?? null;
}
function splitRelease(distro) {
  const s = distro.trim().toLowerCase().replace(/\s+/g, "-");
  const code = DEBIAN_CODENAMES[s.replace(/^debian-/, "")];
  if (code) return { id: "debian", nums: [code] };
  const m = s.match(/^(.*?)-?(\d+(?:\.\d+)*)$/);
  if (!m) return null;
  return { id: m[1], nums: m[2].split(".").map(Number) };
}
function ecosystems(family, distro) {
  const r = splitRelease(distro);
  if (!r) return null;
  const [major, minor] = r.nums;
  const id = r.id;
  switch (family) {
    case "Debian":
      if (id && id !== "debian") return null;
      return major >= 7 ? [`Debian:${major}`] : null;
    case "Red Hat":
      if (id && !["rhel", "redhat", "red-hat", "enterprise_linux"].includes(id)) return null;
      if (major === 8 || major === 9) return ["baseos", "appstream", "crb"].map((repo) => `Red Hat:enterprise_linux:${major}::${repo}`);
      if (major === 7) return ["Red Hat:enterprise_linux:7::server"];
      if (major === 10 && minor !== void 0) return [`Red Hat:enterprise_linux:10.${minor}`];
      return null;
    case "Rocky Linux":
      if (id && !["rocky", "rocky-linux", "rockylinux"].includes(id)) return null;
      return major >= 8 ? [`Rocky Linux:${major}`] : null;
    case "AlmaLinux":
      if (id && id !== "almalinux") return null;
      return major >= 8 ? [`AlmaLinux:${major}`] : null;
    case "SUSE": {
      if (id === "opensuse-tumbleweed") return ["openSUSE:Tumbleweed"];
      if (minor === void 0) return null;
      if (id === "opensuse-leap" || id === "opensuse") return [`openSUSE:Leap ${major}.${minor}`];
      if (id === "opensuse-leap-micro") return [`openSUSE:Leap Micro ${major}.${minor}`];
      if (id === "sles" || id === "suse") {
        if (major >= 16) return [`SUSE:Linux Enterprise Server ${major}.${minor}`];
        const sp = minor ? ` SP${minor}` : "";
        return [
          `SUSE:Linux Enterprise Server ${major}${sp}`,
          `SUSE:Linux Enterprise Server ${major}${sp}-LTSS`,
          `SUSE:Linux Enterprise Module for Basesystem ${major}${sp}`,
          `SUSE:Linux Enterprise Module for Server Applications ${major}${sp}`
        ];
      }
      return null;
    }
  }
}
function srpmName(upstream) {
  const base = upstream.replace(/\.(src|nosrc)\.rpm$/i, "");
  if (base === upstream) return null;
  const parts = base.split("-");
  return parts.length >= 3 ? parts.slice(0, -2).join("-") : null;
}
function rpmVersion(version, epoch) {
  return epoch && /^\d+$/.test(epoch) && epoch !== "0" && !version.includes(":") ? `${epoch}:${version}` : version;
}
function distroQuery(purl, fallbackDistro) {
  const p = purlParts(purl);
  if (!p || !DISTRO_TYPES.has(p.type)) return null;
  const family = distroFamily(p.type, p.namespace);
  if (!family) return { skip: `type ${p.type}${p.namespace ? `/${p.namespace}` : ""} not covered yet` };
  let distro = p.qualifiers.distro || fallbackDistro || "";
  if ([p.namespace, family.toLowerCase()].includes(distro.trim().toLowerCase())) distro = fallbackDistro || "";
  if (!distro) return { skip: "no distribution release" };
  const ecos = ecosystems(family, distro);
  if (!ecos) return { skip: "distribution release not covered yet" };
  const up = p.qualifiers.upstream ?? "";
  let name = p.name;
  let version = p.type === "rpm" ? rpmVersion(p.version, p.qualifiers.epoch) : p.version;
  if (family === "Debian" && up) {
    const at = up.indexOf("@");
    name = at > 0 ? up.slice(0, at) : up;
    if (at > 0 && up.slice(at + 1)) version = up.slice(at + 1);
  } else if (family === "SUSE" && up) {
    name = srpmName(up) ?? name;
  }
  return { family, distro, ecosystems: ecos, name, version };
}
function distroOf(purl) {
  const p = purlParts(purl);
  return p ? distroFamily(p.type, p.namespace) : null;
}
var OSV_DATA_URL = "https://google.github.io/osv.dev/data/";
function distroSources(families) {
  return [...new Set(families)].sort().map((f) => `${f} (${DISTRO_LICENCE[f]})`).join(", ");
}
var isDigit = (c) => c !== void 0 && c >= "0" && c <= "9";
function dpkgOrder(c) {
  if (c === void 0 || isDigit(c)) return 0;
  if (c === "~") return -1;
  if (/[A-Za-z]/.test(c)) return c.charCodeAt(0);
  return c.charCodeAt(0) + 256;
}
function verrevcmp(a, b) {
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    let first = 0;
    while (i < a.length && !isDigit(a[i]) || j < b.length && !isDigit(b[j])) {
      const ac = dpkgOrder(a[i]), bc = dpkgOrder(b[j]);
      if (ac !== bc) return ac < bc ? -1 : 1;
      i++;
      j++;
    }
    while (a[i] === "0") i++;
    while (b[j] === "0") j++;
    while (isDigit(a[i]) && isDigit(b[j])) {
      if (!first) first = a.charCodeAt(i) - b.charCodeAt(j);
      i++;
      j++;
    }
    if (isDigit(a[i])) return 1;
    if (isDigit(b[j])) return -1;
    if (first) return first < 0 ? -1 : 1;
  }
  return 0;
}
function splitEpoch(v) {
  const m = v.trim().match(/^(\d+):(.*)$/);
  return m ? [Number(m[1]), m[2]] : [0, v.trim()];
}
function compareDebian(a, b) {
  const [ea, ra] = splitEpoch(a), [eb, rb] = splitEpoch(b);
  if (ea !== eb) return ea < eb ? -1 : 1;
  const ha = ra.lastIndexOf("-"), hb = rb.lastIndexOf("-");
  const ua = ha >= 0 ? ra.slice(0, ha) : ra, va = ha >= 0 ? ra.slice(ha + 1) : "";
  const ub = hb >= 0 ? rb.slice(0, hb) : rb, vb = hb >= 0 ? rb.slice(hb + 1) : "";
  return verrevcmp(ua, ub) || verrevcmp(va, vb);
}
function rpmvercmp(a, b) {
  if (a === b) return 0;
  const alnum = (c) => c !== void 0 && /[A-Za-z0-9]/.test(c);
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    while (i < a.length && !alnum(a[i]) && a[i] !== "~" && a[i] !== "^") i++;
    while (j < b.length && !alnum(b[j]) && b[j] !== "~" && b[j] !== "^") j++;
    if (a[i] === "~" || b[j] === "~") {
      if (a[i] !== "~") return 1;
      if (b[j] !== "~") return -1;
      i++;
      j++;
      continue;
    }
    if (a[i] === "^" || b[j] === "^") {
      if (i >= a.length) return -1;
      if (j >= b.length) return 1;
      if (a[i] !== "^") return 1;
      if (b[j] !== "^") return -1;
      i++;
      j++;
      continue;
    }
    if (!(i < a.length && j < b.length)) break;
    const num = isDigit(a[i]);
    const take = (s, k) => {
      let e = k;
      while (e < s.length && (num ? isDigit(s[e]) : /[A-Za-z]/.test(s[e]))) e++;
      return e;
    };
    const ie = take(a, i), je = take(b, j);
    if (je === j) return num ? 1 : -1;
    let sa = a.slice(i, ie), sb = b.slice(j, je);
    i = ie;
    j = je;
    if (num) {
      sa = sa.replace(/^0+/, "");
      sb = sb.replace(/^0+/, "");
      if (sa.length !== sb.length) return sa.length < sb.length ? -1 : 1;
    }
    if (sa !== sb) return sa < sb ? -1 : 1;
  }
  if (i >= a.length && j >= b.length) return 0;
  return i < a.length ? 1 : -1;
}
function compareRpm(a, b) {
  const [ea, ra] = splitEpoch(a), [eb, rb] = splitEpoch(b);
  if (ea !== eb) return ea < eb ? -1 : 1;
  const ha = ra.lastIndexOf("-"), hb = rb.lastIndexOf("-");
  const va = ha >= 0 ? ra.slice(0, ha) : ra, la = ha >= 0 ? ra.slice(ha + 1) : "";
  const vb = hb >= 0 ? rb.slice(0, hb) : rb, lb = hb >= 0 ? rb.slice(hb + 1) : "";
  return rpmvercmp(va, vb) || rpmvercmp(la, lb);
}

// supabase/functions/_shared/sbom.ts
var SUPPORTED_TYPES = /* @__PURE__ */ new Set([
  "npm",
  "pypi",
  "maven",
  "golang",
  "cargo",
  "nuget",
  "gem",
  "composer"
]);
function normalisePurl(raw) {
  if (!raw || !raw.startsWith("pkg:")) return null;
  let s = raw.slice(4);
  const hash = s.indexOf("#");
  if (hash >= 0) s = s.slice(0, hash);
  const q = s.indexOf("?");
  if (q >= 0) s = s.slice(0, q);
  const at = s.lastIndexOf("@");
  if (at <= 0) return null;
  const path = s.slice(0, at);
  const version = decodeURIComponent(s.slice(at + 1));
  const slash = path.indexOf("/");
  if (slash <= 0 || !version) return null;
  const type = path.slice(0, slash).toLowerCase();
  const name = path.slice(slash + 1);
  return { purl: `pkg:${type}/${name}@${s.slice(at + 1)}`, type, name: decodeURIComponent(name), version };
}
function bump(map, key) {
  map[key] = (map[key] ?? 0) + 1;
}
function distroComponent(ctx, rawPurl, direct) {
  const q = distroQuery(rawPurl, ctx.osRelease);
  const p = purlParts(rawPurl);
  if (!q || !p) return null;
  if ("skip" in q) {
    bump(ctx.skipped, q.skip);
    return null;
  }
  const enc = encodeURIComponent;
  const quals = [
    ["distro", q.distro],
    ["epoch", p.qualifiers.epoch],
    ["upstream", p.qualifiers.upstream]
  ];
  const qs = quals.filter(([, v]) => v).map(([k, v]) => `${k}=${enc(v)}`).join("&");
  const purl = `pkg:${p.type}/${enc(p.namespace)}/${enc(p.name)}@${enc(p.version)}${qs ? `?${qs}` : ""}`;
  const version = p.type === "rpm" ? rpmVersion(p.version, p.qualifiers.epoch) : p.version;
  return { purl, ecosystem: p.type, name: p.name, version, direct };
}
function addComponent(ctx, rawPurl, direct) {
  const { out: out2, skipped } = ctx;
  if (typeof rawPurl !== "string" || !rawPurl) {
    bump(skipped, "no purl");
    return;
  }
  const n = normalisePurl(rawPurl);
  if (!n) {
    bump(skipped, "no version in purl");
    return;
  }
  let c;
  if (ctx.distro && DISTRO_TYPES.has(n.type)) {
    c = distroComponent(ctx, rawPurl, direct);
    if (!c) return;
  } else if (!SUPPORTED_TYPES.has(n.type)) {
    bump(skipped, `type ${n.type} not covered yet`);
    return;
  } else c = { purl: n.purl, ecosystem: n.type, name: n.name, version: n.version, direct };
  const prev = out2.get(c.purl);
  if (prev) {
    if (direct === true) prev.direct = true;
    return;
  }
  out2.set(c.purl, c);
}
function osRelease(list) {
  const found = /* @__PURE__ */ new Set();
  for (const o of list) {
    const id = typeof o.id === "string" ? o.id.trim().toLowerCase() : "";
    const v = typeof o.version === "string" ? o.version.trim() : "";
    if (id && /^\d+(\.\d+)*$/.test(v)) found.add(`${id}-${v}`);
  }
  return found.size === 1 ? [...found][0] : null;
}
function parseCycloneDx(doc, opts) {
  const out2 = /* @__PURE__ */ new Map();
  const skipped = {};
  const oses = [];
  const findOs = (list) => {
    for (const c of list ?? []) {
      if (c?.type === "operating-system") {
        const prop = (k) => (Array.isArray(c.properties) ? c.properties : []).find((p) => p?.name === k)?.value;
        oses.push({ id: prop("syft:distro:id") ?? c.name, version: prop("syft:distro:versionID") ?? c.version });
      }
      if (Array.isArray(c?.components)) findOs(c.components);
    }
  };
  if (opts.distro) findOs([doc?.metadata?.component, ...Array.isArray(doc?.components) ? doc.components : []]);
  const ctx = { out: out2, skipped, distro: !!opts.distro, osRelease: opts.distro ? osRelease(oses) : null };
  const rootRef = doc?.metadata?.component?.["bom-ref"];
  const directRefs = /* @__PURE__ */ new Set();
  let haveDependencyGraph = false;
  if (rootRef && Array.isArray(doc.dependencies)) {
    for (const d of doc.dependencies) {
      if (d?.ref === rootRef && Array.isArray(d.dependsOn)) {
        haveDependencyGraph = true;
        for (const r of d.dependsOn) directRefs.add(r);
      }
    }
  }
  const walk = (list) => {
    for (const c of list ?? []) {
      const direct = haveDependencyGraph ? directRefs.has(c?.["bom-ref"]) : null;
      addComponent(ctx, c?.purl, direct);
      if (Array.isArray(c?.components)) walk(c.components);
    }
  };
  walk(doc.components);
  return { format: "cyclonedx", rootName: doc?.metadata?.component?.name ?? null, components: [...out2.values()], skipped };
}
function parseSpdx(doc, opts) {
  const out2 = /* @__PURE__ */ new Map();
  const skipped = {};
  const oses = (Array.isArray(doc.packages) ? doc.packages : []).filter((p) => p?.primaryPackagePurpose === "OPERATING-SYSTEM").map((p) => ({ id: p.name, version: p.versionInfo }));
  const ctx = { out: out2, skipped, distro: !!opts.distro, osRelease: opts.distro ? osRelease(oses) : null };
  const rels = Array.isArray(doc.relationships) ? doc.relationships : [];
  const describes = /* @__PURE__ */ new Set([
    ...Array.isArray(doc.documentDescribes) ? doc.documentDescribes : [],
    ...rels.filter((r) => r?.relationshipType === "DESCRIBES").map((r) => r.relatedSpdxElement)
  ]);
  const directIds = /* @__PURE__ */ new Set();
  for (const r of rels) {
    if (describes.has(r?.spdxElementId) && ["DEPENDS_ON", "CONTAINS"].includes(r?.relationshipType)) {
      directIds.add(r.relatedSpdxElement);
    }
  }
  let rootName = null;
  for (const p of doc.packages ?? []) {
    if (describes.has(p?.SPDXID)) {
      rootName = p?.name ?? rootName;
      continue;
    }
    const purls = (p?.externalRefs ?? []).filter((r) => r?.referenceType === "purl").map((r) => r.referenceLocator);
    if (purls.length === 0) {
      bump(skipped, "no purl");
      continue;
    }
    addComponent(ctx, purls[0], directIds.size > 0 && rels.some((r) => r?.relationshipType === "DEPENDS_ON") ? directIds.has(p.SPDXID) : null);
  }
  return { format: "spdx", rootName, components: [...out2.values()], skipped };
}
function parseSbom(doc, opts = {}) {
  if (doc && doc.bomFormat === "CycloneDX") return parseCycloneDx(doc, opts);
  if (doc && typeof doc.spdxVersion === "string") return parseSpdx(doc, opts);
  throw new Error("Not a CycloneDX JSON or SPDX JSON document");
}

// supabase/functions/_shared/osv.ts
var OSV = "https://api.osv.dev/v1";
var BATCH = 500;
async function postJson(url, body) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) return res.json();
    if (attempt >= 3 || res.status < 500) throw new Error(`OSV ${url} -> ${res.status}: ${(await res.text()).slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 1e3 * attempt));
  }
}
function osvQueries(purl) {
  const d = distroQuery(purl);
  if (d && "family" in d) return d.ecosystems.map((ecosystem) => ({ package: { name: d.name, ecosystem }, version: d.version }));
  return [{ package: { purl } }];
}
async function queryBatch(purls) {
  const out2 = /* @__PURE__ */ new Map();
  const all = purls.flatMap((purl) => osvQueries(purl).map((query) => ({ purl, query, token: void 0 })));
  for (const purl of purls) out2.set(purl, []);
  for (let i = 0; i < all.length; i += BATCH) {
    let pending = all.slice(i, i + BATCH);
    while (pending.length) {
      const res = await postJson(`${OSV}/querybatch`, {
        queries: pending.map((p) => ({ ...p.query, ...p.token ? { page_token: p.token } : {} }))
      });
      const next = [];
      res.results.forEach((r, idx) => {
        const p = pending[idx];
        const list = out2.get(p.purl);
        for (const v of r?.vulns ?? []) if (!list.some((x) => x.id === v.id)) list.push({ id: v.id, modified: v.modified });
        if (r?.next_page_token) next.push({ ...p, token: r.next_page_token });
      });
      pending = next;
    }
  }
  return out2;
}
function idCve(id) {
  if (id.startsWith("CVE-")) return id;
  const m = /^DEBIAN-(CVE-\d{4}-\d+)$/.exec(id);
  return m ? m[1] : null;
}
function canonicalName(id, aliases = []) {
  const names = [id, ...aliases];
  return idCve(id) ?? names.find((n) => n.startsWith("CVE-")) ?? names.find((n) => n.startsWith("GHSA-")) ?? id;
}
var DISTRO_ECOSYSTEMS = /* @__PURE__ */ new Set(["Debian", "Red Hat", "SUSE", "openSUSE", "Rocky Linux", "AlmaLinux"]);
function vulnNames(id, osv) {
  const names = [id, idCve(id), ...Array.isArray(osv?.aliases) ? osv.aliases : [], ...upstreamCves(osv)];
  return [...new Set(names.filter((n) => typeof n === "string"))];
}
function upstreamCves(osv) {
  const ecos = (Array.isArray(osv?.affected) ? osv.affected : []).map((a) => String(a?.package?.ecosystem ?? "").split(":")[0]);
  if (!ecos.length || !ecos.every((e) => DISTRO_ECOSYSTEMS.has(e)) || !Array.isArray(osv?.upstream)) return [];
  return osv.upstream.filter((u) => typeof u === "string" && u.startsWith("CVE-"));
}
function knownNames(id, osv) {
  const up = upstreamCves(osv);
  if (up.length) return [...new Set(up)];
  return [canonicalName(id, Array.isArray(osv?.aliases) ? osv.aliases : [])];
}
var OSV_ECOSYSTEM = {
  npm: "npm",
  pypi: "PyPI",
  maven: "Maven",
  golang: "Go",
  cargo: "crates.io",
  nuget: "NuGet",
  gem: "RubyGems",
  composer: "Packagist"
};
function packageKey(type, name) {
  let n = name.trim().toLowerCase();
  if (type === "maven") n = n.replace(":", "/");
  if (type === "pypi") n = n.replace(/[-_.]+/g, "-");
  return n;
}
function purlPackage(purl) {
  if (!purl.startsWith("pkg:")) return null;
  let s = purl.slice(4);
  for (const sep of ["#", "?"]) {
    const i = s.indexOf(sep);
    if (i >= 0) s = s.slice(0, i);
  }
  const slash = s.indexOf("/");
  if (slash <= 0) return null;
  const at = s.lastIndexOf("@");
  if (at > slash + 1) s = s.slice(0, at);
  let name;
  try {
    name = s.slice(slash + 1).split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
  return { type: s.slice(0, slash).toLowerCase(), name };
}
function samePackage(affected, type, name) {
  const t = type.toLowerCase();
  const want = packageKey(t, name);
  const p = purlPackage(String(affected?.package?.purl ?? ""));
  if (p && p.type === t && packageKey(t, p.name) === want) return true;
  const pkgName = affected?.package?.name;
  if (typeof pkgName !== "string" || packageKey(t, pkgName) !== want) return false;
  const eco = String(affected?.package?.ecosystem ?? "").split(":")[0];
  return !eco || !OSV_ECOSYSTEM[t] || eco === OSV_ECOSYSTEM[t];
}
var PRE_RELEASE = /^[-._]?(alpha|beta|a|b|rc|c|cr|pre|preview|dev|snapshot|m|milestone|ea)(?![a-z])/i;
function compareVersions(a, b) {
  const split = (v) => {
    const s = v.trim().replace(/^v(?=\d)/i, "");
    const m = s.match(/^\d+(?:\.\d+)*/);
    return { core: m ? m[0].split(".").map(Number) : null, rest: m ? s.slice(m[0].length) : s };
  };
  const x = split(a), y = split(b);
  if (!x.core || !y.core) return x.rest.localeCompare(y.rest, "en", { numeric: true });
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) {
    const d = (x.core[i] ?? 0) - (y.core[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  if (x.rest === y.rest) return 0;
  if (!x.rest) return PRE_RELEASE.test(y.rest) ? 1 : -1;
  if (!y.rest) return PRE_RELEASE.test(x.rest) ? -1 : 1;
  return x.rest.localeCompare(y.rest, "en", { numeric: true });
}
function intervals(range) {
  if (range?.type === "GIT") return [];
  const out2 = [];
  let start = null;
  for (const e of range?.events ?? []) {
    if (typeof e?.introduced === "string") start = e.introduced;
    else if (typeof e?.fixed === "string") {
      out2.push({ introduced: start ?? "0", fixed: e.fixed });
      start = null;
    } else if (typeof e?.last_affected === "string") {
      out2.push({ introduced: start ?? "0", lastAffected: e.last_affected });
      start = null;
    }
  }
  if (start !== null) out2.push({ introduced: start });
  return out2;
}
function fixedVersions(osv, ecosystemPurlType, name, version, purl) {
  const type = ecosystemPurlType.toLowerCase();
  const distro = DISTRO_TYPES.has(type);
  const dq = distro && purl ? distroQuery(purl) : null;
  const q = dq && "family" in dq ? dq : null;
  const cmp = type === "deb" ? compareDebian : type === "rpm" ? compareRpm : compareVersions;
  if (q && version) version = q.version;
  const found = [];
  for (const a of osv?.affected ?? []) {
    if (distro) {
      const eco = String(a?.package?.ecosystem ?? "");
      if (q ? a?.package?.name !== q.name || !q.ecosystems.includes(eco) : a?.package?.name !== name || !DISTRO_ECOSYSTEMS.has(eco.split(":")[0])) continue;
    } else if (!samePackage(a, type, name)) continue;
    for (const r of a.ranges ?? []) found.push(...intervals(r));
  }
  const goV = (v) => type === "golang" && /^\d/.test(v) && !/^(stdlib|toolchain)$/.test(name) ? `v${v}` : type === "rpm" ? v.replace(/^0:/, "") : v;
  const all = [...new Set(found.filter((i) => i.fixed).map((i) => i.fixed))].sort(cmp).map(goV);
  if (!version) return all;
  const fits = found.filter((i) => (i.introduced === "0" || cmp(i.introduced, version) <= 0) && (i.fixed ? cmp(version, i.fixed) < 0 : i.lastAffected ? cmp(version, i.lastAffected) <= 0 : true));
  const fixes = [...new Set(fits.filter((i) => i.fixed).map((i) => i.fixed))].sort(cmp);
  if (fixes.length) return [goV(fixes[fixes.length - 1])];
  if (fits.some((i) => !i.fixed && !i.lastAffected)) return [];
  return all;
}

// action/src/main.ts
var SUPABASE_URL = "https://jkinmuggshmnsuwahnfj.supabase.co";
var KEY = "sb_publishable_faDcjO2FIcTmppNzVylyAA_JWMWEQ8m";
var env = (k) => (process.env[k] ?? "").trim();
var onGitHub = env("GITHUB_ACTIONS") === "true";
var onAzure = env("TF_BUILD") !== "";
var out = (k, v) => {
  if (env("GITHUB_OUTPUT")) appendFileSync(env("GITHUB_OUTPUT"), `${k}=${v}
`);
  if (env("DOTENV_PATH") && v) appendFileSync(env("DOTENV_PATH"), `SBOM_SIGNAL_${k.toUpperCase().replace(/-/g, "_")}=${v}
`);
  if (onAzure) console.log(`##vso[task.setvariable variable=${k.replace(/-(\w)/g, (_, c) => c.toUpperCase())};isOutput=true]${v}`);
};
var summary = (s) => {
  if (env("GITHUB_STEP_SUMMARY")) appendFileSync(env("GITHUB_STEP_SUMMARY"), s + "\n");
  else console.log(s);
  if (env("SUMMARY_PATH")) appendFileSync(env("SUMMARY_PATH"), s + "\n");
};
var issue = (level, msg) => console.log(
  onGitHub ? `::${level}::${msg}` : onAzure ? `##vso[task.logissue type=${level}]${msg}` : `${level.toUpperCase()}: ${msg}`
);
async function exploitedCatalog() {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/exploited_catalog`, { method: "POST", headers: { apikey: KEY, "Content-Type": "application/json" }, body: "{}" });
  if (!r.ok) throw new Error(`exploited list: HTTP ${r.status}`);
  return r.json();
}
async function vuln(id) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`).catch(() => null);
    if (r?.ok) return r.json();
    if (r && r.status !== 429 && r.status < 500) return null;
    await new Promise((res) => setTimeout(res, 1e3 * 3 ** attempt));
  }
  return null;
}
function badgeMarkdown(e = env) {
  const repo = e("GITHUB_REPOSITORY");
  const file = /\/\.github\/workflows\/([^@/]+)@/.exec(e("GITHUB_WORKFLOW_REF"))?.[1];
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !file) return "";
  const ref = e("GITHUB_REF");
  const branch = ref.startsWith("refs/heads/") ? `?branch=${encodeURIComponent(ref.slice(11))}` : "";
  const server = e("GITHUB_SERVER_URL") || "https://github.com";
  return `[![Actively exploited vulnerabilities: checked](${server}/${repo}/actions/workflows/${encodeURIComponent(file)}/badge.svg${branch})](https://sbomsignal.com/badge/?repo=${repo})`;
}
async function main() {
  const path = env("SBOM_PATH");
  const failOn = env("FAIL_ON_EXPLOITED") === "true";
  for (const f of [env("SUMMARY_PATH"), env("DOTENV_PATH")]) if (f) writeFileSync(f, "");
  const parsed = parseSbom(JSON.parse(readFileSync(path, "utf8")), { distro: true });
  const comps = parsed.components;
  console.log(`SBOM ${path}: ${parsed.format}, ${comps.length} components checked, ${Object.values(parsed.skipped).reduce((a, b) => a + b, 0)} skipped`);
  const [catalog, refs] = await Promise.all([exploitedCatalog(), queryBatch(comps.map((c) => c.purl))]);
  const exploited = new Map(catalog.map((e) => [e.cve, e]));
  const ids = [...new Set([...refs.values()].flat().map((r) => r.id))].filter((id) => !idCve(id) || exploited.has(idCve(id)));
  const details = /* @__PURE__ */ new Map();
  for (let i = 0; i < ids.length; i += 8) await Promise.all(ids.slice(i, i + 8).map(async (id) => {
    const v = await vuln(id);
    if (v) details.set(id, v);
  }));
  const hits = /* @__PURE__ */ new Map();
  const known = /* @__PURE__ */ new Set();
  const distros = /* @__PURE__ */ new Set();
  for (const c of comps) {
    const family = distroOf(c.purl);
    for (const ref of refs.get(c.purl) ?? []) {
      const d = details.get(ref.id);
      if (family) distros.add(family);
      for (const k of knownNames(ref.id, d)) known.add(k);
      for (const cve of vulnNames(ref.id, d).filter((a) => exploited.has(a))) {
        const h = hits.get(cve) ?? { ex: exploited.get(cve), summary: d?.summary ?? "", rows: /* @__PURE__ */ new Map() };
        const row = h.rows.get(c.purl) ?? { name: c.name, version: c.version, fix: /* @__PURE__ */ new Set() };
        for (const f of fixedVersions(d, c.ecosystem, c.name, c.version, c.purl)) row.fix.add(f);
        h.rows.set(c.purl, row);
        hits.set(cve, h);
      }
    }
  }
  const n = hits.size;
  out("exploited-count", String(n));
  out("exploited-cves", [...hits.keys()].join(","));
  summary(`## SBOM Signal: actively exploited vulnerabilities
`);
  summary(`Checked **${comps.length}** components of \`${path}\` against the CISA KEV and ENISA EUVD lists of actively exploited vulnerabilities (matched through OSV.dev).
`);
  if (!comps.length) {
    summary(`**Nothing was checked:** the SBOM has no components with a package URL and an exact version from the ecosystems this check covers. If the SBOM was generated, check that ${onGitHub ? "the `path` input" : "the scan path"} points at your project and its lock files.
`);
    issue("warning", "No checkable components in the SBOM.");
  } else if (!n) summary(`No component is on those lists today. A clean result is normal; the lists change every few days.
`);
  for (const [cve, h] of hits) {
    const src = h.ex.sources.map((s) => s === "cisa_kev" ? "CISA KEV" : s === "enisa_euvd" ? "ENISA EUVD" : s).join(", ");
    summary(`### ${cve}${h.ex.name ? `: ${h.ex.name}` : ""}
Listed as actively exploited by ${src} since ${h.ex.since}.${h.summary ? ` ${h.summary}` : ""}

| Component | Version | Fixed in |
|---|---|---|
${[...h.rows.values()].map((r) => `| ${r.name} | ${r.version} | ${r.fix.size ? [...r.fix].join(", ") : "no fixed version listed"} |`).join("\n")}
`);
  }
  if (n) summary(`Under the EU Cyber Resilience Act (Article 14), an actively exploited vulnerability in a product on the EU market starts a 24-hour early warning duty once you become aware of it. [SBOM Signal](https://sbomsignal.com) can watch every release you still support and draft the reports.
`);
  const skipped = Object.values(parsed.skipped).reduce((a, b) => a + b, 0);
  if (skipped) summary(`${skipped} components were not checked: no exact version, or an ecosystem this check does not cover yet (it covers npm, PyPI, Maven, Go, Cargo, NuGet, RubyGems and Composer, and Debian, Red Hat, SUSE, Rocky Linux and AlmaLinux packages).
`);
  summary(`<sub>${known.size} known vulnerabilities in these components in total; this check reports only the actively exploited ones.</sub>
`);
  if (distros.size) summary(`<sub>Distribution data: ${distroSources(distros)} via [OSV.dev](${OSV_DATA_URL}). A distribution advisory can list every CVE fixed by the same update, also for packages that do not contain the affected code: open the advisory before you report.</sub>
`);
  const badge = badgeMarkdown();
  if (badge) summary(`<details><summary>Show this check on your README</summary>

A badge with the live result of this workflow (GitHub's own status image):

\`\`\`markdown
${badge}
\`\`\`
</details>`);
  if (onAzure && env("SUMMARY_PATH")) console.log(`##vso[task.uploadsummary]${resolve(env("SUMMARY_PATH"))}`);
  console.log(n ? `${n} actively exploited: ${[...hits.keys()].join(", ")}` : "No actively exploited vulnerabilities found.");
  if (n && failOn) {
    issue("error", "Actively exploited vulnerabilities found (fail-on-exploited is true).");
    process.exit(1);
  }
}
main().catch((e) => {
  issue("error", `SBOM Signal check failed: ${e.message}`);
  process.exit(2);
});
