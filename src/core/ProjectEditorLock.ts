import { realpathSync } from "fs";
import { createServer, Server } from "net";
import { projectIdentity } from "./ProjectContext";

// Windows 在进程退出时释放命名管道，扩展重载沿用当前编辑器已经取得的所有权。
const key = Symbol.for("mcp-bridge.project-editor-locks");

export async function claimProjectEditor(projectPath: string): Promise<void> {
    if (process.platform !== "win32") return;

    const id = projectIdentity(realpathSync.native(projectPath));
    const locks: Map<string, Promise<Server>> = process[key] || (process[key] = new Map());
    const existing = locks.get(id);
    if (existing) { await existing; return; }

    const acquired = new Promise<Server>((resolve, reject) => {
        const server = createServer(socket => socket.destroy());
        server.once("error", (error: NodeJS.ErrnoException) => {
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
    try { await acquired; }
    catch (error) { locks.delete(id); throw error; }
}
