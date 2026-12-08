var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/panel/logs.ts
var fs = __toESM(require("fs"));

// src/panel/MenuActions.ts
var PANEL_MENU_ACTIONS = {
  "server": { page: "main", target: "btnToggle", invoke: "click", waitFor: "server" },
  "restart": { page: "main", target: "btnRestart", invoke: "click" },
  "copy-endpoint": { page: "main", target: "btnCopyEndpoint", invoke: "click", waitFor: "dashboard" },
  "copy-cli": { page: "main", target: "btnCopyCli", invoke: "click", waitFor: "dashboard" },
  "refresh-status": { page: "main", target: "btnRefreshStatus", invoke: "click" },
  "open-project": { page: "main", target: "btnOpenProject", invoke: "click", waitFor: "dashboard" },
  "call-history": { page: "main", target: "callHistory" },
  "clear-calls": { page: "main", target: "btnClearCalls", invoke: "click" },
  "logs": { page: "logs", target: "logConsole" },
  "copy-logs": { page: "logs", target: "btnCopy", invoke: "click" },
  "clear-logs": { page: "logs", target: "btnClear", invoke: "click" },
  "toolchain": { page: "config", target: "toolchainSettings", waitFor: "clients" },
  "client": { page: "config", target: "mcpClientSelect", waitFor: "clients" },
  "scan-clients": { page: "config", target: "btnRefreshMcp", invoke: "click" },
  "configure-client": { page: "config", target: "btnInjectMcp", invoke: "click", waitFor: "clients" },
  "configure-all": { page: "config", target: "btnInjectAll", invoke: "click", waitFor: "clients" },
  "connection": { page: "main", target: "serverSettings" },
  "port": { page: "main", target: "portInput", waitFor: "server" },
  "host": { page: "main", target: "hostInput", waitFor: "server" },
  "apply-host": { page: "main", target: "btnApplyHost", invoke: "click", waitFor: "server" },
  "auto-start": { page: "main", target: "autoStartCheck", invoke: "toggle", waitFor: "server" },
  "tools": { page: "config", target: "toolExposureSettings" },
  "preset": { page: "config", target: "toolPresetSelect", waitFor: "tools" },
  "preset-name": { page: "config", target: "toolPresetName", waitFor: "tools" },
  "tool-mode": { page: "config", target: "toolProfileMode", waitFor: "tools" },
  "search-tools": { page: "config", target: "toolSearch" },
  "hide-compat": { page: "config", target: "hideCompatTools", invoke: "toggle", waitFor: "tools" },
  "reload-presets": { page: "config", target: "btnLoadPresets", invoke: "click" },
  "select-tools": { page: "config", target: "btnSelectAllTools", invoke: "click", waitFor: "tools" },
  "clear-tools": { page: "config", target: "btnClearTools", invoke: "click", waitFor: "tools" },
  "reset-tools": { page: "config", target: "btnResetTools", invoke: "click", waitFor: "tools" },
  "save-preset": { page: "config", target: "btnSavePreset", invoke: "click", waitFor: "tools" },
  "export-presets": { page: "config", target: "btnExportPresets", invoke: "click", waitFor: "tools" },
  "import-presets": { page: "config", target: "btnImportPresets", invoke: "click", waitFor: "tools" },
  "screenshots": { page: "config", target: "screenshotSettings" },
  "screenshot-width": { page: "config", target: "screenshotWidthInput", waitFor: "server" },
  "screenshot-throttle": { page: "config", target: "screenshotThrottleInput", waitFor: "server" },
  "save-screenshots": { page: "config", target: "btnSaveScreenshotSettings", invoke: "click", waitFor: "server" }
};
async function runPanelMenu(panel, name) {
  if (!Object.prototype.hasOwnProperty.call(PANEL_MENU_ACTIONS, name)) throw new Error("\u672A\u77E5\u7684 MCP \u83DC\u5355\u64CD\u4F5C\uFF1A" + name);
  const action = PANEL_MENU_ACTIONS[name], els = panel.menuElements;
  if (action.page === "logs") {
    if (!await panel.logsReady || panel.logsClosed) return;
  } else {
    panel.switchMenuTab(
      action.page === "config" ? els.tabConfig : els.tabMain,
      action.page === "config" ? els.panelConfig : els.panelMain
    );
    await (action.page === "config" ? panel.menuToolsReady : Promise.all([panel.menuServerReady, panel.menuDashboardReady]));
    let ready = true;
    if (action.waitFor === "clients") {
      ready = await panel.fetchMcpClients(els);
    } else if (action.waitFor) {
      const pending = { server: panel.menuServerReady, dashboard: panel.menuDashboardReady, tools: panel.menuToolsReady };
      ready = action.waitFor === "dashboard" && !!panel.dashboardData || await pending[action.waitFor];
    }
    if (panel.dashboardClosed) return;
    if (!ready) throw new Error("\u9762\u677F\u6570\u636E\u8BFB\u53D6\u5931\u8D25\uFF0C\u8BF7\u91CD\u65B0\u8BFB\u53D6\u540E\u64CD\u4F5C");
  }
  const target = panel.shadowRoot.querySelector("#" + action.target);
  if (!target) throw new Error("\u627E\u4E0D\u5230\u83DC\u5355\u5BF9\u5E94\u7684\u9762\u677F\u9009\u9879\uFF1A" + action.target);
  if (target.disabled) throw new Error("\u5F53\u524D\u72B6\u6001\u4E0B\u8BE5\u64CD\u4F5C\u4E0D\u53EF\u7528\uFF0C\u8BF7\u5148\u68C0\u67E5\u9762\u677F\u72B6\u6001");
  for (let parent = target.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === "DETAILS") parent.open = true;
  }
  target.scrollIntoView({ block: "center" });
  target.focus();
  if (action.invoke === "toggle") {
    if (target.tagName === "UI-CHECKBOX") target.value = !target.value;
    else target.checked = !target.checked;
    target.dispatchEvent(new Event("change", { bubbles: true }));
  } else if (action.invoke === "click") target.click();
}

// src/panel/logs.ts
var LEVELS = { info: "\u4FE1\u606F", success: "\u6210\u529F", warn: "\u8B66\u544A", error: "\u9519\u8BEF", mcp: "MCP" };
var MAX_LOGS = 2e3;
Editor.Panel.extend({
  style: fs.readFileSync(Editor.url("packages://mcp-bridge/panel/logs.css"), "utf8"),
  template: fs.readFileSync(Editor.url("packages://mcp-bridge/panel/logs.html"), "utf8"),
  messages: {
    "mcp-bridge:on-log"(event, log) {
      if (this.logsClosed || !this.logs) return;
      this.appendLog(log);
    },
    "mcp-bridge:on-logs-cleared"() {
      if (this.logsClosed || !this.logs) return;
      this.logsGeneration++;
      this.logs = [];
      this.renderLogs();
      this.finishLogsReady(true);
    }
  },
  async run(argv) {
    if (!(argv == null ? void 0 : argv.menuAction)) return;
    try {
      await runPanelMenu(this, argv.menuAction);
    } catch (err) {
      this.shadowRoot.querySelector("#logNotice").textContent = String(err.message || err);
    }
  },
  ready() {
    this.logsClosed = false;
    this.logsGeneration = (this.logsGeneration || 0) + 1;
    this.logs = [];
    this.rows = /* @__PURE__ */ new Map();
    this.logsReady = new Promise((resolve) => {
      this.resolveLogsReady = resolve;
    });
    const root = this.shadowRoot;
    root.querySelector("#logLevel").addEventListener("change", () => this.renderLogs());
    root.querySelector("#logSearch").addEventListener("input", () => this.renderLogs());
    root.querySelector("#logFollow").addEventListener("change", () => this.followLatest());
    root.querySelector("#btnCopy").addEventListener("click", () => {
      const entries = this.logs.filter((log) => this.matchesLog(log));
      require("electron").clipboard.writeText(entries.map((log) => `[${log.time}] [${log.type}] ${log.content}`).join("\n"));
      root.querySelector("#logNotice").textContent = `\u5DF2\u590D\u5236 ${entries.length} \u6761\u65E5\u5FD7`;
    });
    root.querySelector("#btnClear").addEventListener("click", () => Editor.Ipc.sendToMain("mcp-bridge:clear-logs"));
    root.querySelector("#logConsole").addEventListener("scroll", () => {
      const view = root.querySelector("#logConsole");
      if (view.scrollHeight - view.scrollTop - view.clientHeight > 50) root.querySelector("#logFollow").checked = false;
    });
    const generation = this.logsGeneration;
    this.logsTimeout = setTimeout(() => {
      if (this.logsClosed || generation !== this.logsGeneration) return;
      root.querySelector("#logNotice").textContent = "\u5386\u53F2\u65E5\u5FD7\u8BFB\u53D6\u8D85\u65F6\uFF0C\u5173\u95ED\u540E\u91CD\u65B0\u6253\u5F00\u53EF\u91CD\u8BD5";
      this.finishLogsReady(true);
    }, 5e3);
    Editor.Ipc.sendToMain("mcp-bridge:get-logs", (err, entries) => {
      if (this.logsClosed || generation !== this.logsGeneration) return;
      clearTimeout(this.logsTimeout);
      if (err || !Array.isArray(entries)) {
        root.querySelector("#logNotice").textContent = "\u5386\u53F2\u65E5\u5FD7\u8BFB\u53D6\u5931\u8D25\uFF1A" + String(err || "\u65E0\u6570\u636E");
      } else {
        root.querySelector("#logNotice").textContent = "";
        const merged = /* @__PURE__ */ new Map();
        for (const log of entries.concat(this.logs)) merged.set(log.sequence, log);
        this.logs = Array.from(merged.values()).sort((a, b) => a.sequence - b.sequence).slice(-MAX_LOGS);
      }
      this.renderLogs();
      this.finishLogsReady(true);
    });
    this.renderLogs();
  },
  close() {
    this.logsClosed = true;
    this.logsGeneration++;
    clearTimeout(this.logsTimeout);
    this.finishLogsReady(false);
  },
  finishLogsReady(value) {
    clearTimeout(this.logsTimeout);
    if (this.resolveLogsReady) this.resolveLogsReady(value);
    this.resolveLogsReady = null;
  },
  matchesLog(log) {
    const root = this.shadowRoot, level = root.querySelector("#logLevel").value;
    const query = root.querySelector("#logSearch").value.trim().toLowerCase();
    return (!level || log.type === level) && (!query || `${log.time} ${log.type} ${log.content}`.toLowerCase().includes(query));
  },
  appendLog(log) {
    if (this.logs.some((entry) => entry.sequence === log.sequence)) return;
    this.logs.push(log);
    if (this.logs.length > MAX_LOGS) {
      const removed = this.logs.shift(), row = this.rows.get(removed.sequence);
      if (row) row.remove();
      this.rows.delete(removed.sequence);
    }
    const empty = this.shadowRoot.querySelector(".empty");
    if (this.matchesLog(log)) {
      if (empty) empty.remove();
      this.renderLog(log);
    }
    this.updateLogCount();
    this.followLatest();
  },
  renderLogs() {
    const view = this.shadowRoot.querySelector("#logConsole");
    view.textContent = "";
    this.rows.clear();
    for (const log of this.logs) if (this.matchesLog(log)) this.renderLog(log);
    this.updateLogCount();
    this.followLatest();
  },
  renderLog(log) {
    var _a;
    const row = document.createElement("div");
    row.className = "log-row " + (Object.prototype.hasOwnProperty.call(LEVELS, log.type) ? log.type : "info");
    const time = document.createElement("span"), type = document.createElement("span"), content = document.createElement("span");
    time.className = "log-time";
    time.textContent = ((_a = log.time.match(/\d{2}:\d{2}:\d{2}(?:\.\d+)?/)) == null ? void 0 : _a[0]) || log.time;
    time.title = log.time;
    type.className = "log-type";
    type.textContent = LEVELS[log.type] || log.type;
    content.className = "log-content";
    content.textContent = log.content;
    row.appendChild(time);
    row.appendChild(type);
    row.appendChild(content);
    this.shadowRoot.querySelector("#logConsole").appendChild(row);
    this.rows.set(log.sequence, row);
  },
  updateLogCount() {
    let empty = this.shadowRoot.querySelector(".empty");
    if (!this.rows.size) {
      if (!empty) {
        empty = document.createElement("div");
        empty.className = "empty";
        this.shadowRoot.querySelector("#logConsole").appendChild(empty);
      }
      empty.textContent = this.logs.length ? "\u6CA1\u6709\u5339\u914D\u7684\u65E5\u5FD7" : "\u6682\u65E0\u65E5\u5FD7\uFF0CMCP \u8C03\u7528\u540E\u4F1A\u81EA\u52A8\u663E\u793A";
    }
    this.shadowRoot.querySelector("#logCount").textContent = `${this.rows.size} / ${this.logs.length} \u6761 \xB7 \u4FDD\u7559\u6700\u8FD1 ${MAX_LOGS} \u6761`;
  },
  followLatest() {
    if (!this.shadowRoot.querySelector("#logFollow").checked) return;
    const view = this.shadowRoot.querySelector("#logConsole");
    view.scrollTop = view.scrollHeight;
  }
});
