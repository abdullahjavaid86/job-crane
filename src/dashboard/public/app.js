"use strict";

/* ---------- desktop app ---------- */
// Inside the Jobcrane app the window adds "JobcraneDesktop/<version> (mac|windows|linux)" to the user
// agent; the page then follows that OS's conventions (html.desktop in app.css).
{
  const m = /JobcraneDesktop\/[\w.-]+ \((mac|windows|linux)\)/.exec(navigator.userAgent);
  if (m) {
    document.documentElement.classList.add("desktop");
    document.documentElement.dataset.os = m[1];
  }
}

/* ---------- helpers ---------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
/** Links from job boards are untrusted: only http(s) may become an href. */
const safeHref = (u) => (/^https?:\/\//i.test(String(u ?? "")) ? esc(u) : "#");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

/* ---------- password lock ---------- */
const TOKEN_KEY = "jobcrane.token";
/** Protection state from /api/auth. The token lives in sessionStorage: one unlock per tab. */
const auth = {
  enabled: false,
  policy: null,
  token: null,
  locked: false,
  devtoolsAllowed: false,
};
try {
  auth.token = sessionStorage.getItem(TOKEN_KEY);
} catch {
  auth.token = null;
}

function saveToken(token) {
  auth.token = token;
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Private mode without storage: the tab stays unlocked until it is closed or reloaded.
  }
}

/** Browser-loaded URLs (links, images, the live log) carry the token as ?t=. */
const authedUrl = (url) =>
  auth.token ? `${url}${url.includes("?") ? "&" : "?"}t=${encodeURIComponent(auth.token)}` : url;

class ApiError extends Error {
  constructor(message, data) {
    super(message);
    this.data = data;
  }
}

async function api(path, method = "GET", body, signal, confirmed = false) {
  const init = { method, headers: {}, signal };
  if (auth.token) init.headers.authorization = `Bearer ${auth.token}`;
  if (body instanceof Blob) {
    init.headers["content-type"] = "application/pdf";
    init.body = body;
  } else if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (data.code === "locked") showLock();
  if (data.code === "confirm" && !confirmed) {
    if (await promptConfirm()) return api(path, method, body, signal, true);
    throw new ApiError("Not saved: the password was not entered.", data);
  }
  if (data.code === "no_cv") cvRequired();
  throw new ApiError(data.error || `Request failed (${res.status})`, data);
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2400);
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied ${what}`);
  } catch {
    toast("Copy failed. Select the text and copy it by hand.");
  }
}

function fmtWhen(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleString([], {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtRelative(iso) {
  if (!iso) return "";
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const unit =
    abs < 3.6e6
      ? [Math.round(diff / 6e4), "minute"]
      : abs < 8.64e7
        ? [Math.round(diff / 3.6e6), "hour"]
        : [Math.round(diff / 8.64e7), "day"];
  return new Intl.RelativeTimeFormat([], { numeric: "auto" }).format(unit[0], unit[1]);
}

function fmtDuration(run) {
  if (!run.endedAt) return "";
  const s = Math.round((new Date(run.endedAt) - new Date(run.startedAt)) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

const STATUS_LABEL = {
  applied: "Applied",
  needs_manual: "Needs you",
  login_required: "Login needed",
  failed: "Failed",
  skipped: "Skipped",
  queued: "Queued",
  running: "Running",
  succeeded: "Finished",
  stopped: "Stopped",
};
const pill = (status, label) =>
  `<span class="pill ${esc(status)}">${esc(label ?? STATUS_LABEL[status] ?? status)}</span>`;

const COMMAND_HELP = {
  run: "Search, score and apply in one go.",
  profile: "Re-read your CV and instructions.",
  search: "Fetch new postings from the job boards.",
  match: "Score new postings against your profile.",
  apply: "Fill applications for queued jobs.",
  cv: "Write tailored CVs for the top queued jobs.",
  report: "Summarise jobs and applications.",
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
function describeCron(expr) {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return expr;
  const [m, h, dom, mon, dow] = f;
  const time =
    /^\d+$/.test(m) && /^\d+$/.test(h) ? `${h.padStart(2, "0")}:${m.padStart(2, "0")}` : null;
  if (time && dom === "*" && mon === "*") {
    if (dow === "*") return `Every day at ${time}`;
    if (dow === "1-5") return `Weekdays at ${time}`;
    if (/^[0-6](,[0-6])*$/.test(dow))
      return `${dow
        .split(",")
        .map((d) => DAYS[Number(d)])
        .join(", ")} at ${time}`;
  }
  let n;
  if (m === "0" && (n = /^\*\/(\d+)$/.exec(h)) && dom === "*" && mon === "*" && dow === "*")
    return `Every ${n[1]} hours`;
  if ((n = /^\*\/(\d+)$/.exec(m)) && h === "*" && dom === "*" && mon === "*" && dow === "*")
    return `Every ${n[1]} minutes`;
  return expr;
}

/* ---------- state ---------- */
const state = {
  meta: null,
  summary: null,
  profile: null,
  applications: [],
  /** Jobs table query (filters, sort, page); restored from localStorage on load. */
  jobs: null,
  /** The page of jobs on screen: { items, total, page, pages, pageSize, sources }. */
  jobPage: null,
  /** The job open in the details sheet. */
  kitJob: null,
  notes: new Map(),
  runsPage: 1,
  viewedRunId: null,
  /** Whether this page load already sent the user to the CV upload. */
  cvPrompted: false,
  live: {
    id: null,
    es: null,
    log: "",
    progress: "",
    question: null,
    run: null,
  },
};

/* ---------- live run stream (shared by every page) ---------- */
function watchRun(id) {
  const live = state.live;
  if (live.id === id && live.es) return;
  live.es?.close();
  Object.assign(live, {
    id,
    es: null,
    log: "",
    progress: "",
    question: null,
    run: null,
  });
  const es = new EventSource(authedUrl(`/api/runs/${id}/events`));
  live.es = es;
  es.addEventListener("message", (m) => {
    const e = JSON.parse(m.data);
    if (e.type === "snapshot") {
      live.log = e.log;
      live.question = e.question;
      live.run = e.run;
      renderConsole(true);
    } else if (e.type === "line") {
      live.log += `${e.text}\n`;
      live.progress = "";
      appendLog(`${e.text}\n`);
    } else if (e.type === "progress") {
      live.progress = e.text;
      renderProgress();
    } else if (e.type === "ask") {
      live.question = e.question;
      live.log += `? ${e.question}\n`;
      appendLog(`? ${e.question}\n`);
    } else if (e.type === "answered") {
      live.question = null;
      const line = `> ${e.answer || "(Enter)"}\n`;
      live.log += line;
      appendLog(line);
    } else if (e.type === "status") {
      live.run = e.run;
      if (e.run.status !== "running") {
        es.close();
        live.es = null;
        live.question = null;
        live.progress = "";
        toast(`Run #${e.run.id} ${STATUS_LABEL[e.run.status].toLowerCase()}`);
        refreshSummary();
        if (current() === "runs") renderRunHistory();
      }
      renderConsole(false);
    }
    renderAskBanner();
  });
  es.addEventListener("error", () => {
    if (es.readyState === EventSource.CLOSED || live.run?.status !== "running") {
      es.close();
      if (live.es === es) live.es = null;
    }
  });
}

async function answer(text) {
  const id = state.live.id;
  if (!id) return;
  try {
    await api(`/api/runs/${id}/answer`, "POST", { answer: text });
  } catch (err) {
    toast(err.message);
  }
}

const QUICK_ANSWERS = (q) =>
  /\[y\]/.test(q)
    ? [
        ["y", "Submit", "primary"],
        ["n", "Leave it open", ""],
        ["s", "Skip job", ""],
      ]
    : [
        ["", "Done, continue", "primary"],
        ["s", "Move on", ""],
      ];

function answerButtons(q) {
  return QUICK_ANSWERS(q)
    .map(
      ([v, label, cls]) =>
        `<button type="button" class="${cls}" data-answer="${esc(v)}">${label}</button>`,
    )
    .join("");
}

function renderAskBanner() {
  const b = $("#ask-banner");
  const q = state.live.question;
  if (!q || current() === "runs") {
    b.hidden = true;
    return;
  }
  b.hidden = false;
  b.innerHTML = `<p><b>The bot is waiting for you.</b> ${esc(q)}</p>
    <div class="row">${answerButtons(q)}<a class="btn" href="#/runs">Open the log</a></div>`;
}

/* ---------- 3D pipeline funnel ---------- */
const funnel = {
  raf: 0,
  particles: [],
  ctx: null,
  canvas: null,
  w: 0,
  h: 0,
  room: 0,
  yaw: 0,
  px: 0,
  py: 0,
  ro: null,
};

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function buildParticles(stages) {
  const total = stages.reduce((n, s) => n + s.count, 0) || 1;
  const scale = Math.min(1, 900 / total);
  const parts = [];
  for (const s of stages) {
    const n = s.count > 0 ? Math.max(8, Math.round(s.count * scale)) : 0;
    for (let i = 0; i < n; i++) {
      parts.push({
        stage: s,
        theta: Math.random() * Math.PI * 2,
        y: s.y + (Math.random() - 0.5) * s.band,
        jitter: 0.86 + Math.random() * 0.2,
        speed: (0.15 + Math.random() * 0.35) * (Math.random() < 0.5 ? 1 : -1),
        size: 0.6 + Math.random() * 1.1,
      });
    }
  }
  return parts;
}

const funnelRadius = (y) => 0.12 + 0.88 * Math.pow((y + 1) / 2, 1.5);

function drawFunnel(t) {
  const { ctx, w, h } = funnel;
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  const dark = isDark();
  ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
  // Side by side, the funnel fills the right half (the caption keeps to the left 48%); stacked, it
  // fits the space above the caption. Either way the two never overlap.
  let S;
  let cx;
  let cy;
  if (funnel.side) {
    // The tilted top rim rises about 1.3 S above the centre and the tip ends about 1 S below:
    // centre a little low so both stay inside the card.
    const half = w / 2;
    S = Math.min(half * 0.4, h * 0.32);
    cx = half + half / 2;
    cy = h * 0.5 + S * 0.2;
  } else {
    const room = funnel.room || h;
    S = Math.min(w * 0.28, room * 0.31);
    cx = w * 0.5;
    cy = 22 + room * 0.52;
  }
  const yaw = funnel.yaw + funnel.px * 0.5;
  const pitch = 0.42 + funnel.py * 0.18;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const project = (x, y, z) => {
    const rx = x * cosY - z * sinY;
    const rz = x * sinY + z * cosY;
    const ry = y * cosP - rz * sinP;
    const depth = y * sinP + rz * cosP;
    const p = 3 / (3 + depth);
    return { x: cx + rx * S * p, y: cy - ry * S * p, p, depth };
  };

  ctx.lineWidth = 1;
  for (const y of [1, 0.5, 0, -0.5, -0.9]) {
    const r = funnelRadius(y);
    ctx.beginPath();
    for (let a = 0; a <= 64; a++) {
      const th = (a / 64) * Math.PI * 2;
      const q = project(r * Math.cos(th), y, r * Math.sin(th));
      if (a) ctx.lineTo(q.x, q.y);
      else ctx.moveTo(q.x, q.y);
    }
    ctx.strokeStyle = dark ? "rgba(127,166,255,0.10)" : "rgba(47,84,150,0.14)";
    ctx.stroke();
  }

  const drawn = funnel.particles.map((pt) => {
    const th = pt.theta + t * 0.00012 * pt.speed * (pt.stage.spin ?? 1);
    const flare = pt.stage.flare ?? 1;
    const r =
      funnelRadius(pt.y) * pt.jitter * flare +
      (flare > 1 ? 0.04 * Math.sin(t * 0.0004 + pt.theta * 3) : 0);
    return { pt, q: project(r * Math.cos(th), pt.y, r * Math.sin(th)) };
  });
  drawn.sort((a, b) => b.q.depth - a.q.depth);
  for (const { pt, q } of drawn) {
    const alpha = Math.max(0.12, Math.min(1, 0.35 + (1 - q.depth) * 0.45)) * pt.stage.alpha;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = pt.stage.color;
    ctx.beginPath();
    ctx.arc(q.x, q.y, pt.size * q.p * (pt.stage.glow ? 2.1 : 1.4), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
}

function loop(t) {
  funnel.yaw = t * 0.00008;
  drawFunnel(t);
  funnel.raf = requestAnimationFrame(loop);
}

function startFunnel(canvas, stages) {
  stopFunnel();
  funnel.canvas = canvas;
  funnel.ctx = canvas.getContext("2d");
  funnel.particles = buildParticles(stages);
  const resize = () => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    funnel.w = r.width;
    funnel.h = r.height;
    // Wide cards: text on the left, the funnel large on the right. Narrow: funnel above the text.
    funnel.side = r.width >= 560;
    canvas.parentElement.classList.toggle("side", funnel.side);
    const caption = canvas.parentElement.querySelector(".funnel-caption");
    funnel.room = Math.max(160, r.height - (caption ? caption.offsetHeight + 34 : 0) - 18);
    canvas.width = Math.round(r.width * dpr);
    canvas.height = Math.round(r.height * dpr);
    funnel.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (reducedMotion.matches) drawFunnel(0);
  };
  funnel.ro = new ResizeObserver(resize);
  funnel.ro.observe(canvas);
  resize();
  canvas.parentElement.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    funnel.px = (e.clientX - r.left) / r.width - 0.5;
    funnel.py = (e.clientY - r.top) / r.height - 0.5;
    if (reducedMotion.matches) drawFunnel(0);
  });
  if (reducedMotion.matches) drawFunnel(0);
  else funnel.raf = requestAnimationFrame(loop);
}

function stopFunnel() {
  cancelAnimationFrame(funnel.raf);
  funnel.raf = 0;
  funnel.ro?.disconnect();
  funnel.ro = null;
  funnel.ctx = null;
}

document.addEventListener("visibilitychange", () => {
  if (document.hidden) cancelAnimationFrame(funnel.raf);
  else if (funnel.ctx && !reducedMotion.matches) funnel.raf = requestAnimationFrame(loop);
});

/* ---------- task form (shared by runs and schedules) ---------- */
function taskFields(task) {
  const c = task.command;
  const parts = [];
  const sources = task.sources ?? [];
  if (c === "run" || c === "search") {
    parts.push(`<fieldset><legend>Job boards <span class="muted small">(none picked means all that are set up; <a href="#/settings/sites">set up more</a>)</span></legend><div class="chips">
      ${state.meta.sources
        .map((s) =>
          s.setup === "ready"
            ? `<label class="chip"><input type="checkbox" name="sources" value="${esc(s.name)}" ${sources.includes(s.name) ? "checked" : ""}><span>${esc(s.name)}${s.needsBrowser ? " (browser)" : ""}</span></label>`
            : `<label class="chip chip-off" title="Add ${s.setup === "needs_key" ? "an API key" : "companies"} in Settings, Job sites"><input type="checkbox" name="sources" value="${esc(s.name)}" disabled><span>${esc(s.name)} (needs setup)</span></label>`,
        )
        .join("")}</div></fieldset>`);
    parts.push(`<div class="fields">
      <label class="field"><span>Jobs per board</span><input type="number" name="limit" min="1" max="1000" value="${task.limit ?? 100}"></label>
    </div>
    <label class="check"><input type="checkbox" name="browser" ${task.browser ? "checked" : ""}><span>Include browser boards<small>Indeed and Toptal open a real browser window.</small></span></label>`);
  }
  if (c === "run" || c === "apply" || c === "match" || c === "cv") {
    const label =
      c === "match" ? "Most jobs to score" : c === "cv" ? "How many CVs" : "Most applications";
    parts.push(
      `<div class="fields"><label class="field"><span>${label}</span><input type="number" name="max" min="1" max="500" placeholder="${c === "cv" ? "5" : "No limit"}" value="${task.max ?? ""}"></label></div>`,
    );
  }
  if (c === "run")
    parts.push(
      `<label class="check"><input type="checkbox" name="apply" ${task.apply !== false ? "checked" : ""}><span>Apply after scoring<small>Turn off to only search and score.</small></span></label>`,
    );
  if (c === "run" || c === "apply")
    parts.push(
      `<label class="check"><input type="checkbox" name="auto" ${task.auto ? "checked" : ""}><span>Submit without asking<small>Off: the bot fills each form and asks you before sending it.</small></span></label>`,
    );
  if (c === "profile" || c === "cv")
    parts.push(
      `<label class="check"><input type="checkbox" name="force" ${task.force ? "checked" : ""}><span>${c === "profile" ? "Re-read even if nothing changed" : "Rewrite CVs that already exist"}</span></label>`,
    );
  return parts.join("") || `<p class="muted small">No options for this one.</p>`;
}

function commandPicker(selected, name = "command") {
  return `<div class="commands" role="radiogroup" aria-label="What to run">${state.meta.commands
    .map(
      ({ command, label }) =>
        `<label class="command"><input type="radio" name="${name}" value="${command}" ${command === selected ? "checked" : ""}><span><b>${esc(label)}</b><small>${esc(COMMAND_HELP[command] ?? "")}</small></span></label>`,
    )
    .join("")}</div>`;
}

function readTask(form) {
  const fd = new FormData(form);
  const command = fd.get("command");
  const num = (k) => (fd.get(k) ? Number(fd.get(k)) : null);
  const on = (k) => fd.get(k) === "on";
  const sources = fd.getAll("sources");
  switch (command) {
    case "run":
      return {
        command,
        sources,
        browser: on("browser"),
        limit: num("limit") ?? 100,
        auto: on("auto"),
        max: num("max"),
        apply: on("apply"),
      };
    case "search":
      return {
        command,
        sources,
        browser: on("browser"),
        limit: num("limit") ?? 100,
      };
    case "profile":
      return { command, force: on("force") };
    case "match":
      return { command, max: num("max") };
    case "apply":
      return { command, auto: on("auto"), max: num("max") };
    case "cv":
      return { command, max: num("max"), force: on("force") };
    default:
      return { command };
  }
}

function taskSummary(task) {
  const label = state.meta.commands.find((c) => c.command === task.command)?.label ?? task.command;
  const bits = [];
  if (task.sources?.length) bits.push(task.sources.join(", "));
  if (task.max) bits.push(`max ${task.max}`);
  if (task.auto) bits.push("submits without asking");
  if (task.command === "run" && task.apply === false) bits.push("no applying");
  return bits.length ? `${label} (${bits.join("; ")})` : label;
}

async function startRun(task, interactive = true) {
  try {
    const { run } = await api("/api/runs", "POST", { task, interactive });
    state.viewedRunId = run.id;
    watchRun(run.id);
    toast(`Started run #${run.id}`);
    await refreshSummary();
    location.hash = "#/runs";
  } catch (err) {
    toast(err.message);
  }
}

/* ---------- views ---------- */
const current = () => (location.hash.replace(/^#\//, "") || "overview").split("/")[0];

/** Why nothing can be started right now, or null. Only one bot run may go at a time. */
function busyReason() {
  const s = state.summary;
  if (s?.cv && !s.cv.present) return "Upload your CV first.";
  if (s?.activeRun)
    return `Run #${s.activeRun.id} is going. Stop it or wait for it to finish before starting another.`;
  if (s?.lockedBy)
    return `A "${s.lockedBy.command}" run started from a terminal is going. Wait for it to finish.`;
  return null;
}

/** Disable every start control while a run is going, and say why. */
function syncBusy() {
  const reason = busyReason();
  for (const b of $$("[data-start]")) {
    b.disabled = Boolean(reason);
    b.title = reason ?? "";
  }
  const running = Boolean(state.summary?.activeRun || state.summary?.lockedBy);
  for (const b of $$("[data-signin], [data-download-browser]")) {
    b.disabled = running;
    b.title = running ? "Wait for the current run to finish." : "";
  }
  for (const n of $$(".busy-note")) {
    n.hidden = !reason;
    n.textContent = reason ?? "";
  }
}

async function refreshSummary() {
  if (auth.locked) return;
  try {
    state.summary = await api("/api/summary");
  } catch {
    return;
  }
  renderCvBanner();
  if (!state.summary.cv.present && !state.cvPrompted) {
    state.cvPrompted = true;
    cvRequired();
  }
  const active = state.summary.activeRun;
  $("#live-dot").hidden = !(active || state.summary.lockedBy);
  if (active && state.live.id !== active.id) watchRun(active.id);
  syncBusy();
}

async function viewOverview(view) {
  const [summary, waiting] = await Promise.all([api("/api/summary"), fetchWaiting()]);
  state.summary = summary;
  const runsData = await api("/api/runs?limit=5");
  const scored = summary.matched;
  const stages = [
    {
      key: "seen",
      label: "Jobs seen",
      hint: "Every posting fetched from the boards",
      count: Math.max(0, summary.jobs - summary.rejected - scored),
      color: cssVar("--seen"),
      y: 0.92,
      band: 0.16,
      alpha: 0.7,
    },
    {
      key: "rejected",
      label: "Filtered out",
      hint: "Pay, region, applicants, AI-training gigs",
      count: summary.rejected,
      color: cssVar("--skipped"),
      y: 0.62,
      band: 0.26,
      alpha: 0.45,
      flare: 1.45,
      spin: 0.6,
    },
    {
      key: "scored",
      label: "Scored",
      hint: "Read and rated against your CV",
      count: Math.max(0, scored - summary.queued - summary.applications),
      color: cssVar("--accent"),
      y: 0.12,
      band: 0.34,
      alpha: 0.85,
    },
    {
      key: "queued",
      label: "Queued to apply",
      hint: `Score ${summary.minScore} or better`,
      count: summary.queued,
      color: cssVar("--needs"),
      y: -0.42,
      band: 0.18,
      alpha: 1,
      glow: true,
    },
    {
      key: "applied",
      label: "Applied",
      hint: "Sent, by you or the bot",
      count: summary.applied,
      color: cssVar("--applied"),
      y: -0.82,
      band: 0.1,
      alpha: 1,
      glow: true,
    },
  ];
  const headline =
    summary.needsYou > 0
      ? `${summary.applied} applied, ${summary.needsYou} waiting on you`
      : `${summary.applied} applied so far`;
  const next = summary.nextSchedule
    ? `Next scheduled run: ${esc(summary.nextSchedule.name)}, ${esc(fmtRelative(summary.nextSchedule.at))}.`
    : "No schedules yet.";

  view.innerHTML = `
  <div class="overview">
    <div class="funnel">
      <canvas id="funnel-canvas" role="img" aria-label="Pipeline: ${summary.jobs} jobs seen, ${summary.rejected} filtered out, ${scored} scored, ${summary.queued} queued, ${summary.applied} applied"></canvas>
      <div class="funnel-caption">
        <h1>${esc(headline)}</h1>
        <p>${summary.queued} queued at score ${summary.minScore} or better. ${next}</p>
      </div>
    </div>
    <div class="panel legend">
      ${stages
        .map(
          (s) =>
            `<div class="legend-row" style="--c:${s.color}"><i></i><div><span>${esc(s.label)}</span><small>${esc(s.hint)}</small></div><b>${s.key === "seen" ? summary.jobs : s.key === "scored" ? scored : s.count}</b></div>`,
        )
        .join("")}
    </div>
    <div class="panel" id="waiting">${waitingPanel(waiting)}</div>
    <div class="stack">
      <div class="panel">
        <h2>Start a run</h2>
        <p class="muted small" style="margin:-6px 0 14px">The bot asks you here before submitting anything.</p>
        <div class="row">
          <button class="primary" data-start data-quick='{"command":"run"}'>Full pipeline</button>
          <button data-start data-quick='{"command":"run","apply":false}'>Search and score</button>
          <button data-start data-quick='{"command":"apply"}'>Apply to queued</button>
          <button data-start data-quick='{"command":"cv"}'>Tailor CVs</button>
        </div>
        <p class="busy-note small muted" style="margin-top:10px" hidden></p>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Recent runs</h2><a href="#/runs" class="small">All runs</a></div>
        <div class="list">${runsData.runs.length ? runsData.runs.map(runItem).join("") : `<div class="empty">No runs yet. Start one above.</div>`}</div>
      </div>
    </div>
  </div>`;
  startFunnel($("#funnel-canvas"), stages);
}

/* ---------- waiting on you: three at a time, paged by cursor ---------- */
const WAITING_PAGE = 3;
// The page shown (its query) and the position of its first item, kept across reloads of the
// overview so acting on an item stays on the same page.
const waitingState = { query: "", start: 1 };

async function fetchWaiting() {
  const page = await api(`/api/applications${waitingState.query ? `?${waitingState.query}` : ""}`);
  if (page.items.length || !waitingState.query) return page;
  // Every item on this page was resolved: back to the newest.
  Object.assign(waitingState, { query: "", start: 1 });
  return api("/api/applications");
}

async function pageWaiting(direction, cursor) {
  const shown = $$("#waiting .item").length;
  waitingState.query = `${direction === "next" ? "after" : "before"}=${encodeURIComponent(cursor)}`;
  waitingState.start =
    direction === "next"
      ? waitingState.start + shown
      : Math.max(1, waitingState.start - WAITING_PAGE);
  const page = await api(`/api/applications?${waitingState.query}`);
  // Back at the newest page: show it as the first page, so new items appear on reload.
  if (!page.prev) Object.assign(waitingState, { query: "", start: 1 });
  $("#waiting").innerHTML = waitingPanel(page);
}

const waitingButton = (direction, label, cursor) =>
  iconButton(
    direction,
    label,
    `data-waiting-page="${direction}" data-cursor="${esc(cursor ?? "")}" ${cursor ? "" : "disabled"}`,
  );

function waitingPanel(page) {
  const { start } = waitingState;
  const end = start + page.items.length - 1;
  const count = start === end ? `${start} of ${page.total}` : `${start}–${end} of ${page.total}`;
  const head =
    page.total > page.items.length || waitingState.query
      ? `<div class="cursor-pager">${waitingButton("prev", "Newer", page.prev)}<span class="pager-count muted small">${count}</span>${waitingButton("next", "Older", page.next)}</div>`
      : page.total
        ? `<span class="muted small">${page.total} open</span>`
        : "";
  return `<div class="panel-head"><h2>Waiting on you</h2>${head}</div>
    <div class="list">${page.items.length ? page.items.map(applicationItem).join("") : `<div class="empty">Nothing waiting on you. Queued jobs are on the <a href="#/jobs">Jobs</a> page.</div>`}</div>`;
}

function applicationItem(a) {
  const actions = [
    ["applied", "I applied", "primary"],
    ["failed", "Back in the queue", ""],
    ["skipped", "Skip", ""],
  ].filter(([s]) => s !== a.status);
  return `<article class="item">
    <div class="item-head"><span class="item-title">${esc(a.title)}</span>${pill(a.status)}</div>
    <div class="meta"><span>${esc(a.company)}</span><span>${esc(a.source)}</span>${a.score !== null ? `<span>Score ${a.score}</span>` : ""}<span>${esc(fmtWhen(a.at))}</span></div>
    <div class="note">${esc(a.notes)}</div>
    <div class="row">
      ${a.url ? `<a class="btn" href="${safeHref(a.url)}" target="_blank" rel="noopener">Open application</a>` : ""}
      ${a.coverLetterPath ? `<a class="btn" href="${esc(authedUrl(`/api/file?path=${encodeURIComponent(a.coverLetterPath)}`))}" target="_blank" rel="noopener">Cover letter</a>` : ""}
      ${a.cvUrl ? `<a class="btn" href="${esc(authedUrl(a.cvUrl))}" target="_blank" rel="noopener">Tailored CV</a>` : ""}
      ${actions.map(([s, label, cls]) => `<button class="${cls}" data-status="${s}" data-job="${esc(a.jobId)}">${label}</button>`).join("")}
    </div>
    ${a.screenshot ? `<details><summary>Screenshot</summary><img class="shot" loading="lazy" alt="The application page when the bot stopped" src="${esc(authedUrl(`/api/file?path=${encodeURIComponent(a.screenshot)}`))}"></details>` : ""}
  </article>`;
}

function runItem(r) {
  const status = r.status === "skipped" ? pill("skipped", "Skipped") : pill(r.status);
  return `<button class="item run-link quiet" data-run="${r.id}" style="text-align:left;justify-content:stretch;height:auto;white-space:normal;padding:12px 0;border-radius:0;display:grid">
    <span class="item-head"><span class="item-title">#${r.id} ${esc(taskSummary(r.task))}</span>${status}</span>
    <span class="meta"><span>${r.trigger === "schedule" ? "Scheduled" : "Started by you"}</span><span>${esc(fmtWhen(r.startedAt))}</span>${fmtDuration(r) ? `<span>${fmtDuration(r)}</span>` : ""}</span>
  </button>`;
}

/* jobs */
const JOB_QUERY_KEY = "jobcrane.jobs";
const JOB_DEFAULTS = {
  view: "queued",
  q: "",
  source: "",
  status: "",
  minScore: "",
  sort: "score",
  dir: "desc",
  page: 1,
  pageSize: 25,
};
/** [key, label, kind]; kind picks the default direction and how the direction is worded. */
const JOB_SORTS = [
  ["score", "Score", "number"],
  ["title", "Title", "text"],
  ["company", "Company", "text"],
  ["board", "Board", "text"],
  ["applicants", "Applicants", "number"],
  ["pay", "Pay", "number"],
  ["scored", "Date scored", "date"],
  ["status", "Status", "text"],
];
const sortKind = (key) => JOB_SORTS.find((s) => s[0] === key)?.[2] ?? "number";
const defaultDir = (key) => (sortKind(key) === "text" ? "asc" : "desc");
function dirLabel(key, dir) {
  const words = {
    text: ["A to Z", "Z to A"],
    number: ["Low to high", "High to low"],
    date: ["Oldest first", "Newest first"],
  }[sortKind(key)];
  return dir === "asc" ? words[0] : words[1];
}

function loadJobQuery() {
  try {
    const saved = JSON.parse(localStorage.getItem(JOB_QUERY_KEY) || "{}");
    return { ...JOB_DEFAULTS, ...saved };
  } catch {
    return { ...JOB_DEFAULTS };
  }
}
function saveJobQuery() {
  try {
    localStorage.setItem(JOB_QUERY_KEY, JSON.stringify(state.jobs));
  } catch {
    // Private windows can refuse storage; the page still works without it.
  }
}
const filtersActive = () => {
  const q = state.jobs;
  return Boolean(q.q.trim() || q.source || q.status || q.minScore !== "");
};

function fitText(m) {
  if (!m.eligible) return m.eligibilityReason;
  if (m.qualifies) return "Fits your rules";
  return [
    m.rateCheck === "fail" ? "pay below your floor" : "",
    !m.employmentTypeOk ? "employment type" : "",
    !m.workModeOk ? "work mode" : "",
    m.score < (state.summary?.minScore ?? 70) ? `score under ${state.summary?.minScore ?? 70}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

const jobStatusLabel = (m) =>
  m.applicationStatus === "failed"
    ? "Failed, retries next run"
    : m.applicationStatus
      ? STATUS_LABEL[m.applicationStatus]
      : m.qualifies
        ? "Queued"
        : "Not queued";
const jobStatusPill = (m) =>
  m.applicationStatus
    ? pill(m.applicationStatus)
    : m.qualifies
      ? pill("queued")
      : `<span class="muted">Not queued</span>`;

function jobRow(m) {
  const rate = m.estimatedHourlyUsd
    ? `$${Math.round(m.estimatedHourlyUsd)}/h`
    : m.rateCheck === "unknown"
      ? "Not stated"
      : m.rateCheck;
  const notes = m.noteCount
    ? `<span class="note-count">${m.noteCount} note${m.noteCount === 1 ? "" : "s"}</span>`
    : "";
  const ready = m.qualifies && [null, "failed", "login_required"].includes(m.applicationStatus);
  return `<tr>
    <td class="score-cell"><span class="score ${m.score >= 80 ? "hi" : ""}">${m.score}</span></td>
    <td><a class="job-title" href="${safeHref(m.applyUrl || m.url)}" target="_blank" rel="noopener">${esc(m.title)}</a>${notes}<div class="muted">${esc(m.company)}, ${esc(m.location)}</div></td>
    <td data-label="Board">${esc(m.source)}</td>
    <td data-label="Applicants">${m.applicants ?? "Unknown"}</td>
    <td data-label="Pay">${esc(rate)}</td>
    <td class="why" title="${esc(fitText(m))}"><span class="clamp">${esc(fitText(m))}</span></td>
    <td>${jobStatusPill(m)}</td>
    <td class="actions"><button data-kit="${esc(m.jobId)}" class="${ready ? "primary" : ""}" aria-label="Details for ${esc(m.title)}">Details</button></td>
  </tr>`;
}

function sortHeader(key, label) {
  const q = state.jobs;
  const on = q.sort === key;
  const aria = on ? ` aria-sort="${q.dir === "asc" ? "ascending" : "descending"}"` : "";
  return `<th${aria}><button class="th-sort" data-sort="${key}" title="Sort by ${label.toLowerCase()}">${label}<i class="sort-ind ${on ? q.dir : ""}" aria-hidden="true"></i></button></th>`;
}

const pageButton = (target, label, aria, off) =>
  `<button data-goto="${target}" ${off ? "disabled" : ""} aria-label="${aria}">${label}</button>`;

/** A pager for any paged list. `scope` tells the click handler which list to move. */
function pager(scope, { page, pages, total, pageSize }, sizes) {
  if (!total) return "";
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return `<nav class="pager" data-pager="${scope}" aria-label="Pages">
    <span class="muted small">${from}–${to} of ${total}</span>
    ${sizes ? `<label class="pager-size small muted">Rows per page <select data-page-size>${sizes.map((n) => `<option ${n === pageSize ? "selected" : ""}>${n}</option>`).join("")}</select></label>` : ""}
    <div class="row pager-nav">
      ${pageButton(1, "First", "First page", page === 1)}
      ${pageButton(page - 1, "Previous", "Previous page", page === 1)}
      <span class="small pager-at">Page ${page} of ${pages}</span>
      ${pageButton(page + 1, "Next", "Next page", page >= pages)}
      ${pageButton(pages, "Last", "Last page", page >= pages)}
    </div>
  </nav>`;
}

function renderJobs() {
  const data = state.jobPage;
  const body = $("#job-rows");
  if (!body || !data) return;
  const q = state.jobs;
  body.innerHTML = data.items.length
    ? data.items.map(jobRow).join("")
    : `<tr><td colspan="8"><div class="empty">${
        filtersActive()
          ? `No jobs match these filters. <button class="quiet" data-clear-filters>Clear filters</button>`
          : q.view === "all"
            ? `No scored jobs yet. Run a search from the <a href="#/runs">Runs</a> page.`
            : `Nothing here. Try another view, or run a search from the <a href="#/runs">Runs</a> page.`
      }</div></td></tr>`;
  $("#job-head").innerHTML =
    `<tr>${sortHeader("score", "Score")}${sortHeader("title", "Job")}${sortHeader("board", "Board")}${sortHeader("applicants", "Applicants")}${sortHeader("pay", "Pay")}<th>Fit</th>${sortHeader("status", "Status")}<th><span class="visually-hidden">Actions</span></th></tr>`;
  $("#job-count").textContent = `${data.total} job${data.total === 1 ? "" : "s"}`;
  $("#job-pager").innerHTML = pager("jobs", data, [10, 25, 50, 100]);
  const source = $("#job-source");
  source.innerHTML = `<option value="">All boards</option>${data.sources.map((s) => `<option ${s === q.source ? "selected" : ""}>${esc(s)}</option>`).join("")}`;
  $("#job-sort").value = q.sort;
  const dirBtn = $("#job-dir");
  dirBtn.textContent = dirLabel(q.sort, q.dir);
  dirBtn.setAttribute("aria-label", `Sort direction: ${dirLabel(q.sort, q.dir)}`);
  $("#clear-filters").hidden = !filtersActive();
  for (const b of $$("[data-filter]"))
    b.setAttribute("aria-pressed", String(b.dataset.filter === q.view));
}

let jobsAbort = null;
async function loadJobs() {
  saveJobQuery();
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(state.jobs)) if (String(v).trim() !== "") params.set(k, v);
  jobsAbort?.abort();
  const ctrl = new AbortController();
  jobsAbort = ctrl;
  $(".table-wrap")?.setAttribute("aria-busy", "true");
  try {
    const data = await api(`/api/matches?${params}`, "GET", undefined, ctrl.signal);
    state.jobPage = data;
    state.jobs.page = data.page;
    renderJobs();
  } catch (err) {
    if (err.name !== "AbortError") toast(err.message);
  } finally {
    if (jobsAbort === ctrl) $(".table-wrap")?.removeAttribute("aria-busy");
  }
}

/** Change the jobs query and reload; any change other than paging goes back to page 1. */
function setJobQuery(patch) {
  Object.assign(state.jobs, "page" in patch ? patch : { ...patch, page: 1 });
  return loadJobs();
}

let searchTimer;
function debouncedJobQuery(patch) {
  Object.assign(state.jobs, patch, { page: 1 });
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadJobs, 300);
}

async function viewJobs(view) {
  const [summary, profile] = await Promise.all([
    api("/api/summary"),
    api("/api/profile").catch(() => null),
  ]);
  state.summary = summary;
  state.profile = profile;
  const q = state.jobs;
  const views = [
    ["queued", "Queued"],
    ["eligible", "Eligible"],
    ["applications", "Applied or reviewed"],
    ["all", "All"],
  ];
  const statuses = [
    ["", "Any status"],
    ["none", "No application yet"],
    ["applied", "Applied"],
    ["needs_manual", "Needs you"],
    ["login_required", "Login needed"],
    ["failed", "Failed"],
    ["skipped", "Skipped"],
  ];
  view.innerHTML = `
  <header class="page-head"><div><h1>Jobs</h1><p>Every posting the bot scored. Open a job for its tailored CV, a cover letter, your notes, and the link to apply.</p></div><span class="muted" id="job-count"></span></header>
  <div class="toolbar">
    <div class="seg" role="group" aria-label="Which jobs">${views.map(([k, l]) => `<button data-filter="${k}" aria-pressed="${q.view === k}">${l}</button>`).join("")}</div>
    <input type="search" id="job-search" placeholder="Search title, company, location, board" aria-label="Search jobs" value="${esc(q.q)}">
  </div>
  <div class="toolbar filters">
    <label class="mini-field"><span>Board</span><select id="job-source"></select></label>
    <label class="mini-field"><span>Status</span><select id="job-status">${statuses.map(([v, l]) => `<option value="${v}" ${v === q.status ? "selected" : ""}>${l}</option>`).join("")}</select></label>
    <label class="mini-field score-field"><span>Score at least</span><input type="number" id="job-min-score" min="0" max="100" step="5" inputmode="numeric" placeholder="Any" value="${esc(q.minScore)}"></label>
    <label class="mini-field"><span>Sort by</span><select id="job-sort">${JOB_SORTS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
    <button id="job-dir" class="dir-btn"></button>
    <button id="clear-filters" class="quiet" data-clear-filters hidden>Clear filters</button>
  </div>
  <div class="table-wrap"><table>
    <thead id="job-head"></thead>
    <tbody id="job-rows"><tr><td colspan="8"><div class="empty">Loading jobs…</div></td></tr></tbody>
  </table></div>
  <div id="job-pager"></div>`;
  await loadJobs();
}

/* job details sheet */
let sheetReturnFocus = null;
const letters = new Map();
let editingNote = null;

function openKit(jobId) {
  const m = state.jobPage?.items.find((x) => x.jobId === jobId);
  if (!m) return;
  state.kitJob = m;
  editingNote = null;
  sheetReturnFocus = document.activeElement;
  $("#sheet").hidden = false;
  $("#sheet-backdrop").hidden = false;
  document.body.style.overflow = "hidden";
  renderKit();
  if (m.hasCoverLetter && !letters.has(jobId)) loadLetter(jobId, false);
  loadNotes(jobId);
  $("#sheet .sheet-close")?.focus();
}

function closeKit() {
  if ($("#sheet").hidden) return;
  $("#sheet").hidden = true;
  $("#sheet-backdrop").hidden = true;
  document.body.style.overflow = "";
  state.kitJob = null;
  sheetReturnFocus?.focus?.();
}

/** Statuses a job can move to from where it is; the current one is never offered. */
function statusChoices(m) {
  const s = m.applicationStatus;
  return [
    ["applied", "Applied"],
    ["needs_manual", "Needs you"],
    ["skipped", "Skipped"],
    ["failed", "Back in the queue"],
  ].filter(([v]) => v !== s && !(v === "failed" && [null, "login_required"].includes(s)));
}

function renderKit() {
  const m = state.kitJob;
  if (!m) return closeKit();
  const jobId = m.jobId;
  const p = state.profile;
  const letter = letters.get(jobId);
  const list = (xs) =>
    xs.length
      ? `<ul>${xs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`
      : `<p class="muted small">Nothing noted.</p>`;
  const contacts = p
    ? [
        ["Name", p.fullName],
        ["Email", p.email],
        ["Phone", p.phone],
        ["Location", p.location],
        ["LinkedIn", p.linkedinUrl],
        ["GitHub", p.githubUrl],
        ["Portfolio", p.portfolioUrl],
      ].filter((x) => x[1])
    : [];
  $("#sheet").innerHTML = `
    <div class="sheet-scroll">
      <div class="sheet-head">
        <div><h2 id="sheet-title">${esc(m.title)}</h2><p class="muted">${esc(m.company)}, ${esc(m.location)}</p>
        <div class="row" style="margin-top:8px"><span class="score ${m.score >= 80 ? "hi" : ""}">${m.score}</span>${jobStatusPill(m)}</div></div>
        ${iconButton("close", "Close job details", "", "sheet-close")}
      </div>
      <section><h3>Worth bringing up</h3>${list(m.strengths)}</section>
      <section><h3>Be ready for</h3>${list(m.gaps)}</section>
      <section>
        <h3>Tailored CV</h3>
        ${m.cvUrl ? `<div class="row"><a class="btn" href="${esc(authedUrl(m.cvUrl))}" target="_blank" rel="noopener">Open CV (PDF)</a><button data-cv="${esc(jobId)}" data-regenerate="true">Rewrite CV</button></div>` : `<div class="row"><button data-cv="${esc(jobId)}" data-regenerate="false">Tailor my CV for this job</button></div><p class="muted small">Same layout as your CV. Skills and bullets reordered and reworded for this posting; nothing new is added.</p>`}
      </section>
      <section>
        <h3>Cover letter</h3>
        ${letter !== undefined ? `<textarea data-letter="${esc(jobId)}" aria-label="Cover letter">${esc(letter)}</textarea><div class="row">${iconButton("copy", "Copy cover letter", `data-copy-letter="${esc(jobId)}"`)}<button data-write="${esc(jobId)}" data-regenerate="true">Rewrite letter</button></div>` : `<div class="row"><button data-write="${esc(jobId)}" data-regenerate="false">Write cover letter</button></div><p class="muted small">Saved and reused if the bot applies to this job later.</p>`}
      </section>
      ${contacts.length ? `<section><h3>Your details</h3><div class="copy-strip">${contacts.map(([l, v]) => `<button data-copy="${esc(v)}" data-what="${esc(l.toLowerCase())}" title="Copy ${esc(l.toLowerCase())}"><small>${esc(l)}</small> ${esc(v)}</button>`).join("")}</div></section>` : ""}
      <section class="notes" aria-labelledby="notes-title">
        <div class="panel-head"><h3 id="notes-title">Notes</h3><span class="muted small" id="note-total"></span></div>
        <form id="note-form" class="note-form">
          <textarea name="body" rows="3" maxlength="5000" required aria-label="New note" placeholder="Who you spoke to, what pay came up, what happens next"></textarea>
          <div class="row"><button type="submit">Save note</button><span class="muted small">Ctrl+Enter also saves</span></div>
        </form>
        <div id="note-list" class="list"></div>
      </section>
      ${m.applicationNotes ? `<section><details><summary>What the bot logged</summary><div class="note">${esc(m.applicationNotes)}</div></details></section>` : ""}
    </div>
    <div class="sheet-actions">
      <a class="btn primary" href="${safeHref(m.applyUrl || m.url)}" target="_blank" rel="noopener">Open application</a>
      <label class="status-select">
        <span class="visually-hidden">Change status</span>
        <select data-set-status="${esc(jobId)}">
          <option value="" selected>Status: ${esc(jobStatusLabel(m))}</option>
          <optgroup label="Change to">${statusChoices(m)
            .map(([v, l]) => `<option value="${v}">${l}</option>`)
            .join("")}</optgroup>
        </select>
      </label>
    </div>`;
  renderNotes();
}

function noteItem(n) {
  if (editingNote === n.id)
    return `<form class="item note-item" data-note-edit="${n.id}">
      <textarea name="body" rows="3" maxlength="5000" required aria-label="Edit note">${esc(n.body)}</textarea>
      <div class="row"><button type="submit" class="primary">Save</button>${iconButton("close", "Cancel editing", "data-note-cancel")}</div>
    </form>`;
  const edited = n.updatedAt !== n.createdAt ? ", edited" : "";
  return `<article class="item note-item">
    <p class="note-body">${esc(n.body)}</p>
    <div class="note-foot"><span class="muted small">${esc(fmtWhen(n.createdAt))}${edited}</span>
      <span class="row">${iconButton("edit", "Edit note", `data-note-start="${n.id}"`)}${iconButton("trash", "Delete note", `data-note-delete="${n.id}"`, "danger")}</span></div>
  </article>`;
}

function renderNotes() {
  const el = $("#note-list");
  const m = state.kitJob;
  if (!el || !m) return;
  const notes = state.notes.get(m.jobId);
  $("#note-total").textContent = notes?.length ? `${notes.length} saved` : "";
  el.innerHTML = !notes
    ? `<p class="muted small">Loading notes…</p>`
    : notes.length
      ? notes.map(noteItem).join("")
      : `<p class="muted small">No notes yet.</p>`;
}

async function loadNotes(jobId) {
  try {
    state.notes.set(jobId, await api(`/api/jobs/${encodeURIComponent(jobId)}/notes`));
  } catch (err) {
    toast(err.message);
    state.notes.set(jobId, []);
  }
  if (state.kitJob?.jobId === jobId) renderNotes();
}

/** Keep the note badge in the table in step with the sheet. */
function syncNoteCount(jobId) {
  const n = state.notes.get(jobId)?.length ?? 0;
  for (const m of [state.kitJob, ...(state.jobPage?.items ?? [])])
    if (m?.jobId === jobId) m.noteCount = n;
  renderJobs();
}

async function loadLetter(jobId, regenerate) {
  const { text } = await api(`/api/jobs/${encodeURIComponent(jobId)}/cover-letter`, "POST", {
    regenerate,
  });
  letters.set(jobId, text);
  if (state.kitJob?.jobId === jobId) {
    state.kitJob.hasCoverLetter = true;
    renderKit();
  }
}

const STATUS_TOAST = { failed: "Back in the queue" };
async function setStatus(jobId, status) {
  await api(`/api/applications/${encodeURIComponent(jobId)}/status`, "POST", {
    status,
  });
  toast(STATUS_TOAST[status] ?? `Marked ${STATUS_LABEL[status].toLowerCase()}`);
  if (state.kitJob?.jobId === jobId) {
    state.kitJob.applicationStatus = status;
    renderKit();
  }
  if (current() === "jobs") loadJobs();
  else route();
  refreshSummary();
}

/* ---------- icons ---------- */
const ICON_PATHS = {
  close: "M6 6l12 12M18 6L6 18",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  prev: "M15 6l-6 6 6 6",
  next: "M9 6l6 6-6 6",
  system: "M3 5h18v11H3zM8 20h8M12 16v4",
  dark: "M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z",
  light:
    "M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON_PATHS[name]}"/></svg>`;
/** A button that shows only an icon; `label` names it for screen readers and the tooltip. */
const iconButton = (name, label, attrs = "", cls = "") =>
  `<button type="button" class="icon-btn quiet ${cls}" aria-label="${esc(label)}" title="${esc(label)}" ${attrs}>${icon(name)}</button>`;

/** Two-step delete: the first click arms the button, a second within 4 s confirms. */
function confirmArmed(t) {
  if (t.classList.contains("armed")) return true;
  // An icon button shows the words while armed, then its icon again.
  const shown = t.innerHTML;
  t.classList.add("armed");
  t.textContent = "Confirm delete";
  setTimeout(() => {
    t.classList.remove("armed");
    t.innerHTML = shown;
  }, 4000);
  return false;
}

/* runs */
const RUNS_PAGE_SIZE = 12;
const runsUrl = () =>
  `/api/runs?limit=${RUNS_PAGE_SIZE}&offset=${(state.runsPage - 1) * RUNS_PAGE_SIZE}`;

async function viewRuns(view) {
  if (!state.meta) state.meta = await api("/api/meta");
  const data = await api(runsUrl());
  if (data.active) {
    state.viewedRunId ??= data.active.id;
    watchRun(data.active.id);
  }
  state.viewedRunId ??= data.runs[0]?.id ?? null;
  view.innerHTML = `
  <header class="page-head"><div><h1>Runs</h1><p>Start any part of the bot and watch it work. One run at a time, since they share a browser profile.</p></div></header>
  <div class="runs-layout">
    <div class="stack">
      <form class="panel stack" id="launch">
        <h2>Start a run</h2>
        ${commandPicker("run")}
        <div class="stack" id="task-fields">${taskFields({ command: "run" })}</div>
        <label class="check"><input type="checkbox" name="interactive" checked><span>Ask me here when the bot needs a decision<small>Logins, CAPTCHAs, and the final submit. Off: it never waits and leaves those jobs for review.</small></span></label>
        <div class="row"><button class="primary" type="submit" data-start>Start run</button></div>
        <p class="busy-note small muted" hidden></p>
      </form>
      <div class="panel"><div class="panel-head"><h2>History</h2></div><div class="list" id="run-history"></div><div id="run-pager"></div></div>
    </div>
    <section class="panel console" aria-label="Run log">
      <div class="console-head" id="console-head"></div>
      <pre class="log" id="log" tabindex="0" aria-live="off"></pre>
      <div class="question" id="question" hidden></div>
    </section>
  </div>`;
  renderRunHistory(data);
  await showRun(state.viewedRunId);
}

async function renderRunHistory(data) {
  if (!$("#run-history")) return;
  data ??= await api(runsUrl());
  const pages = Math.max(1, Math.ceil(data.total / RUNS_PAGE_SIZE));
  if (state.runsPage > pages) {
    state.runsPage = pages;
    return renderRunHistory();
  }
  $("#run-history").innerHTML = data.runs.length
    ? data.runs.map(runItem).join("")
    : `<div class="empty">No runs yet.</div>`;
  $("#run-pager").innerHTML =
    pages > 1
      ? pager(
          "runs",
          {
            page: state.runsPage,
            pages,
            total: data.total,
            pageSize: RUNS_PAGE_SIZE,
          },
          null,
        )
      : "";
}

let staticRun = null;
async function showRun(id) {
  state.viewedRunId = id;
  if (id === null) {
    staticRun = null;
    renderConsole(true);
    return;
  }
  if (state.live.id === id) {
    staticRun = null;
    renderConsole(true);
    return;
  }
  const snap = await api(`/api/runs/${id}`);
  if (snap.run.status === "running") {
    watchRun(id);
    staticRun = null;
  } else staticRun = snap;
  renderConsole(true);
}

function logClass(line) {
  if (line.startsWith("? ") || line.startsWith("> ")) return "q";
  if (/\bERROR\b|failed\b/i.test(line)) return "err";
  if (/\bWARN\b/.test(line)) return "warn";
  if (/→ applied|\bapplied\b.*Submitted|tailored CV:/.test(line)) return "ok";
  return "";
}
const logHtml = (text) =>
  text
    .split("\n")
    .map((l, i, arr) =>
      i === arr.length - 1 && l === "" ? "" : `<span class="${logClass(l)}">${esc(l)}\n</span>`,
    )
    .join("");

function renderConsole(full) {
  const head = $("#console-head");
  if (!head) return;
  const liveView = state.live.id === state.viewedRunId && !staticRun;
  const run = liveView ? state.live.run : staticRun?.run;
  if (!run) {
    head.innerHTML = `<h3>Log</h3>`;
    $("#log").innerHTML = `<span class="progress">Start a run to see its output here.</span>`;
    $("#question").hidden = true;
    return;
  }
  head.innerHTML = `<div class="row"><h3>Run #${run.id}</h3>${pill(run.status)}</div>
    <div class="row"><span class="muted small">${esc(taskSummary(run.task))}</span>${run.status === "running" ? `<button class="danger" data-stop="${run.id}">Stop</button>` : `<button data-start data-rerun='${esc(JSON.stringify(run.task))}'>Run again</button>`}</div>`;
  syncBusy();
  if (full) {
    const log = $("#log");
    log.innerHTML = logHtml(liveView ? state.live.log : staticRun.log);
    renderProgress();
    log.scrollTop = log.scrollHeight;
  }
  const qEl = $("#question");
  const q = liveView ? state.live.question : null;
  qEl.hidden = !q;
  if ((q ?? "") === qEl.dataset.q) return;
  qEl.dataset.q = q ?? "";
  if (q)
    qEl.innerHTML = `<p><b>The bot is asking:</b> ${esc(q)}</p>
      <div class="row">${answerButtons(q)}</div>
      <form id="answer-form"><input type="text" name="answer" placeholder="Or type an answer" aria-label="Answer"><button type="submit">Send</button></form>`;
}

function appendLog(text) {
  const log = $("#log");
  if (!log || state.viewedRunId !== state.live.id || staticRun) return;
  const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
  $(".progress-line", log)?.remove();
  log.insertAdjacentHTML("beforeend", logHtml(text));
  renderProgress();
  if (stick) log.scrollTop = log.scrollHeight;
  renderConsole(false);
}

function renderProgress() {
  const log = $("#log");
  if (!log) return;
  $(".progress-line", log)?.remove();
  if (state.live.progress && state.viewedRunId === state.live.id && !staticRun)
    log.insertAdjacentHTML(
      "beforeend",
      `<span class="progress progress-line">${esc(state.live.progress)}</span>`,
    );
}

/* schedules */
const PRESETS = [
  ["0 9 * * 1-5", "Weekdays at 09:00"],
  ["0 8 * * *", "Every day at 08:00"],
  ["0 */6 * * *", "Every 6 hours"],
  ["30 10 * * 1", "Mondays at 10:30"],
];
let editing = null;

async function viewSchedules(view) {
  if (!state.meta) state.meta = await api("/api/meta");
  const schedules = await api("/api/schedules");
  view.innerHTML = `
  <header class="page-head"><div><h1>Schedules</h1><p>Run any part of the bot on a timetable. Schedules fire while this dashboard is open, and never wait for answers: anything that needs you is left in the review list.</p></div>
  <button class="primary" id="new-schedule">New schedule</button></header>
  <div class="grid-2">
    <div class="panel"><div class="list" id="schedule-list">${schedules.length ? schedules.map(scheduleItem).join("") : `<div class="empty">No schedules yet. Try a weekday-morning search and score.</div>`}</div></div>
    <form class="panel stack" id="schedule-form" hidden></form>
  </div>`;
  state.schedules = schedules;
  if (editing)
    openScheduleForm(editing === "new" ? null : (schedules.find((s) => s.id === editing) ?? null));
}

function scheduleItem(s) {
  const last = s.lastRun
    ? `Last run ${fmtRelative(s.lastRun.startedAt)} ${pill(s.lastRun.status)}`
    : "Not run yet";
  return `<article class="schedule">
    <label class="switch" title="${s.enabled ? "On" : "Off"}"><input type="checkbox" data-toggle="${s.id}" ${s.enabled ? "checked" : ""} aria-label="Run ${esc(s.name)} on schedule"><span></span></label>
    <div>
      <div class="item-title">${esc(s.name)}</div>
      <div class="when">${esc(describeCron(s.cron))}</div>
      <div class="meta"><span>${esc(taskSummary(s.task))}</span>${s.nextRun ? `<span>Next ${esc(fmtWhen(s.nextRun))}</span>` : s.enabled ? "" : "<span>Paused</span>"}<span>${last}</span></div>
    </div>
    <div class="row">
      <button data-start data-fire="${s.id}">Run now</button>
      ${iconButton("edit", `Edit ${s.name}`, `data-edit="${s.id}"`)}
      ${iconButton("trash", `Delete ${s.name}`, `data-delete="${s.id}"`, "danger")}
    </div>
  </article>`;
}

function openScheduleForm(s) {
  editing = s ? s.id : "new";
  const f = $("#schedule-form");
  const task = s?.task ?? { command: "run", apply: false };
  const cron = s?.cron ?? PRESETS[0][0];
  const tz = s?.timezone || state.meta.timezone;
  f.hidden = false;
  f.innerHTML = `
    <h2>${s ? "Edit schedule" : "New schedule"}</h2>
    <label class="field"><span>Name</span><input type="text" name="name" required maxlength="80" value="${esc(s?.name ?? "Morning search and score")}"></label>
    <div class="fields">
      <label class="field"><span>Repeat</span><select name="preset">${PRESETS.map(([c, l]) => `<option value="${c}" ${c === cron ? "selected" : ""}>${l}</option>`).join("")}<option value="" ${PRESETS.some(([c]) => c === cron) ? "" : "selected"}>Custom</option></select></label>
      <label class="field"><span>Cron expression</span><input type="text" name="cron" required value="${esc(cron)}" spellcheck="false" autocomplete="off"></label>
      <label class="field"><span>Time zone</span><input type="text" name="timezone" value="${esc(tz)}" spellcheck="false"></label>
    </div>
    <div id="cron-preview" aria-live="polite"></div>
    <h3>What to run</h3>
    ${commandPicker(task.command)}
    <div class="stack" id="task-fields">${taskFields(task)}</div>
    <label class="check"><input type="checkbox" name="enabled" ${s?.enabled === false ? "" : "checked"}><span>On</span></label>
    <div class="row"><button class="primary" type="submit">${s ? "Save schedule" : "Create schedule"}</button>${iconButton("close", "Cancel editing", 'id="cancel-schedule"')}</div>`;
  previewCron();
  $("input[name=name]", f).focus();
}

let cronTimer;
function previewCron() {
  clearTimeout(cronTimer);
  cronTimer = setTimeout(async () => {
    const f = $("#schedule-form");
    if (!f || f.hidden) return;
    const out = $("#cron-preview");
    const cron = f.elements.cron.value;
    try {
      const r = await api("/api/cron/check", "POST", {
        cron,
        timezone: f.elements.timezone.value,
      });
      out.innerHTML = r.ok
        ? `<p class="small"><b>${esc(describeCron(cron))}.</b> Next runs:</p><ul class="next-runs">${r.next.map((d) => `<li>${esc(fmtWhen(d))}</li>`).join("")}</ul>`
        : `<p class="cron-error">That schedule does not work: ${esc(r.error)}</p>`;
    } catch (err) {
      out.innerHTML = `<p class="cron-error">${esc(err.message)}</p>`;
    }
  }, 250);
}

/* settings */
const human = (s) => s.replace("_", " ").replace(/^./, (c) => c.toUpperCase());
const chips = (name, all, chosen) =>
  `<div class="chips">${all.map((v) => `<label class="chip"><input type="checkbox" name="${name}" value="${v}" ${chosen.includes(v) ? "checked" : ""}><span>${human(v)}</span></label>`).join("")}</div>`;

/** Same on both sub-pages, so the section links do not move when switching. */
const SETTINGS_HEAD = `<header class="page-head"><div><h1>Settings</h1><p>Your CV, how runs work, where to search, your keys, and who can open this dashboard.</p></div></header>`;

/** Settings sub-pages: everyday settings, job sites, API keys, and the password and lock options. */
const SETTINGS_SECTIONS = ["security", "sites", "keys"];
const settingsSection = () =>
  SETTINGS_SECTIONS.find((k) => location.hash.startsWith(`#/settings/${k}`)) ?? "general";

function settingsNav(section) {
  const link = (key, href, label, tag = "") =>
    `<a href="${href}" ${section === key ? 'aria-current="page"' : ""}>${label}${tag}</a>`;
  return `<nav class="subnav" aria-label="Settings sections">
    ${link("general", "#/settings", "General")}
    ${link("sites", "#/settings/sites", "Job sites")}
    ${link("keys", "#/settings/keys", "API keys")}
    ${link("security", "#/settings/security", "Password and security", `<span class="subnav-tag ${auth.enabled ? "on" : ""}">${auth.enabled ? "On" : "Off"}</span>`)}
  </nav>`;
}

async function viewSettings(view) {
  const section = settingsSection();
  if (section === "sites") {
    const [keys, logins] = await Promise.all([
      api("/api/sources/settings"),
      api("/api/sources/logins"),
    ]);
    view.innerHTML = `${SETTINGS_HEAD}${settingsNav(section)}${sitesPage(keys, logins.sites)}`;
    return;
  }
  if (section === "keys") {
    const [keys, llm] = await Promise.all([api("/api/sources/settings"), api("/api/llm/settings")]);
    view.innerHTML = `${SETTINGS_HEAD}${settingsNav(section)}${keysPage(keys, llm)}`;
    return;
  }
  if (section === "security") {
    view.innerHTML = `
    ${SETTINGS_HEAD}
    ${settingsNav(section)}
    ${securityPanel()}`;
    return;
  }
  const [settings, criteria, cv, browser, authState] = await Promise.all([
    api("/api/settings"),
    api("/api/criteria"),
    api("/api/cv"),
    api("/api/browser"),
    api("/api/auth"),
  ]);
  const types = ["full_time", "part_time", "contract", "freelance", "internship"];
  const modes = ["remote", "hybrid", "onsite"];
  view.innerHTML = `
  ${SETTINGS_HEAD}
  ${settingsNav(section)}
  ${cvPanel(cv)}
  <div class="grid-2">
    <form class="panel stack" id="settings-form">
      <h2>How runs work</h2>
      <div class="fields">
        <label class="field"><span>Model provider</span><select name="provider"><option value="anthropic" ${settings.provider === "anthropic" ? "selected" : ""}>Anthropic (Claude)</option><option value="ollama" ${settings.provider === "ollama" ? "selected" : ""}>Ollama (local)</option></select></label>
        <label class="field"><span>Model</span><input type="text" name="model" value="${esc(settings.model)}" placeholder="Provider default"></label>
      </div>
      <label class="check"><input type="checkbox" name="tailorCv" ${settings.tailorCv ? "checked" : ""}><span>Upload a CV tailored to each job<small>Off: the bot uploads your original cv.pdf.</small></span></label>
      <label class="check"><input type="checkbox" name="notify" ${settings.notify ? "checked" : ""}><span>Notify me when a run is waiting for an answer<small>A system notification for logins, CAPTCHAs, and "submit this application?", so you know even with this window closed. From a terminal, only macOS shows one.</small></span></label>
      <label class="check"><input type="checkbox" name="headless" ${settings.headless ? "checked" : ""}><span>Hide the browser window<small>Runs can't stop for logins or your review when the window is hidden.</small></span></label>
      ${browserStatus(browser)}
      <div class="row"><button class="primary" type="submit">Save run settings</button></div>
    </form>
    <form class="panel stack" id="criteria-form">
      <h2>What to look for</h2>
      <fieldset><legend>Employment types</legend>${chips("employmentTypes", types, criteria.employmentTypes)}</fieldset>
      <fieldset><legend>Work modes</legend>${chips("workModes", modes, criteria.workModes)}</fieldset>
      <div class="fields">
        <label class="field"><span>Lowest hourly rate (USD)</span><input type="number" name="minHourlyUsd" min="0" step="1" value="${criteria.minHourlyUsd}"></label>
        <label class="field"><span>Fewer applicants than</span><input type="number" name="maxApplicants" min="1" value="${criteria.maxApplicants}"></label>
        <label class="field"><span>Lowest match score</span><input type="number" name="minMatchScore" min="0" max="100" value="${criteria.minMatchScore}"></label>
        <label class="field"><span>Applications per run</span><input type="number" name="maxApplicationsPerRun" min="1" value="${criteria.maxApplicationsPerRun}"></label>
        <label class="field"><span>Jobs scored per run</span><input type="number" name="maxJobsToMatch" min="1" value="${criteria.maxJobsToMatch}"></label>
        <label class="field"><span>Country you work from</span><input type="text" name="candidateCountry" value="${esc(criteria.candidateCountry)}"></label>
      </div>
      <label class="check"><input type="checkbox" name="applyWhenApplicantsUnknown" ${criteria.applyWhenApplicantsUnknown ? "checked" : ""}><span>Apply when the applicant count isn't shown</span></label>
      <label class="field"><span>Search terms</span><input type="text" name="keywords" value="${esc(criteria.keywords.join(", "))}" placeholder="Empty: taken from your CV"><small>The first 15 are searched.</small></label>
      <label class="field"><span>Skip postings mentioning</span><input type="text" name="excludeKeywords" value="${esc(criteria.excludeKeywords.join(", "))}" placeholder="Comma separated"></label>
      <label class="field"><span>Anything else</span><textarea name="extraInstructions" rows="3">${esc(criteria.extraInstructions)}</textarea></label>
      <div class="row"><button class="primary" type="submit">Save search settings</button></div>
    </form>
  </div>
${appearancePanel(authState.appearance)}
${aboutPanel(state.meta?.version)}`;
}

const USERNAME_FIELD = `<input type="text" name="username" autocomplete="username" value="jobcrane" hidden>`;
const passwordField = (name, label, autocomplete) =>
  `<label class="field"><span>${label}</span><input type="password" name="${name}" autocomplete="${autocomplete}" required minlength="${name === "current" ? 1 : 8}" maxlength="200"></label>`;

function securityPanel() {
  if (!auth.enabled)
    return `<section class="panel stack security" id="security">
    <h2>Password and lock</h2>
    <p class="muted">Off. Anyone using this computer can open the dashboard. A password locks the dashboard only; the files in data/ and the jobcrane terminal commands stay open to anyone signed in to this Mac.</p>
    <form class="stack" id="password-set" data-auth="set">
      ${USERNAME_FIELD}
      <div class="fields">${passwordField("next", "New password", "new-password")}${passwordField("repeat", "Repeat it", "new-password")}</div>
      <small class="muted">At least 8 characters. Forgot it later? Run <code>pnpm jobcrane password reset</code>.</small>
      <div class="row"><button class="primary" type="submit">Turn on password</button></div>
    </form>
  </section>`;
  const p = auth.policy;
  return `<section class="panel stack security" id="security">
    <h2>Password and lock</h2>
    <p class="muted">On. Each new tab asks for the password, and so do changes to settings, search, schedules, and your CV. Runs and schedules keep going while the dashboard is locked.</p>
    <form class="stack" id="lock-policy" data-auth="policy">
      <h3>When to lock</h3>
      <div class="fields">
        <label class="field"><span>Lock after inactivity (minutes)</span><input type="number" name="idleMinutes" min="0" max="1440" value="${p.idleMinutes}"><small>0 never locks on inactivity.</small></label>
      </div>
      <label class="check"><input type="checkbox" name="lockOnBlur" ${p.lockOnBlur ? "checked" : ""}><span>Lock when I switch to another window or tab<small>Waits for the delay below first, so a quick copy and paste from another tab does not lock it.</small></span></label>
      <div class="fields">
        <label class="field"><span>Delay before that lock (seconds)</span><input type="number" name="blurGraceSeconds" min="0" max="600" value="${p.blurGraceSeconds}"></label>
      </div>
      <div class="row"><button class="primary" type="submit">Save lock settings</button></div>
    </form>
    <form class="stack" id="password-change" data-auth="change">
      <h3>Change password</h3>
      ${USERNAME_FIELD}
      <div class="fields">${passwordField("current", "Current password", "current-password")}${passwordField("next", "New password", "new-password")}${passwordField("repeat", "Repeat it", "new-password")}</div>
      <div class="row"><button type="submit">Change password</button></div>
    </form>
    <form class="stack" id="password-remove" data-auth="remove">
      <h3>Turn off password</h3>
      ${USERNAME_FIELD}
      <div class="fields">${passwordField("current", "Current password", "current-password")}</div>
      <div class="row"><button class="danger" type="submit">Turn off password</button></div>
    </form>
  </section>`;
}

/** System follows the computer (no attribute); Dark and Light override it. */
function applyAppearance(value) {
  const root = document.documentElement;
  if (value === "dark" || value === "light") root.dataset.theme = value;
  else delete root.dataset.theme;
}

const isDark = () =>
  document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;

const APPEARANCES = [
  ["system", "System"],
  ["dark", "Dark"],
  ["light", "Light"],
];

function appearancePanel(chosen) {
  return `<section class="panel appearance-panel" id="appearance">
    <h2>Appearance</h2>
    <small class="muted">System follows your computer's light or dark setting.</small>
    <fieldset><legend class="visually-hidden">Colours</legend><div class="switch3">${APPEARANCES.map(([value, label]) => `<label><input type="radio" name="appearance" value="${value}" data-appearance ${value === chosen ? "checked" : ""}>${icon(value)}<span>${label}</span></label>`).join("")}</div></fieldset>
  </section>`;
}

const WEBSITE_URL = "https://jobcrane.cranedev.io";
const COMPANY_URL = "https://cranedev.io";

function aboutPanel(version) {
  return `<section class="panel about-panel" id="about">
    <h2>About</h2>
    <p class="muted">Jobcrane${version ? ` ${esc(version)}` : ""}, an open source project by <a href="${COMPANY_URL}" target="_blank" rel="noopener">Cranedev.io</a>.</p>
    <a class="btn" href="${WEBSITE_URL}" target="_blank" rel="noopener">Visit jobcrane.cranedev.io</a>
  </section>`;
}

/* ---------- lock screen, confirm dialog, timers ---------- */
async function loadAuth() {
  const a = await api("/api/auth");
  applyAppearance(a.appearance);
  auth.enabled = a.enabled;
  auth.policy = a.policy;
  auth.devtoolsAllowed = a.devtoolsAllowed;
  $("#lock-now").hidden = !a.enabled;
  return a;
}

function showLock(message = "") {
  if (!auth.locked) {
    auth.locked = true;
    saveToken(null);
    clearTimeout(blurTimer);
    state.live.es?.close();
    Object.assign(state.live, { id: null, es: null, question: null });
    closeKit();
    $("#confirm-dialog").close();
    // Nothing the tab showed stays in the page behind the lock screen.
    $("#view").innerHTML = "";
    $("#cv-banner").hidden = true;
    $("#ask-banner").hidden = true;
    $(".shell").inert = true;
    $("#lock").hidden = false;
    const f = $("#unlock-form");
    f.reset();
    f.elements.password.focus();
    guardLock();
  }
  lockError(message);
}

/**
 * Removing or hiding the lock screen (developer tools, an extension) reloads the page, which comes
 * back locked because the token is already gone. A deterrent: the server refuses a locked tab anyway.
 */
let lockGuard = null;
function lockIntact() {
  const lock = $("#lock");
  if (!lock || lock.hidden || !$(".shell").inert) return false;
  const css = getComputedStyle(lock);
  return css.display !== "none" && css.visibility === "visible" && Number(css.opacity) > 0.5;
}

function guardLock() {
  lockGuard?.disconnect();
  lockGuard = new MutationObserver(() => {
    if (auth.locked && !lockIntact()) location.reload();
  });
  lockGuard.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["hidden", "style", "class", "inert"],
  });
}

const DEVTOOLS_MESSAGE = "Developer tools are open. Close them, then unlock.";

/**
 * A `debugger` statement only pauses when developer tools are open, so a long gap means they are.
 * Never a false alarm, but anyone can switch breakpoints off: a deterrent, not a lock.
 */
function devtoolsOpen() {
  const start = performance.now();
  // oxlint-disable-next-line no-debugger -- the pause is the detection; it only happens with developer tools open
  debugger;
  return performance.now() - start > 100;
}

/** Runs every second while a password is set. */
async function securityTick() {
  if (!auth.enabled) return;
  if (auth.locked && !lockIntact()) return location.reload();
  if (auth.devtoolsAllowed || !devtoolsOpen()) return;
  await api("/api/auth/lock", "POST", {}).catch(() => null);
  showLock(DEVTOOLS_MESSAGE);
}

function lockError(message) {
  const p = $("#lock .lock-error");
  p.textContent = message;
  p.hidden = !message;
}

async function unlock(form) {
  const button = $("button[type=submit]", form);
  try {
    const { token } = await api("/api/auth/login", "POST", {
      password: form.elements.password.value,
    });
    saveToken(token);
  } catch (err) {
    form.elements.password.select();
    lockError(err.message);
    const wait = err.data?.retryAfter;
    if (wait) {
      button.disabled = true;
      setTimeout(() => {
        button.disabled = false;
        lockError("");
      }, wait * 1000);
    }
    return;
  }
  lockGuard?.disconnect();
  lockGuard = null;
  auth.locked = false;
  $("#lock").hidden = true;
  $(".shell").inert = false;
  activity.last = Date.now();
  await loadAuth();
  await route();
  refreshSummary();
}

async function lockNow() {
  await api("/api/auth/lock", "POST", {}).catch(() => null);
  showLock();
}

let confirmDone = null;
/** Asks for the password before a sensitive change; resolves false when cancelled. */
function promptConfirm() {
  const d = $("#confirm-dialog");
  confirmDone?.(false);
  return new Promise((resolve) => {
    confirmDone = resolve;
    const f = $("#confirm-form");
    f.reset();
    $(".lock-error", d).hidden = true;
    d.showModal();
    f.elements.password.focus();
  });
}

function settleConfirm(ok) {
  const done = confirmDone;
  confirmDone = null;
  done?.(ok);
}

async function confirmPassword(form) {
  try {
    await api("/api/auth/confirm", "POST", {
      password: form.elements.password.value,
    });
  } catch (err) {
    const p = $(".lock-error", form);
    p.textContent = err.message;
    p.hidden = false;
    form.elements.password.select();
    return;
  }
  settleConfirm(true);
  $("#confirm-dialog").close();
}

/** User activity keeps the session alive; background polling does not. */
const activity = { last: Date.now(), sent: 0 };
function noteActivity() {
  activity.last = Date.now();
  if (!auth.enabled || auth.locked || activity.last - activity.sent < 30_000) return;
  activity.sent = activity.last;
  api("/api/auth/activity", "POST", {}).catch(() => null);
}

function checkIdle() {
  const minutes = auth.policy?.idleMinutes ?? 0;
  if (auth.enabled && !auth.locked && minutes > 0 && Date.now() - activity.last > minutes * 60_000)
    lockNow();
}

let blurTimer;
function armBlurLock() {
  if (!auth.enabled || auth.locked || !auth.policy?.lockOnBlur) return;
  clearTimeout(blurTimer);
  blurTimer = setTimeout(lockNow, auth.policy.blurGraceSeconds * 1000);
}

async function authForm(f) {
  const kind = f.dataset.auth;
  if (kind === "unlock") return unlock(f);
  if (kind === "confirm") return confirmPassword(f);
  const el = f.elements;
  if (el.repeat && el.next.value !== el.repeat.value) {
    toast("The two new passwords are different.");
    el.repeat.focus();
    return;
  }
  if (kind === "set" || kind === "change") {
    const { token } = await api("/api/auth/password", "PUT", {
      next: el.next.value,
      ...(kind === "change" ? { current: el.current.value } : {}),
    });
    saveToken(token);
    await loadAuth();
    toast(
      kind === "set"
        ? "Password on. This tab stays unlocked; new tabs ask for it."
        : "Password changed. Other open tabs are locked.",
    );
  } else if (kind === "remove") {
    await api("/api/auth/password", "DELETE", { current: el.current.value });
    saveToken(null);
    await loadAuth();
    toast("Password off.");
  } else if (kind === "policy") {
    auth.policy = await api("/api/auth/policy", "PUT", {
      idleMinutes: Number(el.idleMinutes.value),
      lockOnBlur: el.lockOnBlur.checked,
      blurGraceSeconds: Number(el.blurGraceSeconds.value),
    });
    toast("Lock settings saved");
    return;
  }
  $("#security").outerHTML = securityPanel();
  $(".subnav").outerHTML = settingsNav("security");
}

/* ---------- CV ---------- */
const fmtSize = (bytes) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function renderCvBanner() {
  const b = $("#cv-banner");
  const missing = state.summary?.cv && !state.summary.cv.present;
  b.hidden = !missing;
  if (missing)
    b.innerHTML = `<p><b>Your CV is missing.</b> The bot reads it for every search, score, cover letter, and application, so nothing can start without it.</p>
    <a class="btn primary" href="#/settings/cv">Upload CV</a>`;
}

/** Tells the user the CV is needed and takes them to the upload panel. */
function cvRequired() {
  toast("Upload your CV to get started.");
  if (location.hash === "#/settings/cv") focusCvPanel(true);
  else location.hash = "#/settings/cv";
}

/**
 * Scrolls to the CV upload. Animated only on the page already shown: an animation still running
 * would carry on into the next page and undo its scroll to the top.
 */
function focusCvPanel(animate = false) {
  const panel = $("#cv");
  if (!panel) return;
  const smooth = animate && !reducedMotion.matches;
  panel.scrollIntoView({
    block: "start",
    behavior: smooth ? "smooth" : "auto",
  });
  $("input[type=file]", panel)?.focus({ preventScroll: true });
}

function cvPanel(cv, justUploaded = false) {
  const facts = cv.present
    ? `<p><b>${esc(cv.name)}</b> <span class="muted">· ${fmtSize(cv.size)} · updated ${esc(fmtWhen(cv.updatedAt))}</span></p>`
    : `<p class="cv-missing"><b>No CV yet.</b> Upload one to start searching and applying.</p>`;
  return `<section class="panel stack cv-panel" id="cv" tabindex="-1">
    <h2>Your CV</h2>
    ${facts}
    <form class="row" id="cv-form">
      <label class="file-pick"><span class="sr-only">CV file (PDF)</span><input type="file" name="file" accept="application/pdf,.pdf" required></label>
      <button class="primary" type="submit">${cv.present ? "Replace CV" : "Upload CV"}</button>
    </form>
    <small class="muted">A PDF of 10 MB or less. It is saved as cv.pdf in the bot's folder, and the next run reads it again.</small>
    ${justUploaded ? `<div class="row"><button data-start data-quick='{"command":"profile","force":true}'>Read CV now</button><span class="muted small">Updates your profile and search terms from the new CV.</span></div>` : ""}
  </section>`;
}

async function uploadCv(form) {
  const file = form.elements.file.files[0];
  if (!file) return;
  if (file.size > 10 * 1024 * 1024) throw new Error("The CV must be 10 MB or smaller.");
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf")
    throw new Error("Upload your CV as a PDF.");
  const cv = await api("/api/cv", "PUT", file);
  toast("CV uploaded. The next run reads it.");
  $("#cv").outerHTML = cvPanel(cv, true);
  await refreshSummary();
}

/** Which browser runs use; without Chrome or Edge, a button downloads Chromium (about 600 MB on disk). */
function browserStatus(b) {
  if (b.choice !== "none")
    return `<p class="browser-status muted small">Browser: <b>${esc(b.name)}</b></p>`;
  return `<div class="browser-status row">
    <p class="muted small">Browser: <b class="site-off">None</b>. Searching some sites, signing in, and applying need Google Chrome, Microsoft Edge, or a downloaded Chromium (about 600 MB).</p>
    <button type="button" data-download-browser>Download browser</button>
  </div>`;
}

/* ---------- job sites ---------- */
const SITE_USE = {
  yc: "Applying to Y Combinator startups (Work at a Startup).",
  wellfound: "Applying to startups on Wellfound.",
  linkedin: "LinkedIn job pages and Easy Apply.",
  indeed: "Applying on Indeed.",
};

function loginRow({ site, label, status }) {
  const when = status
    ? ` <span class="muted">· checked ${esc(fmtRelative(status.checkedAt))}</span>`
    : "";
  const shown = !status
    ? `<span class="muted">Not checked yet</span>`
    : status.signedIn
      ? `<span class="site-ok">Signed in</span>${when}`
      : `<span class="site-off">Not signed in</span>${when}`;
  return `<li class="site-row">
    <div class="site-name"><b>${esc(label)}</b><small class="muted">${SITE_USE[site] ?? ""}</small></div>
    <div class="site-state">${shown}</div>
    <button type="button" data-signin="${esc(site)}">${status?.signedIn ? "Sign in again" : "Sign in"}</button>
  </li>`;
}

/** A key field: saved keys are never shown; typing replaces, Remove clears. */
function secretField(name, label, secret, help) {
  const saved = secret.set ? `Saved${secret.last4 ? ` (…${esc(secret.last4)})` : ""}` : "";
  return `<div class="field secret-field">
    <label for="f-${name}"><span>${label}</span></label>
    <div class="row">
      <input id="f-${name}" type="password" name="${name}" autocomplete="off" spellcheck="false" placeholder="${saved ? `${saved}. Type to replace` : "Paste the key"}">
      ${secret.set ? iconButton("trash", "Remove this key", `data-clear-secret="${name}"`, "danger") : ""}
    </div>
    ${help ? `<small>${help}</small>` : ""}
  </div>`;
}

const ADZUNA_COUNTRIES = [
  ["gb", "United Kingdom"],
  ["us", "United States"],
  ["ca", "Canada"],
  ["au", "Australia"],
  ["nz", "New Zealand"],
  ["in", "India"],
  ["sg", "Singapore"],
  ["za", "South Africa"],
  ["de", "Germany"],
  ["nl", "Netherlands"],
  ["fr", "France"],
  ["es", "Spain"],
  ["it", "Italy"],
  ["at", "Austria"],
  ["be", "Belgium"],
  ["ch", "Switzerland"],
  ["pl", "Poland"],
  ["br", "Brazil"],
  ["mx", "Mexico"],
];

const BOARDS = [
  ["greenhouse", "Greenhouse", "boards.greenhouse.io/<b>gitlab</b>"],
  ["lever", "Lever", "jobs.lever.co/<b>palantir</b>"],
  ["ashby", "Ashby", "jobs.ashbyhq.com/<b>ramp</b>"],
];

function sitesPage(keys, logins) {
  return `
  <section class="panel stack sites" id="sites">
    <h2>Sites you sign in to</h2>
    <p class="muted">Sign in once in the bot's own browser window; it keeps the session for later runs. No password is stored. If a run says a login is needed, sign in again here.</p>
    <ul class="site-list">${logins.map(loginRow).join("")}</ul>
    <p class="busy-note muted small" hidden></p>
  </section>
  <p class="sites muted small">Adzuna, Jooble and Findwork keys are under <a href="#/settings/keys">Settings → API keys</a>.</p>
  <form class="panel stack sites" id="boards-form">
    <h2>Company career boards</h2>
    <p class="muted">Companies whose job boards to watch. Use the name from the board's address, or paste the address. Separate with commas or new lines.</p>
    <div class="fields boards">
      ${BOARDS.map(
        ([k, label, example]) =>
          `<label class="field"><span>${label}</span><textarea name="${k}" rows="3" spellcheck="false" placeholder="e.g. ${example
            .replace(/<\/?b>/g, "")
            .split("/")
            .pop()}">${esc(keys[k].join(", "))}</textarea><small>${example}</small></label>`,
      ).join("")}
    </div>
    <div class="row"><button class="primary" type="submit">Save companies</button></div>
  </form>`;
}

function keysPage(keys, llm) {
  return `
  <form class="panel stack sites" id="keys-form">
    <h2>AI model</h2>
    <p class="muted">Keys are kept in the bot's database on this computer and never shown again here. Empty fields keep the saved key.</p>
    <div class="fields">
      ${secretField("llm.anthropicApiKey", "Anthropic API key", llm.anthropicApiKey, "From console.anthropic.com. A key in the terminal's environment or .env is used instead when set.")}
    </div>
    <h2>Job search APIs</h2>
    <p class="muted">Free keys from each provider.</p>
    <h3>Adzuna</h3>
    <div class="fields">
      <label class="field"><span>App ID</span><input type="text" name="adzuna.appId" value="${esc(keys.adzuna.appId)}" autocomplete="off" spellcheck="false"></label>
      ${secretField("adzuna.appKey", "App key", keys.adzuna.appKey, "")}
      <label class="field"><span>Country to search</span><select name="adzuna.country">${ADZUNA_COUNTRIES.map(([c, n]) => `<option value="${c}" ${keys.adzuna.country === c ? "selected" : ""}>${n}</option>`).join("")}</select></label>
    </div>
    <small class="muted">Get both at developer.adzuna.com (free account).</small>
    <h3>Jooble</h3>
    <div class="fields">
      ${secretField("jooble.apiKey", "API key", keys.jooble.apiKey, "Request one at jooble.org/api/about.")}
      <label class="field"><span>Location</span><input type="text" name="jooble.location" value="${esc(keys.jooble.location)}" placeholder="Empty: anywhere"><small>For example Remote, or a country.</small></label>
    </div>
    <h3>Findwork</h3>
    <div class="fields">
      ${secretField("findwork.token", "API token", keys.findwork.token, "From your account at findwork.dev/developers.")}
    </div>
    <div class="row"><button class="primary" type="submit">Save keys</button></div>
  </form>`;
}

/** "gitlab", "https://boards.greenhouse.io/gitlab", or "jobs.lever.co/palantir/123" → the company. */
const boardSlugs = (text) =>
  text
    .split(/[\s,]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .map((x) =>
      x.includes("/")
        ? (x
            .replace(/^https?:\/\//, "")
            .split("/")
            .filter(Boolean)[1] ?? x)
        : x,
    );

async function saveKeys(f) {
  const val = (n) => f.elements[n].value.trim();
  const patch = {
    adzuna: { appId: val("adzuna.appId"), country: val("adzuna.country") },
    jooble: { location: val("jooble.location") },
    findwork: {},
  };
  // An empty key field means "keep the saved key"; Remove is how a key is cleared.
  for (const name of ["adzuna.appKey", "jooble.apiKey", "findwork.token"]) {
    const [site, field] = name.split(".");
    if (val(name)) patch[site][field] = val(name);
  }
  await api("/api/sources/settings", "PUT", patch);
  if (val("llm.anthropicApiKey"))
    await api("/api/llm/settings", "PUT", {
      anthropicApiKey: val("llm.anthropicApiKey"),
    });
  state.meta = null;
  toast("Keys saved");
  await route();
}

async function saveBoards(f) {
  const patch = Object.fromEntries(BOARDS.map(([k]) => [k, boardSlugs(f.elements[k].value)]));
  await api("/api/sources/settings", "PUT", patch);
  state.meta = null;
  toast("Companies saved");
  await route();
}

async function clearSecret(name) {
  const [site, field] = name.split(".");
  if (site === "llm") await api("/api/llm/settings", "PUT", { [field]: null });
  else await api("/api/sources/settings", "PUT", { [site]: { [field]: null } });
  state.meta = null;
  toast("Key removed");
  await route();
}

/* ---------- router ---------- */
const VIEWS = {
  overview: viewOverview,
  jobs: viewJobs,
  runs: viewRuns,
  schedules: viewSchedules,
  settings: viewSettings,
};

/** The address last shown, so a new page starts at its top while a refresh keeps its place. */
let shownHash = null;

async function route() {
  if (auth.locked) return;
  const name = VIEWS[current()] ? current() : "overview";
  for (const a of $$(".rail a")) {
    if (a.dataset.nav === name) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  stopFunnel();
  closeKit();
  if (name !== "schedules") editing = null;
  const view = $("#view");
  try {
    if (!state.meta) {
      state.meta = await api("/api/meta");
      if (state.meta.version) $("#app-version").textContent = `v${state.meta.version}`;
    }
    await VIEWS[name](view);
  } catch (err) {
    if (auth.locked) return;
    view.innerHTML = `<div class="empty">Could not load this page: ${esc(err.message)}. Check that the dashboard is still running.</div>`;
  }
  if (auth.locked) {
    view.innerHTML = "";
    return;
  }
  renderAskBanner();
  renderCvBanner();
  syncBusy();
  if (location.hash !== shownHash) {
    shownHash = location.hash;
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  if (location.hash === "#/settings/cv") focusCvPanel();
  document.title = `${name[0].toUpperCase()}${name.slice(1)} | Jobcrane`;
}

/* ---------- events ---------- */
document.addEventListener("click", async (e) => {
  const t = e.target.closest("button, a");
  if (!t) return;
  const d = t.dataset;

  if (t.id === "lock-now") return lockNow();
  if (d.signin) return startRun({ command: "login", site: d.signin }, true);
  if (d.waitingPage) return pageWaiting(d.waitingPage, d.cursor);
  if ("downloadBrowser" in d) return startRun({ command: "browser_install" }, false);
  if (d.clearSecret) {
    t.disabled = true;
    return clearSecret(d.clearSecret).catch((err) => {
      toast(err.message);
      t.disabled = false;
    });
  }
  if (d.confirmCancel !== undefined) return $("#confirm-dialog").close();
  if (d.answer !== undefined) return answer(d.answer);
  if (d.quick) return startRun(JSON.parse(d.quick));
  if (d.run) {
    location.hash = "#/runs";
    state.viewedRunId = Number(d.run);
    if (current() === "runs") showRun(Number(d.run));
    return;
  }
  if (d.stop) {
    t.disabled = true;
    try {
      await api(`/api/runs/${d.stop}/stop`, "POST", {});
      toast("Stopping the run");
    } catch (err) {
      toast(err.message);
      t.disabled = false;
    }
    return;
  }
  if (d.rerun) return startRun(JSON.parse(d.rerun));
  if (d.kit) return openKit(d.kit);
  if (t.classList.contains("sheet-close")) return closeKit();
  if (d.copy !== undefined) return copy(d.copy, d.what);
  if (d.copyLetter) return copy(letters.get(d.copyLetter) ?? "", "cover letter");
  if (d.write) {
    t.disabled = true;
    t.textContent = "Writing…";
    try {
      await loadLetter(d.write, d.regenerate === "true");
    } catch (err) {
      toast(err.message);
      t.disabled = false;
      t.textContent = "Try again";
    }
    return;
  }
  if (d.cv) {
    t.disabled = true;
    t.textContent = "Tailoring… this takes a minute";
    try {
      const { url } = await api(`/api/jobs/${encodeURIComponent(d.cv)}/cv`, "POST", {
        regenerate: d.regenerate === "true",
      });
      if (state.kitJob?.jobId === d.cv) state.kitJob.cvUrl = `${url}&v=${Date.now()}`;
      toast("CV ready");
      renderKit();
    } catch (err) {
      toast(err.message);
      t.disabled = false;
      t.textContent = "Try again";
    }
    return;
  }
  if (d.status) {
    t.disabled = true;
    try {
      await setStatus(d.job, d.status);
    } catch (err) {
      toast(err.message);
      t.disabled = false;
    }
    return;
  }
  if (d.filter) return setJobQuery({ view: d.filter });
  if (d.sort) {
    const same = state.jobs.sort === d.sort;
    const flipped = state.jobs.dir === "asc" ? "desc" : "asc";
    return setJobQuery({
      sort: d.sort,
      dir: same ? flipped : defaultDir(d.sort),
    });
  }
  if (t.id === "job-dir") return setJobQuery({ dir: state.jobs.dir === "asc" ? "desc" : "asc" });
  if (d.clearFilters !== undefined) {
    for (const id of ["#job-search", "#job-min-score", "#job-status"]) $(id).value = "";
    return setJobQuery({ q: "", source: "", status: "", minScore: "" });
  }
  if (d.goto) {
    const scope = t.closest("[data-pager]").dataset.pager;
    if (scope === "jobs") return setJobQuery({ page: Number(d.goto) });
    state.runsPage = Number(d.goto);
    return renderRunHistory();
  }
  if (d.noteStart) {
    editingNote = Number(d.noteStart);
    renderNotes();
    return $("[data-note-edit] textarea")?.focus();
  }
  if (d.noteCancel !== undefined) {
    editingNote = null;
    return renderNotes();
  }
  if (d.noteDelete) {
    if (!confirmArmed(t)) return;
    const jobId = state.kitJob.jobId;
    try {
      await api(`/api/notes/${d.noteDelete}`, "DELETE", {});
      const id = Number(d.noteDelete);
      state.notes.set(
        jobId,
        state.notes.get(jobId).filter((n) => n.id !== id),
      );
      renderNotes();
      syncNoteCount(jobId);
      toast("Note deleted");
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (t.id === "new-schedule") return openScheduleForm(null);
  if (t.id === "cancel-schedule") {
    editing = null;
    $("#schedule-form").hidden = true;
    return;
  }
  if (d.edit) return openScheduleForm(state.schedules.find((s) => s.id === Number(d.edit)));
  if (d.fire) {
    try {
      const { run } = await api(`/api/schedules/${d.fire}/run`, "POST", {});
      if (run.status === "skipped") toast("Skipped: another run is still going");
      else {
        state.viewedRunId = run.id;
        watchRun(run.id);
        location.hash = "#/runs";
      }
    } catch (err) {
      toast(err.message);
    }
    return;
  }
  if (d.delete) {
    if (!confirmArmed(t)) return;
    try {
      await api(`/api/schedules/${d.delete}`, "DELETE", {});
      toast("Schedule deleted");
      if (editing === Number(d.delete)) editing = null;
      route();
    } catch (err) {
      toast(err.message);
    }
  }
});

document.addEventListener("change", async (e) => {
  const t = e.target;
  if ("appearance" in t.dataset) {
    const before = document.documentElement.dataset.theme ?? "system";
    applyAppearance(t.value);
    try {
      await api("/api/appearance", "PUT", { appearance: t.value });
    } catch (err) {
      applyAppearance(before);
      toast(err.message);
    }
    return;
  }
  if (t.id === "job-source") return setJobQuery({ source: t.value });
  if (t.id === "job-status") return setJobQuery({ status: t.value });
  if (t.id === "job-sort") return setJobQuery({ sort: t.value, dir: defaultDir(t.value) });
  if (t.dataset.pageSize !== undefined) return setJobQuery({ pageSize: Number(t.value) });
  if (t.dataset.setStatus) {
    if (!t.value) return;
    t.disabled = true;
    try {
      await setStatus(t.dataset.setStatus, t.value);
    } catch (err) {
      toast(err.message);
      t.value = "";
      t.disabled = false;
    }
    return;
  }
  if (t.name === "command") {
    const form = t.form;
    const fields = $("#task-fields", form);
    if (fields) fields.innerHTML = taskFields({ command: t.value, apply: true });
    return;
  }
  if (t.name === "preset" && t.value) {
    t.form.elements.cron.value = t.value;
    return previewCron();
  }
  if (t.dataset.toggle) {
    const s = state.schedules.find((x) => x.id === Number(t.dataset.toggle));
    try {
      await api(`/api/schedules/${s.id}`, "PUT", {
        name: s.name,
        cron: s.cron,
        timezone: s.timezone,
        task: s.task,
        enabled: t.checked,
      });
      toast(t.checked ? "Schedule on" : "Schedule paused");
      route();
    } catch (err) {
      toast(err.message);
      t.checked = !t.checked;
    }
  }
});

document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.id === "job-search") debouncedJobQuery({ q: t.value });
  else if (t.id === "job-min-score") debouncedJobQuery({ minScore: t.value });
  else if (t.dataset.letter) letters.set(t.dataset.letter, t.value);
  else if (t.name === "cron" || t.name === "timezone") {
    if (t.name === "cron") {
      const preset = t.form.elements.preset;
      preset.value = PRESETS.some(([c]) => c === t.value.trim()) ? t.value.trim() : "";
    }
    previewCron();
  }
});

document.addEventListener("submit", async (e) => {
  const f = e.target;
  e.preventDefault();
  const button = $("button[type=submit]", f);
  if (button) button.disabled = true;
  try {
    if (f.dataset.auth) {
      await authForm(f);
    } else if (f.id === "keys-form") {
      await saveKeys(f);
    } else if (f.id === "boards-form") {
      await saveBoards(f);
    } else if (f.id === "cv-form") {
      await uploadCv(f);
    } else if (f.id === "launch") {
      await startRun(readTask(f), f.elements.interactive.checked);
    } else if (f.id === "note-form") {
      const jobId = state.kitJob.jobId;
      const note = await api(`/api/jobs/${encodeURIComponent(jobId)}/notes`, "POST", {
        body: f.elements.body.value,
      });
      state.notes.set(jobId, [note, ...(state.notes.get(jobId) ?? [])]);
      f.reset();
      renderNotes();
      syncNoteCount(jobId);
      toast("Note saved");
    } else if (f.dataset.noteEdit) {
      const jobId = state.kitJob.jobId;
      const note = await api(`/api/notes/${f.dataset.noteEdit}`, "PUT", {
        body: f.elements.body.value,
      });
      state.notes.set(
        jobId,
        state.notes.get(jobId).map((n) => (n.id === note.id ? note : n)),
      );
      editingNote = null;
      renderNotes();
      toast("Note saved");
    } else if (f.id === "answer-form") {
      await answer(f.elements.answer.value);
    } else if (f.id === "schedule-form") {
      const body = {
        name: f.elements.name.value,
        cron: f.elements.cron.value,
        timezone: f.elements.timezone.value,
        task: readTask(f),
        enabled: f.elements.enabled.checked,
      };
      if (editing === "new") await api("/api/schedules", "POST", body);
      else await api(`/api/schedules/${editing}`, "PUT", body);
      toast(editing === "new" ? "Schedule created" : "Schedule saved");
      editing = null;
      await route();
    } else if (f.id === "settings-form") {
      await api("/api/settings", "PUT", {
        provider: f.elements.provider.value,
        model: f.elements.model.value,
        headless: f.elements.headless.checked,
        tailorCv: f.elements.tailorCv.checked,
        notify: f.elements.notify.checked,
      });
      toast("Run settings saved");
    } else if (f.id === "criteria-form") {
      const fd = new FormData(f);
      const list = (k) =>
        String(fd.get(k) ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      await api("/api/criteria", "PUT", {
        employmentTypes: fd.getAll("employmentTypes"),
        workModes: fd.getAll("workModes"),
        minHourlyUsd: Number(fd.get("minHourlyUsd")),
        maxApplicants: Number(fd.get("maxApplicants")),
        minMatchScore: Number(fd.get("minMatchScore")),
        maxApplicationsPerRun: Number(fd.get("maxApplicationsPerRun")),
        maxJobsToMatch: Number(fd.get("maxJobsToMatch")),
        candidateCountry: String(fd.get("candidateCountry")),
        applyWhenApplicantsUnknown: fd.get("applyWhenApplicantsUnknown") === "on",
        keywords: list("keywords"),
        excludeKeywords: list("excludeKeywords"),
        extraInstructions: String(fd.get("extraInstructions")),
      });
      toast("Search settings saved");
    }
  } catch (err) {
    toast(err.message);
  } finally {
    if (button) button.disabled = false;
    syncBusy();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#sheet").hidden) closeKit();
  const form = e.target.closest?.("#note-form, [data-note-edit]");
  if (form && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    form.requestSubmit();
  }
});
$("#sheet-backdrop").addEventListener("click", closeKit);

for (const type of ["pointerdown", "keydown", "wheel", "touchstart"])
  document.addEventListener(type, noteActivity, {
    passive: true,
    capture: true,
  });
window.addEventListener("blur", armBlurLock);
window.addEventListener("focus", () => clearTimeout(blurTimer));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) armBlurLock();
  else clearTimeout(blurTimer);
});
// Closing the dialog any way (Cancel, Escape) without confirming cancels the change.
$("#confirm-dialog").addEventListener("close", () => settleConfirm(false));

async function boot() {
  state.jobs = loadJobQuery();
  window.addEventListener("hashchange", route);
  try {
    const a = await loadAuth();
    if (a.enabled && !a.unlocked) {
      showLock();
      return;
    }
  } catch {
    // The dashboard is down; route() shows its own error below.
  } finally {
    // The shell stays hidden until we know whether to show it, so a locked tab never flashes it.
    document.body.classList.remove("booting");
  }
  await route();
  refreshSummary();
}
boot();
setInterval(refreshSummary, 8000);
setInterval(checkIdle, 15_000);
setInterval(securityTick, 1000);
