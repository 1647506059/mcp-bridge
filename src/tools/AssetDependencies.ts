import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";
import { validateAssetUrl, isAssetRoot } from "../utils/AssetUrl";
import { readBounded } from "../utils/AtomicFile";

/** 只检查序列化的 __uuid__ 引用，避免把普通字符串误判成资源依赖。 */
export async function inspectAssetDependencies(args, assetdb) {
    const limit = args.limit ?? 500;
    const offset = args.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > 2000) throw new Error("limit 必须为 1–2000");
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000) throw new Error("offset 必须为 0–100000");
    let url = args.target;
    if (typeof url !== "string" || !url) throw new Error("target 必须为资源 UUID 或 db://assets/ URL");
    if (!url.startsWith("db://")) url = assetdb.uuidToUrl(url);
    validateAssetUrl(url);
    if (isAssetRoot(url) || !/\.(prefab|fire|anim|mtl|json)$/i.test(url)) throw new Error("请选择具体的序列化 JSON 资源");
    const root = fs.realpathSync(assetdb.urlToFspath("db://assets"));
    const file = fs.realpathSync(assetdb.urlToFspath(url));
    const relative = path.relative(root, file);
    if (!relative || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw new Error("资源文件超出当前 assets 目录");
    const bytes = await readBounded(file, 8 * 1024 * 1024);
    const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
    if (args.sourceSha256 && args.sourceSha256 !== sourceSha256) throw new Error("资源内容已变化，请从第一页重新检查");
    const source = JSON.parse(bytes.toString("utf8"));
    const refs = new Map<string, { count: number; locations: string[] }>();
    let scanned = 0;
    const visit = (value, location, depth) => {
        if (++scanned > 100000 || depth > 64) throw new Error("资源结构超出检查预算");
        if (!value || typeof value !== "object") return;
        if (typeof value.__uuid__ === "string" && value.__uuid__) {
            if (!refs.has(value.__uuid__)) refs.set(value.__uuid__, { count: 0, locations: [] });
            const ref = refs.get(value.__uuid__);
            ref.count++;
            if (ref.locations.length < 10) ref.locations.push(location);
        }
        for (const key of Object.keys(value)) visit(value[key], `${location}.${key}`, depth + 1);
    };
    visit(source, "$", 0);
    const dependencies = [];
    const page = [...refs].slice(offset, offset + limit);
    for (const [uuid, { count, locations }] of page) {
        let targetUrl = null, error = null, sourceExists = false, type = null;
        try {
            targetUrl = assetdb.uuidToUrl(uuid) || null;
            if (targetUrl) {
                type = assetdb.assetInfoByUuid?.(uuid)?.type || null;
                const sourcePath = assetdb.uuidToFspath(uuid);
                const paths = assetdb.isSubAssetByUuid(uuid) ? [sourcePath, path.dirname(sourcePath)] : [sourcePath];
                for (const file of paths) {
                    try { if ((await fs.promises.stat(file)).isFile()) { sourceExists = true; break; } }
                    catch (e) { if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e; }
                }
            }
        } catch (e) { error = String(e.message || e); }
        dependencies.push({ uuid, url: targetUrl, type, resolved: !!targetUrl, exists: sourceExists,
            locationCount: count, locations, locationsTruncated: count > locations.length, ...(error ? { error } : {}) });
    }
    const missing = dependencies.filter(ref => !ref.exists);
    const nextOffset = offset + dependencies.length < refs.size ? offset + dependencies.length : null;
    const complete = offset === 0 && nextOffset === null;
    return { target: url, uuid: assetdb.urlToUuid(url), ok: missing.length === 0 && complete,
        complete, truncated: !complete, offset, nextOffset, sourceSha256, referenceCount: refs.size, missingCount: missing.length,
        dependencies, missing, scope: "serialized-uuid-references" };
}
