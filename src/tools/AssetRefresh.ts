import * as fs from "fs";
import * as path from "path";
import { readBounded } from "../utils/AtomicFile";
import { assetImportError } from "../utils/AssetImportResult";
import { validateAssetUrl } from "../utils/AssetUrl";
import { assertInsideDirectory } from "../utils/ProjectPath";

const root = "db://assets";
const parentOf = (url: string) => url.slice(0, url.lastIndexOf("/"));
export const isTypeScriptSource = (url: string) => /\.ts$/i.test(url) && !/\.d\.ts$/i.test(url);

function assetFile(db: any, url: string): string {
    validateAssetUrl(url);
    const ext = path.extname(url).toLowerCase();
    if (!ext || ext === ".meta" || /[*?\[\]{}]/.test(url)) throw new Error("仅支持指定具体资源文件: " + url);
    const file = assertInsideDirectory(db.urlToFspath(root), db.urlToFspath(url));
    if (!fs.existsSync(file)) throw new Error("磁盘上找不到要刷新的资源: " + url);
    if (!fs.lstatSync(file).isFile()) throw new Error("仅支持指定具体资源文件: " + url);
    return file;
}

function registeredUuid(db: any, url: string): string | undefined {
    const uuid = db.urlToUuid(url);
    return uuid && db.uuidToUrl(uuid) === url ? uuid : undefined;
}

function checkScriptImport(importPath: string, uuid?: string): void {
    if (!uuid || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(uuid)) return;
    const cache = path.join(importPath, uuid.slice(0, 2), `${uuid}.js`);
    try {
        fs.closeSync(fs.openSync(cache, "r"));
    } catch (error) {
        // 新脚本和等待导入的脚本可能尚无缓存。只有无法访问的缓存需要拦截。
        if (error.code === "ENOENT") return;
        throw new Error(`脚本导入缓存无法访问 (${error.code || error.message}): ${cache}。` +
            "如果持续报错，请保存并正常重开 Creator 后验证预览。");
    }
}

function missingParent(db: any, url: string): string | undefined {
    let missing: string;
    for (let parent = parentOf(url); parent !== root; parent = parentOf(parent)) {
        if (!registeredUuid(db, parent)) missing = parent;
    }
    return missing;
}

function assertUnindexedTree(db: any, directory: string) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isSymbolicLink() || db.fspathToUuid(file)) {
            // 2.4 会为已注册但缺少父目录的资源重新生成 UUID。保留已有引用。
            throw new Error("新目录下存在目录链接或已注册资源，无法安全同步目录: " + file);
        }
        if (entry.isDirectory()) assertUnindexedTree(db, file);
    }
}

async function atlasTexture(db: any, url: string, file: string): Promise<string | undefined> {
    if (path.extname(file).toLowerCase() !== ".plist") return;
    const xml = (await readBounded(file)).toString("utf8");
    // 只读顶层 frames 和 metadata 的直属字段，忽略有相同名称的帧、注释和嵌套数据。
    const tokens = /<!--[\s\S]*?-->|<key>([^<]*)<\/key>|<string>([^<]*)<\/string>|<(\/)?(dict|array)\s*(\/)?\s*>/g;
    let depth = 0, key = "", hasFrames = false, inMetadata = false;
    const names = new Map<string, string>();
    for (const [, keyText, value, closing, container, empty] of xml.matchAll(tokens)) {
        if (keyText !== undefined) key = keyText.trim();
        else if (value !== undefined && inMetadata && depth === 2) names.set(key, value);
        else if (container) {
            if (closing) {
                depth--;
                if (depth < 2) inMetadata = false;
            } else {
                if (depth === 1 && container === "dict") {
                    if (key === "frames") hasFrames = true;
                    if (key === "metadata" && !empty) inMetadata = true;
                }
                if (!empty) depth++;
            }
            key = "";
        }
    }
    if (!hasFrames) return; // 例如粒子也使用 plist。
    const name = names.get("realTextureFileName") || names.get("textureFileName");
    if (!name) throw new Error("图集缺少配套纹理文件名: " + url);

    const entities = { amp: "&", apos: "'", quot: '"', lt: "<", gt: ">" };
    const decoded = name.replace(/&(#x[\da-fA-F]+|#\d+|amp|apos|quot|lt|gt);/g, (_, entity) => {
        if (entity[0] !== "#") return entities[entity];
        return String.fromCodePoint(entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1)));
    });
    const texture = `${parentOf(url)}/${decoded}`;
    if (texture === url || path.extname(texture).toLowerCase() === ".plist") throw new Error("图集纹理路径无效: " + texture);
    assetFile(db, texture);
    return texture;
}

function nativeRefresh(db: any, url: string): Promise<void> {
    return new Promise((resolve, reject) => db.refresh(url, (error, results) => {
        const failure = assetImportError(url, error, results);
        if (failure) return reject(failure);
        resolve();
    }));
}

export async function refreshAsset(db: any, url: string, timedOut: () => boolean, importPath = ""): Promise<void> {
    const file = assetFile(db, url);
    const checkCache = isTypeScriptSource(url) && path.isAbsolute(importPath);
    if (checkCache) checkScriptImport(importPath, registeredUuid(db, url));
    const refresh = async (target: string) => {
        if (timedOut()) throw new Error("资源刷新超时，未提交后续导入: " + target);
        try {
            await nativeRefresh(db, target);
        } catch (error) {
            if (checkCache) checkScriptImport(importPath, registeredUuid(db, url));
            throw error;
        }
    };
    const texture = await atlasTexture(db, url, file);

    // 2.4 单文件 refresh 不会注册父目录。只在全新的子树启用原生目录导入，
    // 由 Creator 按父子顺序发布事件并一次处理子树内的图集依赖。
    const importParents = async (target: string): Promise<boolean> => {
        const parent = missingParent(db, target);
        if (!parent) return false;
        const directory = assertInsideDirectory(db.urlToFspath(root), db.urlToFspath(parent));
        assertUnindexedTree(db, directory);
        await refresh(parent);
        if (missingParent(db, target)) throw new Error("资源父目录尚未注册: " + target);
        return true;
    };
    const imported = await importParents(url);

    if (texture && (!imported || !registeredUuid(db, texture))) {
        if (!await importParents(texture)) await refresh(texture);
        if (!registeredUuid(db, texture)) throw new Error("图集纹理尚未注册: " + texture);
        await refresh(url);
    } else if (!imported) {
        await refresh(url);
    }

    const uuid = registeredUuid(db, url);
    if (!uuid) throw new Error("资源尚未注册: " + url);
    if (checkCache) checkScriptImport(importPath, uuid);
    if (texture) {
        const textureUuid = registeredUuid(db, texture);
        const meta = JSON.parse(fs.readFileSync(file + ".meta", "utf8"));
        if (!textureUuid || meta.uuid !== uuid || meta.rawTextureUuid !== textureUuid) {
            throw new Error("图集纹理绑定未同步: " + url);
        }
    }
}
