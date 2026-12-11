"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.isTypeScriptSource = void 0;
exports.refreshAsset = refreshAsset;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const AtomicFile_1 = require("../utils/AtomicFile");
const AssetImportResult_1 = require("../utils/AssetImportResult");
const AssetUrl_1 = require("../utils/AssetUrl");
const ProjectPath_1 = require("../utils/ProjectPath");
const root = "db://assets";
const parentOf = (url) => url.slice(0, url.lastIndexOf("/"));
const isTypeScriptSource = (url) => /\.ts$/i.test(url) && !/\.d\.ts$/i.test(url);
exports.isTypeScriptSource = isTypeScriptSource;
function assetFile(db, url) {
    (0, AssetUrl_1.validateAssetUrl)(url);
    const ext = path.extname(url).toLowerCase();
    if (!ext || ext === ".meta" || /[*?\[\]{}]/.test(url))
        throw new Error("仅支持指定具体资源文件: " + url);
    const file = (0, ProjectPath_1.assertInsideDirectory)(db.urlToFspath(root), db.urlToFspath(url));
    if (!fs.existsSync(file))
        throw new Error("磁盘上找不到要刷新的资源: " + url);
    if (!fs.lstatSync(file).isFile())
        throw new Error("仅支持指定具体资源文件: " + url);
    return file;
}
function registeredUuid(db, url) {
    const uuid = db.urlToUuid(url);
    return uuid && db.uuidToUrl(uuid) === url ? uuid : undefined;
}
function checkScriptImport(importPath, uuid) {
    if (!uuid || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(uuid))
        return;
    const cache = path.join(importPath, uuid.slice(0, 2), `${uuid}.js`);
    try {
        fs.closeSync(fs.openSync(cache, "r"));
    }
    catch (error) {
        // 新脚本和等待导入的脚本可能尚无缓存。只有无法访问的缓存需要拦截。
        if (error.code === "ENOENT")
            return;
        throw new Error(`脚本导入缓存无法访问 (${error.code || error.message}): ${cache}。` +
            "如果持续报错，请保存并正常重开 Creator 后验证预览。");
    }
}
function missingParent(db, url) {
    let missing;
    for (let parent = parentOf(url); parent !== root; parent = parentOf(parent)) {
        if (!registeredUuid(db, parent))
            missing = parent;
    }
    return missing;
}
function assertUnindexedTree(db, directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isSymbolicLink() || db.fspathToUuid(file)) {
            // 2.4 会为已注册但缺少父目录的资源重新生成 UUID。保留已有引用。
            throw new Error("新目录下存在目录链接或已注册资源，无法安全同步目录: " + file);
        }
        if (entry.isDirectory())
            assertUnindexedTree(db, file);
    }
}
async function atlasTexture(db, url, file) {
    if (path.extname(file).toLowerCase() !== ".plist")
        return;
    const xml = (await (0, AtomicFile_1.readBounded)(file)).toString("utf8");
    // 只读顶层 frames 和 metadata 的直属字段，忽略有相同名称的帧、注释和嵌套数据。
    const tokens = /<!--[\s\S]*?-->|<key>([^<]*)<\/key>|<string>([^<]*)<\/string>|<(\/)?(dict|array)\s*(\/)?\s*>/g;
    let depth = 0, key = "", hasFrames = false, inMetadata = false;
    const names = new Map();
    for (const [, keyText, value, closing, container, empty] of xml.matchAll(tokens)) {
        if (keyText !== undefined)
            key = keyText.trim();
        else if (value !== undefined && inMetadata && depth === 2)
            names.set(key, value);
        else if (container) {
            if (closing) {
                depth--;
                if (depth < 2)
                    inMetadata = false;
            }
            else {
                if (depth === 1 && container === "dict") {
                    if (key === "frames")
                        hasFrames = true;
                    if (key === "metadata" && !empty)
                        inMetadata = true;
                }
                if (!empty)
                    depth++;
            }
            key = "";
        }
    }
    if (!hasFrames)
        return; // 例如粒子也使用 plist。
    const name = names.get("realTextureFileName") || names.get("textureFileName");
    if (!name)
        throw new Error("图集缺少配套纹理文件名: " + url);
    const entities = { amp: "&", apos: "'", quot: '"', lt: "<", gt: ">" };
    const decoded = name.replace(/&(#x[\da-fA-F]+|#\d+|amp|apos|quot|lt|gt);/g, (_, entity) => {
        if (entity[0] !== "#")
            return entities[entity];
        return String.fromCodePoint(entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)));
    });
    const texture = `${parentOf(url)}/${decoded}`;
    if (texture === url || path.extname(texture).toLowerCase() === ".plist")
        throw new Error("图集纹理路径无效: " + texture);
    assetFile(db, texture);
    return texture;
}
function nativeRefresh(db, url) {
    return new Promise((resolve, reject) => db.refresh(url, (error, results) => {
        const failure = (0, AssetImportResult_1.assetImportError)(url, error, results);
        if (failure)
            return reject(failure);
        resolve();
    }));
}
async function refreshAsset(db, url, timedOut, importPath = "") {
    const file = assetFile(db, url);
    const checkCache = (0, exports.isTypeScriptSource)(url) && path.isAbsolute(importPath);
    if (checkCache)
        checkScriptImport(importPath, registeredUuid(db, url));
    const refresh = async (target) => {
        if (timedOut())
            throw new Error("资源刷新超时，未提交后续导入: " + target);
        try {
            await nativeRefresh(db, target);
        }
        catch (error) {
            if (checkCache)
                checkScriptImport(importPath, registeredUuid(db, url));
            throw error;
        }
    };
    const texture = await atlasTexture(db, url, file);
    // 2.4 单文件 refresh 不会注册父目录。只在全新的子树启用原生目录导入，
    // 由 Creator 按父子顺序发布事件并一次处理子树内的图集依赖。
    const importParents = async (target) => {
        const parent = missingParent(db, target);
        if (!parent)
            return false;
        const directory = (0, ProjectPath_1.assertInsideDirectory)(db.urlToFspath(root), db.urlToFspath(parent));
        assertUnindexedTree(db, directory);
        await refresh(parent);
        if (missingParent(db, target))
            throw new Error("资源父目录尚未注册: " + target);
        return true;
    };
    const imported = await importParents(url);
    if (texture && (!imported || !registeredUuid(db, texture))) {
        if (!await importParents(texture))
            await refresh(texture);
        if (!registeredUuid(db, texture))
            throw new Error("图集纹理尚未注册: " + texture);
        await refresh(url);
    }
    else if (!imported) {
        await refresh(url);
    }
    const uuid = registeredUuid(db, url);
    if (!uuid)
        throw new Error("资源尚未注册: " + url);
    if (checkCache)
        checkScriptImport(importPath, uuid);
    if (texture) {
        const textureUuid = registeredUuid(db, texture);
        const meta = JSON.parse(fs.readFileSync(file + ".meta", "utf8"));
        if (!textureUuid || meta.uuid !== uuid || meta.rawTextureUuid !== textureUuid) {
            throw new Error("图集纹理绑定未同步: " + url);
        }
    }
}
