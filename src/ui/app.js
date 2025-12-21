const state = {
  config: {},
  metrics: {},
  app: {},
  debug: false,
  wallet: {
    address: null,
    connected: false,
  },
};

const fields = new Map();

document.querySelectorAll("[data-field]").forEach((el) => {
  const key = el.getAttribute("data-field");
  if (!fields.has(key)) {
    fields.set(key, []);
  }
  fields.get(key).push(el);
});

const lists = {
  decisions: document.querySelector("[data-list='decisions']"),
  open_orders: document.querySelector("[data-list='open_orders']"),
  fills: document.querySelector("[data-list='fills']"),
  legging: document.querySelector("[data-list='legging']"),
  merges: document.querySelector("[data-list='merges']"),
  metrics: document.querySelector("[data-list='metrics']"),
};

const tables = {
  limits: document.querySelector("[data-table='limits']"),
  strategy: document.querySelector("[data-table='strategy']"),
};

const markers = {
  fill: document.querySelector("[data-marker='fill']"),
  threshold: document.querySelector("[data-marker='threshold']"),
  pair: document.querySelector("[data-marker='pair']"),
};

const navItems = document.querySelectorAll(".nav-item");
const views = document.querySelectorAll(".view");

navItems.forEach((item) => {
  item.addEventListener("click", () => {
    const target = item.getAttribute("data-target");
    navItems.forEach((nav) => nav.classList.remove("active"));
    item.classList.add("active");
    views.forEach((view) => {
      view.classList.toggle("active", view.getAttribute("data-view") === target);
    });
  });
});

function setField(key, value) {
  const nodes = fields.get(key) || [];
  nodes.forEach((el) => {
    el.textContent = value;
  });
}

function formatUsd(value) {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return "-";
  }
  return `$${Number(value).toFixed(2)}`;
}

function formatNumber(value, digits = 2) {
  if (value === undefined || value === null || Number.isNaN(value)) {
    return "-";
  }
  return Number(value).toFixed(digits);
}

function formatTime(value) {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleTimeString();
}

function updateConfig(config) {
  state.config = config || {};
  setField("market_id", config.marketId || "MARKET");
  setField("merge_threshold", config.mergeThresholdShares ?? "-");
  setField("admin_address", config.dashboardAdminAddress || "Not set");

  renderTable(tables.limits, {
    MAX_USDC_EXPOSURE: config.maxUsdcExposure,
    MAX_SHARES_PER_ORDER: config.maxSharesPerOrder,
    MAX_ORDERS_PER_MIN: config.maxOrdersPerMin,
    MAX_SLIPPAGE_BPS: config.maxSlippageBps,
    SKEW_MIN: config.skewMin,
    SKEW_MAX: config.skewMax,
  });

  renderTable(tables.strategy, {
    EDGE_BPS: config.edgeBps,
    LOT_SIZE_SHARES: config.lotSizeShares,
    PROFIT_BUFFER_USDC: config.profitBufferUsdc,
    TIME_IN_FORCE: config.timeInForce,
  });
}

function updateState(appState) {
  if (!appState) {
    return;
  }
  state.app = appState;
  const bot = appState.bot || {};
  const market = appState.market || {};
  const recycling = appState.recycling || {};
  const health = appState.health || {};

  setField("mode", appState.mode || "-");
  setField("locked_profit", formatUsd(bot.lockedProfit));
  setField("avg_pair_cost", formatUsd(bot.avgPairCost));
  setField("cost_total", formatUsd(bot.costTotal));
  setField("paired_qty", formatNumber(bot.pairedQty || 0, 0));
  setField("q_yes", formatNumber(bot.qYes || 0, 0));
  setField("q_no", formatNumber(bot.qNo || 0, 0));

  setField("best_bid_yes", formatNumber(market.bestBidYes, 3));
  setField("best_ask_yes", formatNumber(market.bestAskYes, 3));
  setField("best_bid_no", formatNumber(market.bestBidNo, 3));
  setField("best_ask_no", formatNumber(market.bestAskNo, 3));
  setField("midprice", formatNumber(market.midprice, 3));
  setField("midprice_yes", formatNumber(market.midpriceYes, 3));
  setField("midprice_no", formatNumber(market.midpriceNo, 3));
  setField("last_update", formatTime(market.lastUpdatedAt));
  setField("last_book", formatJson(market.lastBook));

  setField("mergeable_shares", formatNumber(recycling.mergeableShares, 0));
  setField("last_reconciled", formatTime(health.lastReconciledAt));
  updateCircuitBreakers(health);

  const wsStatus = health.wsConnected ? "Connected" : "Disconnected";
  setField("ws_status", wsStatus);
  setField("ws_last", formatTime(health.lastWsMessageAt));
  setField("error_count", String(health.errors ?? 0));

  setField("last_decision", bot.lastDecision?.action || "-");
  setField("last_decision_reason", bot.lastDecision?.reason || "-");

  renderList(lists.decisions, (bot.decisions || []).slice(0, 8), (item) => {
    return `
      <div class="list-item">
        <strong>${item.action}</strong>
        <div class="muted">${formatTime(item.ts)} · ${item.reason || "-"}</div>
      </div>
    `;
  });

  renderList(lists.open_orders, (appState.orders?.open || []).slice(0, 8), (item) => {
    return `
      <div class="list-item">
        <strong>${item.side} ${item.size} @ ${item.price}</strong>
        <div class="muted">${item.status || "-"} · ${formatTime(item.ts)}</div>
      </div>
    `;
  });

  renderList(lists.fills, (appState.orders?.fills || []).slice(0, 8), (item) => {
    return `
      <div class="list-item">
        <strong>${item.side} ${item.size} @ ${item.price}</strong>
        <div class="muted">${item.status || "-"} · ${formatTime(item.ts)}</div>
      </div>
    `;
  });

  renderList(lists.legging, (appState.orders?.leggingIncidents || []).slice(0, 6), (item) => {
    return `
      <div class="list-item">
        <strong>${item.filledLeg?.side || "-"} leg filled</strong>
        <div class="muted">${item.status} · ${formatTime(item.ts)}</div>
      </div>
    `;
  });

  renderList(lists.merges, (recycling.history || []).slice(0, 6), (item) => {
    return `
      <div class="list-item">
        <strong>${item.mergeableShares} shares merged</strong>
        <div class="muted">${formatTime(item.ts)} · ${item.txHash ? `tx ${shortHash(item.txHash)}` : "pending"}</div>
      </div>
    `;
  });

  const rateLimits = appState.rateLimits || {};
  setField("rate_limit_clob", formatNumber(rateLimits.clob_rest?.tokens, 0));
  setField("rate_limit_data", formatNumber(rateLimits.data_api?.tokens, 0));

  const inspector = appState.apiInspector || {};
  setField("rest_inspector", formatJson(inspector.rest));
  setField("ws_inspector", formatJson(inspector.ws));
  setField("rtds_inspector", formatJson(inspector.rtds));

  updateAdminStatus();
  updateSpreadIndicator();
}

function updateMetrics(metrics) {
  state.metrics = metrics || {};
  const counters = metrics?.counters || [];
  renderList(lists.metrics, counters.slice(0, 10), (item) => {
    return `
      <div class="list-item">
        <strong>${item.name}</strong>
        <div class="muted">${formatLabel(item.labels)} · ${item.value}</div>
      </div>
    `;
  });
}

function updateSpreadIndicator() {
  const market = state.app.market || {};
  const config = state.config || {};
  const bestAskYes = Number(market.bestAskYes);
  const bestAskNo = Number(market.bestAskNo);
  if (!Number.isFinite(bestAskYes) || !Number.isFinite(bestAskNo)) {
    setField("pair_cost", "-");
    setField("edge_value", "-");
    setField("edge_threshold", "-");
    setField("edge_status", "Waiting for data...");
    if (markers.fill) {
      markers.fill.style.width = "0%";
    }
    return;
  }

  const pairCost = bestAskYes + bestAskNo;
  const edge = 1 - pairCost;
  const thresholdCost = 1 - (Number(config.edgeBps || 0) / 10_000);

  setField("pair_cost", formatNumber(pairCost, 4));
  setField("edge_value", formatNumber(edge, 4));
  setField("edge_threshold", formatNumber(thresholdCost, 4));

  const min = 0.9;
  const max = 1.1;
  const clamped = Math.min(Math.max(pairCost, min), max);
  const clampedThreshold = Math.min(Math.max(thresholdCost, min), max);
  const percent = ((clamped - min) / (max - min)) * 100;
  const thresholdPercent = ((clampedThreshold - min) / (max - min)) * 100;

  if (markers.fill) {
    markers.fill.style.width = `${percent}%`;
  }
  if (markers.pair) {
    markers.pair.style.left = `${percent}%`;
  }
  if (markers.threshold) {
    markers.threshold.style.left = `${thresholdPercent}%`;
  }

  if (pairCost <= thresholdCost) {
    setField("edge_status", "Edge available: within threshold");
  } else {
    setField("edge_status", "No edge: above threshold");
  }
}

function renderList(container, items, renderer) {
  if (!container) {
    return;
  }
  if (!items || items.length === 0) {
    container.innerHTML = '<div class="placeholder">No data yet</div>';
    return;
  }
  container.innerHTML = items.map(renderer).join("");
}

function renderTable(container, entries) {
  if (!container) {
    return;
  }
  const rows = Object.entries(entries).map(([key, value]) => {
    return `
      <div class="table-row">
        <div>${key}</div>
        <div>${value ?? "-"}</div>
        <div></div>
        <div></div>
      </div>
    `;
  });
  container.innerHTML = `
    <div class="table-row header">
      <div>Key</div>
      <div>Value</div>
      <div></div>
      <div></div>
    </div>
    ${rows.join("")}
  `;
}

function formatLabel(labels) {
  if (!labels) {
    return "";
  }
  return Object.entries(labels)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
}

function formatJson(value) {
  if (!value) {
    return "No data";
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function shortHash(hash) {
  if (!hash) {
    return "";
  }
  return `${hash.slice(0, 6)}...${hash.slice(-4)}`;
}

async function fetchJson(path) {
  const response = await fetch(path, { credentials: "include" });
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }
  return response.json();
}

async function loadInitial() {
  try {
    const [config, appState, metrics] = await Promise.all([
      fetchJson("/config"),
      fetchJson("/state"),
      fetchJson("/metrics"),
    ]);
    updateConfig(config);
    updateState(appState);
    updateMetrics(metrics);
  } catch (error) {
    console.warn("Initial load failed", error);
  }
}

function setupSse() {
  const source = new EventSource("/events");
  source.addEventListener("state", (event) => {
    try {
      const data = JSON.parse(event.data);
      updateState(data);
    } catch (error) {
      console.warn("Failed to parse state", error);
    }
  });
  source.addEventListener("error", () => {
    setField("ws_status", "SSE reconnecting");
  });
}

function setupDebugToggle() {
  const stored = localStorage.getItem("gabagool_debug");
  state.debug = stored === "true";
  document.body.classList.toggle("debug-on", state.debug);
  setField("debug_state", state.debug ? "ON" : "OFF");

  document.querySelectorAll("[data-action='toggle-debug']").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.debug = !state.debug;
      localStorage.setItem("gabagool_debug", String(state.debug));
      document.body.classList.toggle("debug-on", state.debug);
      setField("debug_state", state.debug ? "ON" : "OFF");
    });
  });
}

async function connectWallet() {
  if (!window.ethereum) {
    alert("No wallet detected. Install a wallet like MetaMask or Rainbow.");
    return;
  }
  try {
    const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
    const address = accounts?.[0];
    state.wallet.address = address;
    state.wallet.connected = Boolean(address);
    updateWalletFields();
  } catch (error) {
    console.warn("Wallet connect failed", error);
  }
}

function disconnectWallet() {
  state.wallet.address = null;
  state.wallet.connected = false;
  updateWalletFields();
}

function updateWalletFields() {
  setField("wallet_address", state.wallet.address || "Not connected");
  updateAdminStatus();
}

function updateAdminStatus() {
  const admin = state.config.dashboardAdminAddress;
  const connected = state.wallet.address;
  const isAdmin = admin && connected && admin.toLowerCase() === connected.toLowerCase();
  setField("admin_mode", isAdmin ? "Enabled" : "Disabled");
  setField("admin_status", isAdmin ? "Admin" : "Viewer");
  document.body.classList.toggle("admin-on", Boolean(isAdmin));
}

function setupWalletButtons() {
  document.querySelectorAll("[data-action='connect-wallet']").forEach((btn) => {
    btn.addEventListener("click", connectWallet);
  });
  document.querySelectorAll("[data-action='disconnect-wallet']").forEach((btn) => {
    btn.addEventListener("click", disconnectWallet);
  });
}

async function triggerKillSwitch() {
  try {
    const response = await fetch("/admin/kill-switch", { method: "POST", credentials: "include" });
    if (!response.ok) {
      throw new Error(`Kill switch failed: ${response.status}`);
    }
    setField("kill_switch", "Activated");
    setField("edge_status", "Emergency stop triggered");
    alert("Kill switch activated. The watcher will stop trading.");
  } catch (error) {
    console.warn("Kill switch error", error);
    alert("Failed to activate kill switch. Check auth or server logs.");
  }
}

function setupAdminActions() {
  document.querySelectorAll("[data-action='kill-switch']").forEach((btn) => {
    btn.addEventListener("click", triggerKillSwitch);
  });
}

function updateKillSwitch() {
  const killSwitch = state.config.killSwitchFile ? "Watching" : "Disabled";
  setField("kill_switch", killSwitch);
}

function updateCircuitBreakers(health) {
  const breakers = health?.circuitBreakers || {};
  const entries = Object.entries(breakers);
  if (entries.length === 0) {
    setField("circuit_breakers", "Monitoring");
    return;
  }
  const parts = entries.map(([name, info]) => {
    if (!info) {
      return `${name}: unknown`;
    }
    if (name === "ws_stale") {
      const ageMs = info.lastUpdateAgeMs ?? 0;
      const ageSec = Math.floor(ageMs / 1000);
      return `${name}: ${info.state}${ageSec ? ` ${ageSec}s` : ""}`;
    }
    const err = info.errorCount ?? 0;
    return `${name}: ${info.state} (${err})`;
  });
  setField("circuit_breakers", parts.join(" | "));
}

function setupMetricsPoll() {
  setInterval(async () => {
    try {
      const metrics = await fetchJson("/metrics");
      updateMetrics(metrics);
    } catch (error) {
      console.warn("Metrics poll failed", error);
    }
  }, 5000);
}

function init() {
  setupDebugToggle();
  setupWalletButtons();
  setupAdminActions();
  loadInitial();
  setupSse();
  setupMetricsPoll();
  updateKillSwitch();
}

init();
