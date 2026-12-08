"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.claimProjectEditor = claimProjectEditor;
const fs_1 = require("fs");
const net_1 = require("net");
const ProjectContext_1 = require("./ProjectContext");
// Windows 在进程退出时释放命名管道，扩展重载沿用当前编辑器已经取得的所有权。
const key = Symbol.for("mcp-bridge.project-editor-locks");
async function claimProjectEditor(projectPath) {
    if (process.platform !== "win32")
        return;
    const id = (0, ProjectContext_1.projectIdentity)(fs_1.realpathSync.native(projectPath));
    const locks = process[key] || (process[key] = new Map());
    const existing = locks.get(id);
    if (existing) {
        await existing;
        return;
    }
    const acquired = new Promise((resolve, reject) => {
        const server = (0, net_1.createServer)(socket => socket.destroy());
        server.once("error", (error) => {
            reject(error.code === "EADDRINUSE"
                ? new Error("同一工程已由另一个 Creator 实例占用。请使用已有窗口，或关闭重复窗口后重试。")
                : error);
        });
        server.listen("\\\\.\\pipe\\cocos-mcp-bridge-editor-" + id, () => {
            server.unref();
            resolve(server);
        });
    });
    locks.set(id, acquired);
    try {
        await acquired;
    }
    catch (error) {
        locks.delete(id);
        throw error;
    }
}
