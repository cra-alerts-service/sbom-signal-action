// Built from https://sbomsignal.com sources by scripts/build-action.mjs. Do not edit.
// action/src/main.ts
import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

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
function addComponent(out2, skipped, rawPurl, direct) {
  if (typeof rawPurl !== "string" || !rawPurl) {
    bump(skipped, "no purl");
    return;
  }
  const n = normalisePurl(rawPurl);
  if (!n) {
    bump(skipped, "no version in purl");
    return;
  }
  if (!SUPPORTED_TYPES.has(n.type)) {
    bump(skipped, `type ${n.type} not covered yet`);
    return;
  }
  const prev = out2.get(n.purl);
  if (prev) {
    if (direct === true) prev.direct = true;
    return;
  }
  out2.set(n.purl, { purl: n.purl, ecosystem: n.type, name: n.name, version: n.version, direct });
}
function parseCycloneDx(doc) {
  const out2 = /* @__PURE__ */ new Map();
  const skipped = {};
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
      addComponent(out2, skipped, c?.purl, direct);
      if (Array.isArray(c?.components)) walk(c.components);
    }
  };
  walk(doc.components);
  return { format: "cyclonedx", rootName: doc?.metadata?.component?.name ?? null, components: [...out2.values()], skipped };
}
function parseSpdx(doc) {
  const out2 = /* @__PURE__ */ new Map();
  const skipped = {};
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
    addComponent(out2, skipped, purls[0], directIds.size > 0 && rels.some((r) => r?.relationshipType === "DEPENDS_ON") ? directIds.has(p.SPDXID) : null);
  }
  return { format: "spdx", rootName, components: [...out2.values()], skipped };
}
function parseSbom(doc) {
  if (doc && doc.bomFormat === "CycloneDX") return parseCycloneDx(doc);
  if (doc && typeof doc.spdxVersion === "string") return parseSpdx(doc);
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
async function queryBatch(purls) {
  const out2 = /* @__PURE__ */ new Map();
  for (let i = 0; i < purls.length; i += BATCH) {
    let pending = purls.slice(i, i + BATCH).map((purl) => ({ purl, token: void 0 }));
    while (pending.length) {
      const res = await postJson(`${OSV}/querybatch`, {
        queries: pending.map((p) => ({ package: { purl: p.purl }, ...p.token ? { page_token: p.token } : {} }))
      });
      const next = [];
      res.results.forEach((r, idx) => {
        const purl = pending[idx].purl;
        const list = out2.get(purl) ?? [];
        for (const v of r?.vulns ?? []) list.push({ id: v.id, modified: v.modified });
        out2.set(purl, list);
        if (r?.next_page_token) next.push({ purl, token: r.next_page_token });
      });
      pending = next;
    }
  }
  return out2;
}
function canonicalName(id, aliases = []) {
  const names = [id, ...aliases];
  return names.find((n) => n.startsWith("CVE-")) ?? names.find((n) => n.startsWith("GHSA-")) ?? id;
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
function fixedVersions(osv, ecosystemPurlType, name, version) {
  const type = ecosystemPurlType.toLowerCase();
  const found = [];
  for (const a of osv?.affected ?? []) {
    if (!samePackage(a, type, name)) continue;
    for (const r of a.ranges ?? []) found.push(...intervals(r));
  }
  const goV = (v) => type === "golang" && /^\d/.test(v) && !/^(stdlib|toolchain)$/.test(name) ? `v${v}` : v;
  const all = [...new Set(found.filter((i) => i.fixed).map((i) => i.fixed))].sort(compareVersions).map(goV);
  if (!version) return all;
  const fits = found.filter((i) => (i.introduced === "0" || compareVersions(i.introduced, version) <= 0) && (i.fixed ? compareVersions(version, i.fixed) < 0 : i.lastAffected ? compareVersions(version, i.lastAffected) <= 0 : true));
  const fixes = fits.filter((i) => i.fixed).map((i) => i.fixed).sort(compareVersions);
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
  const parsed = parseSbom(JSON.parse(readFileSync(path, "utf8")));
  const comps = parsed.components;
  console.log(`SBOM ${path}: ${parsed.format}, ${comps.length} components checked, ${Object.values(parsed.skipped).reduce((a, b) => a + b, 0)} skipped`);
  const [catalog, refs] = await Promise.all([exploitedCatalog(), queryBatch(comps.map((c) => c.purl))]);
  const exploited = new Map(catalog.map((e) => [e.cve, e]));
  const ids = [...new Set([...refs.values()].flat().map((r) => r.id))].filter((id) => !id.startsWith("CVE-") || exploited.has(id));
  const details = /* @__PURE__ */ new Map();
  for (let i = 0; i < ids.length; i += 8) await Promise.all(ids.slice(i, i + 8).map(async (id) => {
    const v = await vuln(id);
    if (v) details.set(id, v);
  }));
  const hits = /* @__PURE__ */ new Map();
  const known = /* @__PURE__ */ new Set();
  for (const c of comps) {
    for (const ref of refs.get(c.purl) ?? []) {
      const d = details.get(ref.id);
      known.add(canonicalName(ref.id, d?.aliases ?? []));
      const cve = [ref.id, ...d?.aliases ?? []].find((a) => exploited.has(a));
      if (!cve) continue;
      const h = hits.get(cve) ?? { ex: exploited.get(cve), summary: d?.summary ?? "", rows: [] };
      const fix = fixedVersions(d, c.ecosystem, c.name, c.version);
      const row = `| ${c.name} | ${c.version} | ${fix.length ? fix.join(", ") : "no fixed version listed"} |`;
      if (!h.rows.includes(row)) h.rows.push(row);
      hits.set(cve, h);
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
${h.rows.join("\n")}
`);
  }
  if (n) summary(`Under the EU Cyber Resilience Act (Article 14), an actively exploited vulnerability in a product on the EU market starts a 24-hour early warning duty once you become aware of it. [SBOM Signal](https://sbomsignal.com) can watch every release you still support and draft the reports.
`);
  const skipped = Object.values(parsed.skipped).reduce((a, b) => a + b, 0);
  if (skipped) summary(`${skipped} components were not checked: no exact version, or an ecosystem this check does not cover yet (it covers npm, PyPI, Maven, Go, Cargo, NuGet, RubyGems and Composer).
`);
  summary(`<sub>${known.size} known vulnerabilities in these components in total; this check reports only the actively exploited ones.</sub>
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
