// The package exports only the Tailwind source, not this finished stylesheet.
import "../../node_modules/basecoat-css/dist/basecoat.cdn.min.css";
import "./styles.css";
import "basecoat-css/basecoat";
import "basecoat-css/tabs";
import "basecoat-css/toast";

const $ = (id) => document.getElementById(id);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
let settings;
let listNames = {};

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
  settings = await api("GET", "/api/settings");
  const lists = await api("GET", "/api/lists");
  listNames = Object.fromEntries(lists.map(({ id, name }) => [id, name]));
  $("app").hidden = false;
  const tab = $(`tab-${location.hash.slice(1)}`);
  (tab ?? $("tab-devices")).click();
}

const panels = {
  devices: renderDevices,
  blocklists: renderLists,
  allow: () => renderDomains("allow"),
  deny: () => renderDomains("deny"),
  analytics: renderAnalytics,
  logs: () => renderLogs(),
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

/** The registrable part of a domain stands out, as the rest is often random. */
function domainName(domain) {
  const labels = domain.split(".");
  // Good enough for co.uk and the like, without the whole Public Suffix List.
  const size = /\.(co|com|net|org|gov|ac|edu)\.[a-z]{2}$/.test(domain) ? 3 : 2;
  const rest = labels.slice(0, -size).join(".");
  return el(
    "span",
    { class: "name" },
    ...(rest ? [el("span", { class: "muted" }, `${rest}.`)] : []),
    labels.slice(-size).join("."),
  );
}

const reasonName = (reason) =>
  ({ allowlist: "Allowlist", denylist: "Denylist" })[reason] ?? listNames[reason] ?? reason;

/** Fills the device filters and keeps what is selected. */
async function renderDeviceFilters() {
  const names = await api("GET", "/api/devices");
  for (const select of $$("[data-devices]")) {
    const { value } = select;
    select.replaceChildren(new Option("All devices", ""), ...names.map((name) => new Option(name, name)));
    select.value = names.includes(value) ? value : "";
  }
}

async function renderAnalytics() {
  await renderDeviceFilters();
  const hours = Number($("range").value);
  const query = new URLSearchParams({ hours, device: $("stats-device").value });
  const data = await busy($("analytics"), () => api("GET", `/api/stats?${query}`));
  const sum = (key) => data.series.reduce((total, row) => total + row[key], 0);
  const [total, blocked] = [sum("total"), sum("blocked")];
  $("total").textContent = number(total);
  $("blocked").textContent = number(blocked);
  $("share").textContent = `${(total ? (blocked / total) * 100 : 0).toFixed(1)}%`;
  drawChart(data.series, hours);
  const count = (label, hits, state = "") =>
    el("li", { class: `row ${state}` }, label, el("span", { class: "muted" }, number(hits)));
  const list = (id, rows, label, state) =>
    fill(
      $(id),
      rows.map(({ name, hits }) => count(label(name), hits, state)),
      "No data yet.",
    );
  const text = (value) => el("span", { class: "name" }, value);
  list("top-allowed", data.allowed, domainName);
  list("top-blocked", data.blocked, domainName, "blocked");
  list("top-reasons", data.reasons, (reason) => text(reasonName(reason)));
  list("top-devices", data.devices, text);
}

let points = [];
function drawChart(series, hours) {
  const daily = hours > 48;
  const size = daily ? 24 : 1;
  const now = Math.floor(Date.now() / 3_600_000);
  points = Array.from({ length: hours / size }, (_, i) => ({
    at: (now - (hours / size - 1 - i) * size) * 3_600_000,
    total: 0,
    blocked: 0,
  }));
  for (const row of series) {
    const point = points[points.length - 1 - Math.floor((now - row.hour) / size)];
    if (!point) continue;
    point.total += row.total;
    point.blocked += row.blocked;
  }
  const format = new Intl.DateTimeFormat("en", daily ? { day: "numeric", month: "short" } : { timeStyle: "short" });
  for (const point of points) point.label = format.format(point.at);

  const highest = Math.max(1, ...points.map(({ total }) => total));
  const x = (i) => (i / (points.length - 1)) * 100;
  const y = (value) => 99 - (value / highest) * 95;
  const line = (key) =>
    points
      .map((point, i) => {
        if (!i) return `M0 ${y(point[key])}`;
        const middle = (x(i - 1) + x(i)) / 2;
        return `C${middle} ${y(points[i - 1][key])} ${middle} ${y(point[key])} ${x(i)} ${y(point[key])}`;
      })
      .join("");
  const path = (name, d) => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", "path");
    node.setAttribute("class", name);
    node.setAttribute("d", d);
    return node;
  };
  $("chart").firstElementChild.replaceChildren(
    ...["total", "blocked"].flatMap((key) => [
      path(`${key} area`, `${line(key)}L100 100L0 100Z`),
      path(`${key} line`, line(key)),
    ]),
    path("cursor", ""),
  );
  $("chart-start").textContent = points[0].label;
  $("chart-end").textContent = points.at(-1).label;
  readChart(null);
}

/** Shows the values at one point in time. */
let reading = null;
function readChart(i) {
  reading = i;
  const point = points[i];
  $("reading").hidden = !point;
  $("chart")
    .querySelector(".cursor")
    ?.setAttribute("d", point ? `M${(i / (points.length - 1)) * 100} 0V100` : "");
  if (!point) return;
  $("reading").replaceChildren(
    el("strong", {}, number(point.total)),
    " queries, ",
    el("strong", {}, number(point.blocked)),
    ` blocked · ${point.label}`,
  );
}

/** Dims what is on the page while new data loads. */
async function busy(container, work) {
  container.setAttribute("aria-busy", "true");
  try {
    return await work();
  } finally {
    container.removeAttribute("aria-busy");
  }
}

/** True if the list contains the domain or one above it. */
const covers = (list, domain) => list.some((rule) => domain === rule || domain.endsWith(`.${rule}`));

function logRow(row) {
  const [kind, label, done] = row.blocked ? ["allow", "Allow", "Allowlisted"] : ["deny", "Block", "Denylisted"];
  const change = button(label, async () => {
    await addDomain(kind, row.domain);
    toast("success", `${row.domain} is on the ${kind}list`);
  });
  const { onclick } = change;
  change.onclick = () => onclick().then(updateLogActions);
  Object.assign(change.dataset, { kind, label, done, domain: row.domain });
  const notes = [row.reason && reasonName(row.reason), row.hits > 1 && `${number(row.hits)}×`].filter(Boolean);
  return el(
    "li",
    { class: `row ${row.blocked ? "blocked" : ""}` },
    el(
      "div",
      { class: "grow" },
      domainName(row.domain),
      el("small", { class: "muted" }, [row.blocked ? "Blocked" : "Allowed", ...notes].join(" · ")),
    ),
    el(
      "div",
      { class: "from" },
      row.device,
      el("time", { class: "muted", title: new Date(row.at).toLocaleString() }, ago(row.at)),
    ),
    change,
  );
}

/** A domain that already is on the list needs no button. */
function updateLogActions() {
  for (const node of $$("#log-list button")) {
    const { kind, label, done, domain } = node.dataset;
    // The allowlist wins, so a domain on both lists is not blocked.
    node.disabled = covers(settings[kind], domain) && (kind === "allow" || !covers(settings.allow, domain));
    node.textContent = node.disabled ? done : label;
  }
}

async function renderLogs(more = false) {
  if (!more) await renderDeviceFilters();
  const offset = more ? $$("#log-list > .row").length : 0;
  const query = new URLSearchParams({
    q: $("logs-q").value,
    status: $("logs-status").value,
    device: $("logs-device").value,
    offset,
  });
  const rows = await busy($("log-list"), () => api("GET", `/api/logs?${query}`));
  if (more) $("log-list").append(...rows.map(logRow));
  else fill($("log-list"), rows.map(logRow), "Nothing found.");
  $("logs-more").hidden = rows.length < 100;
  updateLogActions();
}

async function renderSettings() {
  for (const id of ["blockMode", "upstream"]) $(id).value = settings[id];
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

for (const id of ["range", "stats-device"]) $(id).onchange = () => run(null, renderAnalytics);
$("chart").onpointermove = ({ clientX }) => {
  const { left, width } = $("chart").firstElementChild.getBoundingClientRect();
  readChart(Math.min(points.length - 1, Math.max(0, Math.round(((clientX - left) / width) * (points.length - 1)))));
};
$("chart").onpointerleave = () => readChart(null);
$("chart").onblur = () => readChart(null);
$("chart").onkeydown = ({ key }) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[key];
  if (step) readChart(Math.min(points.length - 1, Math.max(0, (reading ?? points.length - 1 - step) + step)));
};
onSubmit($("logs-form"), () => renderLogs());
for (const id of ["logs-device", "logs-status"]) $(id).onchange = () => run(null, renderLogs);
$("logs-more").onclick = () => run($("logs-more"), () => renderLogs(true));
onSubmit($("settings-form"), async () => {
  await save({
    blockMode: $("blockMode").value,
    upstream: $("upstream").value,
  });
  toast("success", "Saved");
});

void run(null, start);
