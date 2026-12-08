import { randomBytes } from "crypto";

/** UUID 不能区分同一资源的两次打开，必须同时比较场景和预制体根对象。 */
export class SceneContext {
    private seed = randomBytes(12).toString("hex");
    private generation = 0;
    private scene: any;
    private root: any;
    private sceneUuid: string;
    private mode: string;
    private prefabUuid: string;

    read(engine, editor) {
        const scene = engine.director.getScene();
        const mode = editor.require("scene://edit-mode").curMode();
        const root = mode?.name === "prefab"
            ? scene?.children.find(node => node._prefab?.asset) : scene;
        const prefabUuid = mode?.name === "prefab" ? root?._prefab?.asset?._uuid : undefined;
        if (!this.generation || scene !== this.scene || scene?.uuid !== this.sceneUuid || root !== this.root || mode?.name !== this.mode || prefabUuid !== this.prefabUuid) {
            this.generation++;
            this.scene = scene; this.root = root; this.mode = mode?.name; this.prefabUuid = prefabUuid;
            this.sceneUuid = scene?.uuid;
        }
        return { mode: mode?.name, sceneUuid: scene?.uuid, prefabUuid, rootNodeId: root?.uuid,
            sceneContext: this.seed + ":" + this.generation, url: mode?.title };
    }

    recovery(code: string, engine, editor) {
        let editState = null;
        try { editState = this.read(engine, editor); } catch (_) { /* 切换期间仍保留原始错误和恢复动作。 */ }
        return { code, executed: false, retrySafe: false, editState,
            recovery: { tool: "get_scene_hierarchy", arguments: { depth: 2 },
                instruction: "停止后续依赖调用，丢弃旧节点 ID；重新读取当前层级并按路径定位，再使用新的 sceneContext。不要直接重放写操作。" } };
    }
}
