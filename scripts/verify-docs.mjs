import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { posix as path } from "node:path";
import GithubSlugger from "github-slugger";
import { marked } from "marked";
import semver from "semver";
import { validateJsonSchemaValue } from "openclaw/plugin-sdk/json-schema-runtime";

const read = file => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const pkg = JSON.parse(read("package.json"));
const repo = pkg.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
const manifest = JSON.parse(read("openclaw.plugin.json"));
const { schema } = manifest.channelConfigs[manifest.id];
const guides = readdirSync("docs").filter(f => f.endsWith(".md")).map(f => "docs/" + f);
const files = ["README.md", "CHANGELOG.md", "CONTRIBUTING.md", ...guides];
const anchors = new Map();
const links = [];
const documented = new Set();
let examples = 0;
let configs = 0;

function checkExample(file, token) {
  const where = file + " (" + token.text.slice(0, 68).replaceAll("\n", " ") + ")";
  let obj;
  try {
    obj = JSON.parse(token.text);
  } catch (cause) {
    throw new Error(where + " contains invalid JSON", { cause });
  }
  examples++;
  // Only channel fragments and the channel section of complete setups use
  // the plugin schema. Other examples have explicit Markdown fence tags.
  switch (token.lang) {
    case "json message":
      assert.equal(obj.channel, manifest.id, where);
      assert.ok(obj.action && obj.target, where);
      return;
    case "json binding":
      assert.equal(obj.match?.channel, manifest.id, where);
      assert.ok(obj.agentId, where);
      return;
    case "json openclaw":
      assert.ok(Object.keys(obj).every(k => ["commands", "approvals", "messages", "diagnostics"].includes(k)), where);
      return;
    case "json":
      break;
    default:
      assert.fail(where + " has an unknown example type " + token.lang);
  }
  const value = obj.channels?.[manifest.id] ?? obj;
  const result = validateJsonSchemaValue({ schema, value });
  assert.ok(result.ok, where + " " + result.errors?.map(e => e.text).join(", "));
  configs++;
}

for (const file of files) {
  const slugger = new GithubSlugger();
  const ids = new Set();
  anchors.set(file, ids);
  marked.walkTokens(marked.lexer(read(file)), token => {
    if (token.type === "heading") ids.add(slugger.slug(token.text.replaceAll("`", "")));
    if (token.type === "html") {
      for (const match of token.text.matchAll(/<a (?:name|id)="([^"]+)"/g)) ids.add(match[1]);
    }
    if (token.type === "link" || token.type === "image") links.push({ file, href: token.href });
    if (token.type === "codespan" && guides.includes(file)) {
      for (const key of token.text.split(/\W+/)) documented.add(key);
    }
    if (token.type === "code" && /^json\b/.test(token.lang)) checkExample(file, token);
  });
}

let internal = 0;
const linked = new Set();
for (const { file, href } of links) {
  const onMain = href.startsWith(repo + "/blob/main/");
  if (!onMain && /^(?:https?:|mailto:)/.test(href)) continue;
  const [relative, hash] = decodeURIComponent(href.replace(repo + "/blob/main/", "")).split("#");
  const target = onMain ? relative : relative ? path.join(path.dirname(file), relative) : file;
  assert.ok(!target.startsWith("../") && existsSync(target), file + " links to missing " + href);
  if (hash) assert.ok(anchors.get(target)?.has(hash), file + " links to missing anchor " + href);
  if (file === "docs/README.md") linked.add(target);
  internal++;
}
for (const guide of guides) {
  if (guide !== "docs/README.md") assert.ok(linked.has(guide), "Missing from documentation index: " + guide);
}

// Require each named field in prose or a table, even inside dynamic account,
// community and room maps. A JSON sample alone does not explain an option.
function checkFields(node, prefix = "") {
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    assert.ok(documented.has(key), "Undocumented configuration field " + prefix + key);
    checkFields(child, prefix + key + ".");
  }
  if (typeof node.additionalProperties === "object") checkFields(node.additionalProperties, prefix + "*.");
  for (const key of ["allOf", "anyOf", "oneOf"]) {
    for (const branch of node[key] ?? []) checkFields(branch, prefix);
  }
  if (node.items) checkFields(node.items, prefix);
}
checkFields(schema);
assert.ok(configs > 0, "No plugin configuration examples found");

// An unreleased checkout may still use the previous package number.
const version = read("CHANGELOG.md").match(/^## (\d+\.\d+\.\d+) — \d{4}-\d{2}-\d{2}$/m)?.[1];
assert.ok(version && semver.gte(pkg.version, version), "Check the latest dated release and package version");
for (const file of ["README.md", "docs/README.md"]) {
  assert.ok(read(file).includes("Published version " + version), file + " has a stale release label");
  for (const page of ["setup", "configuration"]) {
    const url = repo + "/blob/v" + version + "/docs/" + page + ".md";
    assert.ok(links.some(link => link.file === file && link.href === url), file + " needs a link to " + url);
  }
}
console.log(`Verified ${internal} internal links, ${examples} JSON examples, ${configs} channel configurations and release ${version}.`);
