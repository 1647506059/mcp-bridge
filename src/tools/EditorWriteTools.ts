import { CommandQueue } from "../core/CommandQueue";
import * as fs from "fs";
import * as crypto from "crypto";
import { isAssetRoot, validateAssetUrl } from "../utils/AssetUrl";
import { AssetPatcher } from "../utils/AssetPatcher";
import { assetImportError } from "../utils/AssetImportResult";
import { isTypeScriptSource, refreshAsset } from "./AssetRefresh";

declare const Editor: any;

const isProjectScript = (url: string) => isTypeScriptSource(url) || /\.js$/i.test(url);

/** 保留编辑器原有写入路径，只在完成回执/读回后交还执行权。 */
export class EditorWriteTools {
    /** 单文件与批量入口共用监听屏障，避免后台快照重复提交已经删除的资源。 */
    static deleteAsset(url, callback) {
        EditorWriteTools.deleteAssets([url], callback);
    }

    static deleteAssets(requested: string[], callback: Function) {
        const db = Editor.assetdb;
        let urls: string[], files: string[];
        try {
            if (!Array.isArray(requested) || !requested.length || requested.length > 500) throw new Error("删除路径数量必须为 1–500");
            for (const url of requested) {
                validateAssetUrl(url);
                if (isAssetRoot(url)) throw new Error("不允许删除资源根目录");
                if (!db.exists(url)) throw new Error("找不到资源: " + url);
            }
            // 合并重复项和已被父目录覆盖的子路径，原生删除只提交一次。
            urls = [...new Set(requested)].filter(url => !requested.some(parent => parent !== url && url.startsWith(parent + "/")));
            files = urls.map(url => {
                const file = db.urlToFspath(url);
                if (!file) throw new Error("资源路径无效: " + url);
                return file;
            });
        }
        catch (error) { callback(error); return; }
        EditorWriteTools.withAssetWatchPaused("资源删除", (done, reported) => {
            let replied = false;
            const pollDeleted = () => {
                try {
                    if (urls.every((url, index) => !db.exists(url) && !fs.existsSync(files[index]) && !fs.existsSync(files[index] + ".meta"))) {
                        return done(null, { deleted: urls });
                    }
                } catch (error) { done(error); return; }
                setTimeout(pollDeleted, reported() ? 500 : 30);
            };
            db.delete(urls, error => {
                if (replied) return;
                replied = true;
                if (error) done(error); else pollDeleted();
            });
        }, callback);
    }

    private static async waitForScriptCompilation(): Promise<void> {
        const compiler = Editor.ProjectCompiler?.compiler;
        const incremental = compiler?._compileScripts;
        if (typeof incremental?.flush !== "function" || !Array.isArray(compiler._scriptsToCompile)) {
            throw new Error("当前 Creator 无法确认项目脚本编译状态");
        }
        // Creator 2.4.15 的 compileScripts 可能提前返回，flush 返回实际增量编译批次。
        try {
            let previous: unknown;
            do {
                const pending = incremental.flush();
                if ((!pending || pending === previous) && compiler._scriptsToCompile.length) {
                    throw new Error("未取得待编译脚本的批次回执");
                }
                previous = pending;
                await pending;
            } while (compiler._scriptsToCompile.length);
        } catch (error) {
            throw new Error(`Creator 脚本编译批次失败，${error.message || error}`);
        }
    }

    /** watch-off 的完成状态才证明旧快照已提交并清除。 */
    private static withAssetWatchPaused(label: string, operation: Function, callback: Function, script = false) {
        const db = Editor.assetdb;
        let restoreWatch: boolean;
        try {
            if (typeof db.getWatchState !== "function" || typeof db.watchOFF !== "function" || typeof db.watchON !== "function") {
                throw new Error("当前 AssetDB 不支持监听状态屏障，未执行" + label);
            }
        } catch (error) { callback(error); return; }
        const release = CommandQueue.trackEditorOperation();
        let finished = false, reported = false, pollTimer, operationError = null, operationResult, restoring = false;
        let pausing = false, waitingToSubmit = false, submitted = false;
        const stopped = () => reported || (script && !!CommandQueue.getBlockedReason());
        const notSubmitted = () => new Error(script
            ? "尚未提交资源导入，" + (CommandQueue.getBlockedReason() || "等待 Creator 脚本编译超时")
            : "监听暂停超时，未执行" + label);
        const finish = error => {
            if (finished) return;
            finished = true; clearTimeout(deadline); clearTimeout(pollTimer);
            try { if (!reported) { reported = true; callback(error, operationResult); } } finally { release(); }
        };
        const deadline = setTimeout(() => {
            if (!pausing) return finish(notSubmitted());
            if (waitingToSubmit) return restore(notSubmitted());
            reported = true;
            const pending = script ? "、监听恢复或脚本编译" : "或监听恢复";
            CommandQueue.blockPending(label + pending + "尚未确认，请等待完成或重载插件，不能直接重试");
            callback(label + "超时，" + (script ? "导入或编译状态未知" : "数据库/磁盘/监听完成状态未知") + "，禁止直接重放");
        }, 30000);
        const later = poll => { pollTimer = setTimeout(poll, reported ? 500 : 30); };
        const pollRestored = () => {
            if (finished) return;
            try {
                if (!restoreWatch || db.getWatchState() === "watch-on") {
                    if (!script || !submitted) return finish(operationError);
                    // AssetDB 已派发本次变更，编译完成前继续持有同一工程的执行锁。
                    EditorWriteTools.waitForScriptCompilation().then(
                        () => finish(operationError), error => finish(operationError || error),
                    );
                    return;
                }
            }
            catch (error) { return finish(error); }
            later(pollRestored);
        };
        const restore = (error, result?) => {
            if (restoring) return;
            restoring = true; operationError = error; operationResult = result;
            try { if (restoreWatch) db.watchON(); pollRestored(); }
            catch (failure) { finish(new Error(`${error ? String(error) + "; " : ""}资源监听恢复失败: ${failure.message || failure}`)); }
        };
        const submit = () => {
            waitingToSubmit = false;
            if (restoring || finished) return;
            if (stopped()) return restore(notSubmitted());
            submitted = true;
            try { operation(restore, stopped); }
            catch (error) { restore(error); }
        };
        const pollPaused = () => {
            if (finished) return;
            try {
                if (db.getWatchState() !== "watch-off") { later(pollPaused); return; }
                if (stopped()) return restore(notSubmitted());
                if (!script) return submit();
                // 暂停监听可能提交旧快照，等该批脚本完成再执行本次写入。
                waitingToSubmit = true;
                EditorWriteTools.waitForScriptCompilation().then(submit, restore);
            } catch (error) { restore(error); }
        };
        const pause = () => {
            if (finished) return;
            if (stopped()) return finish(notSubmitted());
            try {
                const state = db.getWatchState();
                if (!["watch-on", "watch-off", "watch-starting", "watch-stopping"].includes(state)) {
                    return finish(new Error("未知资源监听状态: " + state));
                }
                restoreWatch = state === "watch-on" || state === "watch-starting";
                pausing = true;
                if (restoreWatch) db.watchOFF();
                pollPaused();
            } catch (error) { restore(error); }
        };
        if (script) EditorWriteTools.waitForScriptCompilation().then(pause, finish);
        else pause();
    }

    static moveAsset(source: string, target: string, callback: Function) {
        const db = Editor.assetdb;
        let sourceFile: string, targetFile: string, uuid: string, caseOnly: boolean;
        const conflict = () => !caseOnly && (db.exists(target) || fs.existsSync(targetFile) || fs.existsSync(targetFile + ".meta"));
        const refused = () => ({ code: "ASSET_DESTINATION_EXISTS", executed: false, retrySafe: false, source, target,
            recovery: { tool: "check_asset_ready", arguments: { target }, instruction: "核对目标资源后另选路径或显式处理冲突，禁止原样重试或覆盖。" } });
        try {
            validateAssetUrl(source); validateAssetUrl(target);
            if (isAssetRoot(source) || isAssetRoot(target)) throw new Error("不允许移动资源根目录");
            if (target.startsWith(source + "/")) throw new Error("不允许将资源移入自身子目录");
            if (!db.exists(source)) throw new Error("源资源不存在: " + source);
            sourceFile = db.urlToFspath(source); targetFile = db.urlToFspath(target); uuid = db.urlToUuid(source);
            if (!sourceFile || !targetFile || !uuid || !fs.existsSync(sourceFile)) throw new Error("源资源或目标路径尚未就绪");
            if (source === target) return callback(null, "资源路径未变化: " + target);
            caseOnly = process.platform === "win32" && sourceFile.toLowerCase() === targetFile.toLowerCase();
            if (conflict()) return callback(new Error("ASSET_DESTINATION_EXISTS: 目标已存在: " + target), refused());
        } catch (error) { callback(error); return; }
        EditorWriteTools.withAssetWatchPaused("资源移动", (done, reported) => {
            const move = () => {
                try {
                    if (reported()) return done(new Error("准备目录超时，未执行资源移动"));
                    if (conflict()) return done(new Error("ASSET_DESTINATION_EXISTS: 目标已存在: " + target), refused());
                    if (db.urlToUuid(source) !== uuid) return done(new Error("源资源身份已变化，未执行移动"));
                    let replied = false;
                    db.move(source, target, error => {
                        if (replied) return;
                        replied = true;
                        if (error) return done(error);
                        const poll = () => {
                            try {
                                if (db.urlToUuid(target) === uuid && (caseOnly || !db.exists(source)) &&
                                    fs.existsSync(targetFile) && fs.existsSync(targetFile + ".meta") &&
                                    (caseOnly || (!fs.existsSync(sourceFile) && !fs.existsSync(sourceFile + ".meta")))) {
                                    return done(null, "资源已移动到: " + target);
                                }
                            } catch (failure) { done(failure); return; }
                            setTimeout(poll, reported() ? 500 : 30);
                        };
                        poll();
                    });
                } catch (error) { done(error); }
            };
            const parent = target.slice(0, target.lastIndexOf("/"));
            if (db.exists(parent)) move();
            else AssetPatcher.safeCreateDirectory(parent, error => error ? done(error) : move());
        }, callback);
    }
    static updatePrefab(args, callback) {
        const url = args.path, uuid = Editor.assetdb.urlToUuid(url);
        if (!args.nodeId || !uuid) return callback("更新预制体需要有效 nodeId 和已存在的目标资源");
        CommandQueue.callSceneScriptWithTimeout("mcp-bridge", "get-prefab-update-state", {
            nodeId: args.nodeId, expected_scene_context: args.expected_scene_context
        }, (err, state) => {
            if (err) return callback(err, state);
            if (!state || state.rootId !== args.nodeId || state.assetUuid !== uuid) {
                return callback("节点必须是目标预制体的根实例，不能覆盖其他预制体或使用未关联的普通节点");
            }
            if (CommandQueue.getBlockedReason()) return callback(CommandQueue.getBlockedReason());
            if (state.mode === "prefab") {
                if (state.activePrefabUuid !== uuid) return callback("当前打开的预制体与目标不一致");
                CommandQueue.callSceneScriptWithTimeout("mcp-bridge", "save-prefab", {
                    expected_scene_context: state.sceneContext
                }, (saveErr, reply) => {
                    if (saveErr) return callback(saveErr, reply);
                    EditorWriteTools.refreshAfterWrite(url, callback);
                });
                return;
            }
            // Creator 2.4 的标准应用消息没有可靠回执：观察目标落盘，稳定后再等 AssetDB 同步。
            let file: string, before: string;
            const fingerprint = () => {
                const content = fs.readFileSync(file, "utf8");
                const data = JSON.parse(content);
                if (!Array.isArray(data) || data[0]?.__type__ !== "cc.Prefab") throw new Error("目标不是有效预制体数据");
                const stat = fs.statSync(file);
                return `${stat.mtimeMs}:${stat.size}:` + crypto.createHash("sha256").update(content).digest("hex");
            };
            try { file = Editor.assetdb.urlToFspath(url); before = fingerprint(); }
            catch (e) { callback(e); return; }
            const complete = CommandQueue.trackEditorOperation();
            let finished = false, reported = false, refreshing = false, previous = "", pollTimer;
            const finish = (writeErr?, result?) => {
                if (finished) return;
                finished = true; clearTimeout(deadline); clearTimeout(pollTimer);
                try { if (!reported) { reported = true; callback(writeErr, result); } }
                finally { complete(); }
            };
            const deadline = setTimeout(() => {
                if (finished) return;
                reported = true;
                CommandQueue.blockPending(`预制体更新结果尚未确认: ${url}，请等完成或重载插件，不能直接重试`);
                callback(`预制体更新超时，未确认目标落盘/同步，后续操作已暂停: ${url}`);
            }, 30000);
            const poll = () => {
                if (finished || refreshing) return;
                try {
                    const current = fingerprint();
                    if (current !== before && current === previous) {
                        refreshing = true;
                        EditorWriteTools.refreshAfterWrite(url, (refreshErr, result) => finish(refreshErr, result));
                        return;
                    }
                    previous = current;
                } catch (e) { previous = ""; } // 写入中的半成品不能当作完成。
                pollTimer = setTimeout(poll, reported ? 1000 : 200);
            };
            try { Editor.Ipc.sendToPanel("scene", "scene:apply-prefab", args.nodeId); poll(); }
            catch (e) { finish(e); }
        });
    }

    static rename(args, callback) {
        const readName = cb => CommandQueue.callSceneScriptWithTimeout("mcp-bridge", "get-node-name", { id: args.id }, cb);
        readName(err => {
            if (err) return callback(err);
            const blocked = CommandQueue.getBlockedReason();
            if (blocked) return callback(blocked);
            const complete = CommandQueue.trackEditorOperation();
            let finished = false, reported = false, pollTimer;
            const finish = (writeErr = null) => {
                if (finished) return;
                finished = true; clearTimeout(deadline); clearTimeout(pollTimer);
                try { if (!reported) callback(writeErr, writeErr ? undefined : `节点名称已更新为 ${args.newName}`); }
                finally { complete(); }
            };
            const deadline = setTimeout(() => {
                if (finished || reported) return;
                reported = true;
                CommandQueue.blockPending("节点名称写入尚未确认，请等完成或重载插件，不能直接重试");
                callback("节点名称写入超时，尚未确认结果，后续操作已暂停");
            }, 15000);
            const poll = () => readName((readErr, node) => {
                if (readErr) {
                    // 查询超时仍可能有迟到的写入，保留锁直到重载；节点已删除则无迟到写入目标。
                    if (/找不到节点|node missing/.test(String(readErr))) finish(readErr);
                    else if (!reported) { reported = true; clearTimeout(deadline); CommandQueue.blockPending(String(readErr)); callback(readErr); }
                    return;
                }
                if (node?.name === args.newName) finish();
                else pollTimer = setTimeout(poll, reported ? 1000 : 100);
            });
            try {
                Editor.Ipc.sendToPanel("scene", "scene:set-property", {
                    id: args.id, path: "name", type: "String", value: args.newName, isSubProp: false,
                });
                poll();
            } catch (e) { finish(e); }
        });
    }

    static refreshAsset(url: string, callback: Function) {
        const script = isProjectScript(url);
        EditorWriteTools.withAssetWatchPaused("资源刷新", (done, timedOut) => {
            const importPath = (Editor as typeof Editor & { importPath?: string }).importPath;
            refreshAsset(Editor.assetdb, url, timedOut, importPath).then(
                () => done(null, `编辑器已刷新: ${url}` + (script ? "（Creator 脚本编译批次已结束，运行预览需单独验证）" : "")),
                error => done(error),
            );
        }, callback, script);
    }

    static writeAndRefreshAsset(url: string, write: () => void, message: string, callback: Function) {
        let written = false;
        let imported: boolean | null = null;
        EditorWriteTools.withAssetWatchPaused("写入并导入资源", done => {
            write();
            written = true;
            Editor.assetdb.refresh(url, (error, results) => {
                if (imported !== null) return;
                const failure = assetImportError(url, error, results);
                imported = !failure;
                done(failure || null, message);
            });
        }, (error, result) => {
            if (!error) return callback(null, result);
            const details = written
                ? `文件已落盘，请核对导入和监听状态后再处理，禁止重放写入: ${error.message || error}`
                : error;
            callback(details, { target: url, written, imported, retrySafe: false });
        }, isProjectScript(url));
    }

    static refreshAfterWrite(url: string, callback: Function) {
        const complete = CommandQueue.trackEditorOperation();
        let settled = false;
        const finish = err => {
            if (settled) return;
            settled = true;
            try {
                callback(err ? `文件已落盘，但 AssetDB 同步失败: ${err.message || err}` : null,
                    err ? undefined : `文件已落盘且 AssetDB 已同步: ${url}`);
            } finally { complete(); }
        };
        try { Editor.assetdb.refresh(url, finish); }
        catch (err) { finish(err); }
    }
}
