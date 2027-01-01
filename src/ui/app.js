// The package exports only the Tailwind source, not this finished stylesheet.
import "../../node_modules/basecoat-css/dist/basecoat.cdn.min.css";
import "./styles.css";
import "basecoat-css/basecoat";
import "basecoat-css/tabs";
import "basecoat-css/toast";

const $ = (id) => document.getElementById(id);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
let settings;

const dark = matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => document.documentElement.classList.toggle("dark", dark.matches);
dark.addEventListener("change", applyTheme);
applyTheme();

function toast(category, title, description) {
  // An open dialog covers the page. The popover that is shown last lies above the dialog.
  $("toaster").hidePopover();
  $("toaster").showPopover();
  $("toaster").toast({ category, title, description });
}

/** Runs `work` with the button off and shows what goes wrong. */
async function run(button, work) {
  if (button) button.disabled = true;
  try {
    await work();
  } catch (error) {
    toast("error", "That did not work", error.message);
  } finally {
    if (button) button.disabled = false;
  }
}

/** Runs `work` when the form is sent. */
function onSubmit(form, work) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void run(event.submitter, work);
  });
}

async function api(method, path, body) {
  // With this header, Access answers 401 instead of redirecting to the login.
  const headers = { "x-requested-with": "XMLHttpRequest", ...(body && { "content-type": "application/json" }) };
  const response = await fetch(path, { method, headers, ...(body && { body: JSON.stringify(body) }) });
  if (response.status === 401) throw new Error("You are not signed in. Reload the page.");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

const number = (n) => new Intl.NumberFormat("en").format(n);
const ago = (time) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 1440) return format.format(-Math.round(minutes / 60), "hour");
  return format.format(-Math.round(minutes / 1440), "day");
};

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value === "function") node[name] = value;
    else node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

const button = (label, work, variant = "outline") => {
  const node = el("button", { type: "button", class: "btn", "data-variant": variant, "data-size": "sm" }, label);
  node.onclick = () => run(node, work);
  return node;
};
const badge = (blocked) =>
  el(
    "span",
    { class: "badge", "data-variant": blocked ? "destructive" : "secondary" },
    blocked ? "Blocked" : "Allowed",
  );
const item = (title, text, ...actions) =>
  el(
    "article",
    { class: "item", "data-variant": "outline", "data-size": "sm" },
    el("section", {}, el("h3", {}, title), ...(text ? [el("p", {}, text)] : [])),
    el("aside", {}, ...actions),
  );
const fill = (container, rows, empty) =>
  container.replaceChildren(...(rows.length ? rows : [el("p", { class: "muted" }, empty)]));

async function start() {
  const { analytics } = await api("GET", "/api/session");
  for (const node of $$("[data-analytics]")) node.hidden = !analytics;
  settings = await api("GET", "/api/settings");
  $("app").hidden = false;
  const tab = $(`tab-${location.hash.slice(1)}`);
  (tab && !tab.hidden ? tab : $("tab-devices")).click();
}

const panels = {
  devices: renderDevices,
  blocklists: renderLists,
  allow: () => renderDomains("allow"),
  deny: () => renderDomains("deny"),
  analytics: renderAnalytics,
  logs: renderLogs,
  settings: renderSettings,
};

/** Name of the device whose address this browser uses for DNS. */
async function findConnection() {
  // KV can take a moment, so a miss gets a second try with a new name.
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = crypto.randomUUID();
    // The name does not exist. Only the lookup matters.
    await fetch(`https://${id}.adblock-dns.test/`, { signal: AbortSignal.timeout(5000) }).catch(() => {});
    const { device } = await api("GET", `/api/probe?id=${id}`);
    if (device) return device;
  }
  return null;
}

function showConnection(state, title, text) {
  $("connection").dataset.state = state;
  $("connection").querySelector("h2").textContent = title;
  $("connection").querySelector("p").textContent = text;
}

let checking = false;
async function renderConnection() {
  if (checking) return;
  checking = true;
  try {
    const device = await findConnection();
    if (device) showConnection("on", "This device is using Ad Block DNS.", `It is connected as “${device}”.`);
    else {
      showConnection(
        "off",
        "This device is not using Ad Block DNS.",
        "Install a profile, or turn off secure DNS in the browser if it uses a provider of its own.",
      );
    }
  } catch (error) {
    showConnection("", "The connection could not be checked.", error.message);
  } finally {
    checking = false;
  }
}
showConnection("", "Checking the connection…", "");

async function renderDevices() {
  void renderConnection();
  const names = await api("GET", "/api/devices");
  fill(
    $("device-list"),
    names.map((name) =>
      item(
        name,
        "",
        button("Remove", () => removeDevice(name)),
      ),
    ),
    "No devices yet.",
  );
}

async function removeDevice(name) {
  $("ask-title").textContent = `Remove ${name}?`;
  $("ask").returnValue = "";
  $("ask").showModal();
  await new Promise((resolve) => $("ask").addEventListener("close", resolve, { once: true }));
  if ($("ask").returnValue !== "yes") return;
  await api("DELETE", `/api/devices?name=${encodeURIComponent(name)}`);
  await renderDevices();
}

async function renderLists() {
  const lists = await api("GET", "/api/lists");
  const rows = lists.map(({ id, name, description, meta }) => {
    const toggle = el("input", { class: "input", type: "checkbox", role: "switch", "aria-label": name });
    toggle.checked = settings.lists.includes(id);
    toggle.onchange = async () => {
      const others = settings.lists.filter((other) => other !== id);
      // The first time, the Worker downloads the list before it answers.
      await run(toggle, () => save({ lists: toggle.checked ? [...others, id] : others }));
      await run(null, renderLists);
    };
    const state = meta
      ? `${number(meta.count)} domains, changed ${ago(Date.parse(meta.updatedAt))}`
      : "Not downloaded yet";
    return item(name, `${description} ${state}.`, toggle);
  });
  fill($("list-list"), rows, "No lists.");
}

async function save(change) {
  settings = await api("PUT", "/api/settings", change);
}

/** Puts a domain on one list and takes it off the other. */
async function addDomain(kind, domain) {
  const other = kind === "allow" ? "deny" : "allow";
  await save({ [kind]: [...settings[kind], domain], [other]: settings[other].filter((d) => d !== domain) });
}

async function renderDomains(kind) {
  const remove = async (domain) => {
    await save({ [kind]: settings[kind].filter((d) => d !== domain) });
    await renderDomains(kind);
  };
  fill(
    $$(`[data-list=${kind}]`)[0],
    settings[kind].map((domain) =>
      item(
        domain,
        "",
        button("Remove", () => remove(domain)),
      ),
    ),
    "Empty.",
  );
}

async function renderAnalytics() {
  const hours = Number($("range").value);
  const data = await api("GET", `/api/stats?hours=${hours}`);
  const sum = (key) => data.series.reduce((total, row) => total + row[key], 0);
  const total = sum("total");
  const share = total ? ` (${((sum("blocked") / total) * 100).toFixed(1)} %)` : "";
  $("totals").textContent = `${number(total)} queries, ${number(sum("blocked"))} blocked${share}`;
  drawChart(data.series, hours);
  renderCounts($("top-blocked"), data.topBlocked, "domain", "hits");
  renderCounts($("top-allowed"), data.topAllowed, "domain", "hits");
  renderCounts($("top-devices"), data.devices, "device", "total");
}

function drawChart(series, hours) {
  const size = hours > 48 ? 24 : 1;
  const now = Math.floor(Date.now() / 3_600_000);
  const buckets = Array.from({ length: hours / size }, () => ({ total: 0, blocked: 0 }));
  for (const row of series) {
    const bucket = buckets[buckets.length - 1 - Math.floor((now - row.hour) / size)];
    if (!bucket) continue;
    bucket.total += row.total;
    bucket.blocked += row.blocked;
  }
  const highest = Math.max(1, ...buckets.map(({ total }) => total));
  const width = 100 / buckets.length;
  const bar = (name, i, from, height) => {
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    const place = { class: name, x: (i + 0.15) * width, y: 100 - from - height, width: width * 0.7, height };
    for (const [key, value] of Object.entries(place)) rect.setAttribute(key, value);
    return rect;
  };
  $("chart").replaceChildren(
    ...buckets.flatMap(({ total, blocked }, i) => {
      const low = (blocked / highest) * 100;
      return [bar("blocked", i, 0, low), bar("allowed", i, low, (total / highest) * 100 - low)];
    }),
  );
}

function renderCounts(container, rows, label, value) {
  const bar = (row) => {
    const span = el("span");
    span.style.width = `${(row[value] / rows[0][value]) * 100}%`;
    return el("div", { class: "progress" }, span);
  };
  fill(
    container,
    rows.map((row) =>
      el(
        "div",
        { class: "count" },
        el("span", { class: "name" }, row[label]),
        el("span", { class: "muted" }, number(row[value])),
        bar(row),
      ),
    ),
    "No data yet.",
  );
}

async function renderLogs() {
  const query = new URLSearchParams({ q: $("logs-q").value, status: $("logs-status").value, limit: "200" });
  const rows = await api("GET", `/api/logs?${query}`);
  const line = (row) => {
    const text = [row.device, row.reason, `${number(row.hits)}×`, ago(row.last_seen)].filter(Boolean).join(" · ");
    const [kind, label] = row.blocked ? ["allow", "Allow"] : ["deny", "Block"];
    const change = button(label, async () => {
      await addDomain(kind, row.domain);
      toast("success", `${row.domain} is on the ${kind}list`);
    });
    return item(row.domain, text, badge(row.blocked), change);
  };
  fill($("log-list"), rows.map(line), "Nothing found.");
}

async function renderSettings() {
  for (const id of ["blockMode", "upstream", "retentionDays"]) $(id).value = settings[id];
  $("logAllowed").checked = settings.logAllowed;
}

$("tabs").addEventListener("click", (event) => {
  const tab = event.target.closest("[role=tab]");
  if (!tab) return;
  const name = tab.getAttribute("aria-controls");
  history.replaceState(null, "", `#${name}`);
  void run(null, panels[name]);
});

// Back from the system settings, the profile can be there or gone.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !$("app").hidden && !$("devices").hidden) void renderConnection();
});

onSubmit($("device-form"), async () => {
  const name = $("device-name").value;
  const { key } = await api("POST", "/api/devices", { name });
  $("device-form").reset();
  $("added-title").textContent = `${name} added`;
  $("address").value = `${location.origin}/dns-query/${key}`;
  $("profile").href = `/apple.mobileconfig?key=${key}`;
  $("added").showModal();
  await renderDevices();
});
const copy = async (text) => {
  await navigator.clipboard.writeText(text);
  toast("success", "Copied");
};
$("copy").onclick = () => run($("copy"), () => copy($("address").value));
$("copy-profile").onclick = () => run($("copy-profile"), () => copy($("profile").href));
$("close").onclick = () => $("added").close();
$("added").addEventListener("close", () => {
  $("address").value = "";
  $("profile").removeAttribute("href");
});

onSubmit($("test-form"), async () => {
  const verdict = await api("GET", `/api/test?domain=${encodeURIComponent($("test-domain").value)}`);
  const why = verdict.reason ? `${verdict.list ?? verdict.reason}, rule ${verdict.rule}` : "on no list";
  $("test-result").replaceChildren(badge(verdict.blocked), el("span", { class: "name" }, `${verdict.domain}: ${why}`));
});

for (const form of $$("form[data-add]")) {
  const kind = form.dataset.add;
  onSubmit(form, async () => {
    const before = settings[kind].length;
    await addDomain(kind, form.elements[0].value);
    if (settings[kind].length === before) throw new Error("The domain is invalid or already on the list");
    form.reset();
    await renderDomains(kind);
  });
}

$("refresh-lists").onclick = () =>
  run($("refresh-lists"), async () => {
    const { updated, unchanged, failed } = await api("POST", "/api/lists/refresh");
    for (const { id, error } of failed) toast("error", `${id} is not updated`, error);
    if (!failed.length) toast("success", `${updated.length} lists changed, ${unchanged.length} did not`);
    await renderLists();
  });

$("range").onchange = () => run(null, renderAnalytics);
onSubmit($("logs-form"), renderLogs);
onSubmit($("settings-form"), async () => {
  await save({
    blockMode: $("blockMode").value,
    upstream: $("upstream").value,
    retentionDays: Number($("retentionDays").value),
    logAllowed: $("logAllowed").checked,
  });
  toast("success", "Saved");
});

void run(null, start);
