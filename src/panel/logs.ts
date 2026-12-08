import * as fs from "fs";
import { runPanelMenu } from "./MenuActions";

const LEVELS = { info: "信息", success: "成功", warn: "警告", error: "错误", mcp: "MCP" };
const MAX_LOGS = 2000;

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
            // 清空前的历史回执不能把旧日志重新放回窗口。
            this.logsGeneration++;
            this.logs = [];
            this.renderLogs();
            this.finishLogsReady(true);
        },
    },
    async run(argv) {
        if (!argv?.menuAction) return;
        try { await runPanelMenu(this, argv.menuAction); }
        catch (err) { this.shadowRoot.querySelector("#logNotice").textContent = String(err.message || err); }
    },
    ready() {
        this.logsClosed = false;
        this.logsGeneration = (this.logsGeneration || 0) + 1;
        this.logs = [];
        this.rows = new Map();
        this.logsReady = new Promise(resolve => { this.resolveLogsReady = resolve; });
        const root = this.shadowRoot;
        root.querySelector("#logLevel").addEventListener("change", () => this.renderLogs());
        root.querySelector("#logSearch").addEventListener("input", () => this.renderLogs());
        root.querySelector("#logFollow").addEventListener("change", () => this.followLatest());
        root.querySelector("#btnCopy").addEventListener("click", () => {
            const entries = this.logs.filter(log => this.matchesLog(log));
            require("electron").clipboard.writeText(entries.map(log => `[${log.time}] [${log.type}] ${log.content}`).join("\n"));
            root.querySelector("#logNotice").textContent = `已复制 ${entries.length} 条日志`;
        });
        root.querySelector("#btnClear").addEventListener("click", () => Editor.Ipc.sendToMain("mcp-bridge:clear-logs"));
        // 用户上滚阅读历史时，暂停跟随，避免下一条日志打断阅读。
        root.querySelector("#logConsole").addEventListener("scroll", () => {
            const view = root.querySelector("#logConsole");
            if (view.scrollHeight - view.scrollTop - view.clientHeight > 50) root.querySelector("#logFollow").checked = false;
        });
        const generation = this.logsGeneration;
        this.logsTimeout = setTimeout(() => {
            if (this.logsClosed || generation !== this.logsGeneration) return;
            root.querySelector("#logNotice").textContent = "历史日志读取超时，关闭后重新打开可重试";
            this.finishLogsReady(true);
        }, 5000);
        Editor.Ipc.sendToMain("mcp-bridge:get-logs", (err, entries) => {
            if (this.logsClosed || generation !== this.logsGeneration) return;
            clearTimeout(this.logsTimeout);
            if (err || !Array.isArray(entries)) {
                root.querySelector("#logNotice").textContent = "历史日志读取失败：" + String(err || "无数据");
            } else {
                root.querySelector("#logNotice").textContent = "";
                // 历史读取期间到达的实时日志按序号合并，避免重复或遗漏。
                const merged = new Map();
                for (const log of entries.concat(this.logs)) merged.set(log.sequence, log);
                this.logs = Array.from(merged.values()).sort((a: any, b: any) => a.sequence - b.sequence).slice(-MAX_LOGS);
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
        if (this.logs.some(entry => entry.sequence === log.sequence)) return;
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
        const row = document.createElement("div");
        row.className = "log-row " + (Object.prototype.hasOwnProperty.call(LEVELS, log.type) ? log.type : "info");
        const time = document.createElement("span"), type = document.createElement("span"), content = document.createElement("span");
        time.className = "log-time";
        time.textContent = log.time.match(/\d{2}:\d{2}:\d{2}(?:\.\d+)?/)?.[0] || log.time;
        time.title = log.time;
        type.className = "log-type"; type.textContent = LEVELS[log.type] || log.type;
        content.className = "log-content"; content.textContent = log.content;
        row.appendChild(time); row.appendChild(type); row.appendChild(content);
        this.shadowRoot.querySelector("#logConsole").appendChild(row);
        this.rows.set(log.sequence, row);
    },
    updateLogCount() {
        let empty = this.shadowRoot.querySelector(".empty");
        if (!this.rows.size) {
            if (!empty) {
                empty = document.createElement("div"); empty.className = "empty";
                this.shadowRoot.querySelector("#logConsole").appendChild(empty);
            }
            empty.textContent = this.logs.length ? "没有匹配的日志" : "暂无日志，MCP 调用后会自动显示";
        }
        this.shadowRoot.querySelector("#logCount").textContent = `${this.rows.size} / ${this.logs.length} 条 · 保留最近 ${MAX_LOGS} 条`;
    },
    followLatest() {
        if (!this.shadowRoot.querySelector("#logFollow").checked) return;
        const view = this.shadowRoot.querySelector("#logConsole");
        view.scrollTop = view.scrollHeight;
    },
});
