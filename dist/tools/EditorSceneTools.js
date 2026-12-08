"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EditorSceneTools = void 0;
const CommandQueue_1 = require("../core/CommandQueue");
/** 打开操作没有完成回执，必须读回目标资源身份后才算完成。 */
class EditorSceneTools {
    static open(url, prefab, callback, onSettled) {
        let uuid;
        try {
            uuid = Editor.assetdb.urlToUuid(url);
        }
        catch (err) {
            onSettled();
            callback(err);
            return;
        }
        if (!uuid) {
            onSettled();
            callback(`找不到路径为 ${url} 的资源`);
            return;
        }
        if (prefab) {
            // Creator 无法结束预制体加载失败后的原生打开队列，先确认资源可加载。
            CommandQueue_1.CommandQueue.callSceneScriptWithTimeout("mcp-bridge", "prepare-prefab-open", { uuid }, err => {
                if (err) {
                    onSettled();
                    callback(err);
                    return;
                }
                EditorSceneTools.openResolved(url, uuid, prefab, callback, onSettled);
            });
            return;
        }
        EditorSceneTools.openResolved(url, uuid, prefab, callback, onSettled);
    }
    static openResolved(url, uuid, prefab, callback, onSettled) {
        const complete = CommandQueue_1.CommandQueue.trackEditorOperation();
        let previousContext;
        let observedContext;
        let finished = false;
        let reported = false;
        let pollTimer;
        const finish = (err, state) => {
            if (finished)
                return;
            finished = true;
            clearTimeout(deadline);
            clearTimeout(pollTimer);
            complete();
            onSettled();
            if (!reported) {
                reported = true;
                callback(err, state);
            }
        };
        const deadline = setTimeout(() => {
            if (!previousContext)
                return finish(`无法确认当前编辑实例，未发送打开请求: ${url}`);
            reported = true;
            CommandQueue_1.CommandQueue.blockPending(`打开资源超时且状态尚未确认: ${url}，等待完成或重载插件`);
            callback(`打开资源超时: ${url}，未报告成功，后续操作已暂停`);
        }, 30000);
        const poll = () => {
            if (finished)
                return;
            let replied = false;
            const retry = setTimeout(() => {
                replied = true;
                observedContext = undefined;
                pollTimer = setTimeout(poll, reported ? 1000 : 200);
            }, 2000);
            try {
                Editor.Scene.callSceneScript("mcp-bridge", "get-edit-state", {}, (err, state) => {
                    if (finished || replied)
                        return;
                    replied = true;
                    clearTimeout(retry);
                    const matches = !err && (prefab
                        ? (state === null || state === void 0 ? void 0 : state.mode) === "prefab" && state.prefabUuid === uuid
                        : (state === null || state === void 0 ? void 0 : state.mode) === "scene" && state.sceneUuid === uuid);
                    const ready = matches && state.rootNodeId && state.sceneContext && state.sceneContext !== previousContext;
                    if (ready && observedContext === state.sceneContext)
                        return finish(null, { url, uuid, mode: state.mode, ready: true,
                            rootNodeId: state.rootNodeId, sceneUuid: state.sceneUuid, sceneContext: state.sceneContext,
                            alreadyOpen: !previousContext });
                    // Creator 可能先展示临时场景对象，再用同一资源重建最终编辑实例。
                    observedContext = ready ? state.sceneContext : undefined;
                    if (!previousContext && !matches && !err && (state === null || state === void 0 ? void 0 : state.sceneContext)) {
                        try {
                            if (prefab)
                                Editor.Ipc.sendToAll("scene:enter-prefab-edit-mode", uuid);
                            else
                                Editor.Ipc.sendToMain("scene:open-by-uuid", uuid);
                            previousContext = state.sceneContext;
                        }
                        catch (e) {
                            return finish(e);
                        }
                    }
                    pollTimer = setTimeout(poll, reported ? 1000 : 200);
                });
            }
            catch (e) {
                clearTimeout(retry);
                finish(e);
            }
        };
        poll();
    }
}
exports.EditorSceneTools = EditorSceneTools;
