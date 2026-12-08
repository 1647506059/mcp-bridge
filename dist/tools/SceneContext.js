"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SceneContext = void 0;
const crypto_1 = require("crypto");
/** UUID 不能区分同一资源的两次打开，必须同时比较场景和预制体根对象。 */
class SceneContext {
    constructor() {
        this.seed = (0, crypto_1.randomBytes)(12).toString("hex");
        this.generation = 0;
    }
    read(engine, editor) {
        var _a, _b;
        const scene = engine.director.getScene();
        const mode = editor.require("scene://edit-mode").curMode();
        const root = (mode === null || mode === void 0 ? void 0 : mode.name) === "prefab"
            ? scene === null || scene === void 0 ? void 0 : scene.children.find(node => { var _a; return (_a = node._prefab) === null || _a === void 0 ? void 0 : _a.asset; }) : scene;
        const prefabUuid = (mode === null || mode === void 0 ? void 0 : mode.name) === "prefab" ? (_b = (_a = root === null || root === void 0 ? void 0 : root._prefab) === null || _a === void 0 ? void 0 : _a.asset) === null || _b === void 0 ? void 0 : _b._uuid : undefined;
        if (!this.generation || scene !== this.scene || (scene === null || scene === void 0 ? void 0 : scene.uuid) !== this.sceneUuid || root !== this.root || (mode === null || mode === void 0 ? void 0 : mode.name) !== this.mode || prefabUuid !== this.prefabUuid) {
            this.generation++;
            this.scene = scene;
            this.root = root;
            this.mode = mode === null || mode === void 0 ? void 0 : mode.name;
            this.prefabUuid = prefabUuid;
            this.sceneUuid = scene === null || scene === void 0 ? void 0 : scene.uuid;
        }
        return { mode: mode === null || mode === void 0 ? void 0 : mode.name, sceneUuid: scene === null || scene === void 0 ? void 0 : scene.uuid, prefabUuid, rootNodeId: root === null || root === void 0 ? void 0 : root.uuid,
            sceneContext: this.seed + ":" + this.generation, url: mode === null || mode === void 0 ? void 0 : mode.title };
    }
    recovery(code, engine, editor) {
        let editState = null;
        try {
            editState = this.read(engine, editor);
        }
        catch (_) { /* 切换期间仍保留原始错误和恢复动作。 */ }
        return { code, executed: false, retrySafe: false, editState,
            recovery: { tool: "get_scene_hierarchy", arguments: { depth: 2 },
                instruction: "停止后续依赖调用，丢弃旧节点 ID；重新读取当前层级并按路径定位，再使用新的 sceneContext。不要直接重放写操作。" } };
    }
}
exports.SceneContext = SceneContext;
