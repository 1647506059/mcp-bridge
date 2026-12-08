import * as fs from "fs";
import * as path from "path";
import { validateAssetUrl } from "../utils/AssetUrl";
import { readBounded } from "../utils/AtomicFile";
import { encodedSize } from "./CaptureReceipt";

const sides = ["top", "bottom", "left", "right"] as const;
const MAX_PIXELS = 16 * 1024 * 1024;

function alphaBounds(bitmap: Buffer, width: number, height: number, threshold: number) {
    let left = width, right = -1, top = height, bottom = -1;
    for (let y = 0, index = 3; y < height; y++) {
        for (let x = 0; x < width; x++, index += 4) {
            if (bitmap[index] <= threshold) continue;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = y;
        }
    }
    return right < 0 ? null : { top, bottom: height - bottom - 1, left, right: width - right - 1 };
}

/** 检查 Creator 2.4 导入的独立 PNG，读取原图 alpha 和该纹理的 SpriteFrame 子资源。 */
export async function inspectUiAssets(args, db, nativeImage) {
    if (!Array.isArray(args.entries) || args.entries.length < 1 || args.entries.length > 50) throw new Error("entries 必须包含 1–50 项");
    const root = await fs.promises.realpath(db.urlToFspath("db://assets"));
    const entries = [];
    let pixelsRemaining = MAX_PIXELS;
    for (const expected of args.entries) {
        const report: any = { path: expected.path, issues: [], notes: [] };
        entries.push(report);
        const issue = (code: string, detail?) => report.issues.push(detail === undefined ? { code } : { code, detail });
        try {
            const url = validateAssetUrl(expected.path);
            if (!/\.png$/i.test(url)) throw new Error("请选择独立 PNG 纹理的 db://assets/ URL");
            const file = await fs.promises.realpath(db.urlToFspath(url));
            const relative = path.relative(root, file);
            if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw new Error("图片超出当前 assets 目录");
            const metaFile = await fs.promises.realpath(file + ".meta");
            if (metaFile !== file + ".meta") throw new Error("不支持指向其他位置的 .meta");
            const meta = JSON.parse((await readBounded(metaFile, 1024 * 1024)).toString("utf8"));
            report.textureUuid = meta.uuid;
            const texture = db.assetInfo(url);
            if (meta.importer !== "texture" || texture?.type !== "texture" || texture?.uuid !== meta.uuid) issue("TEXTURE_NOT_IMPORTED");
            const frames = Object.entries(meta.subMetas || {}).filter(([, frame]: [string, any]) => frame?.importer === "sprite-frame");
            const selected = expected.frameUuid ? frames.find(([, frame]: [string, any]) => frame.uuid === expected.frameUuid)
                : frames.length === 1 ? frames[0] : null;
            if (!selected) {
                issue(frames.length > 1 && !expected.frameUuid ? "SPRITE_FRAME_AMBIGUOUS" : "SPRITE_FRAME_MISSING",
                    frames.map(([name, frame]: [string, any]) => ({ name, uuid: frame.uuid })));
                continue;
            }
            const [name, frame]: [string, any] = selected;
            const registered = frame.uuid && db.assetInfoByUuid(frame.uuid);
            report.frame = { name, uuid: frame.uuid, url: registered?.url ?? null, imported: registered?.type === "sprite-frame"
                && registered?.uuid === frame.uuid && registered?.url === url + "/" + name && frame.rawTextureUuid === meta.uuid };
            if (!report.frame.imported) issue("SPRITE_FRAME_NOT_IMPORTED");
            const border = Object.fromEntries(sides.map(side => [side, frame["border" + side[0].toUpperCase() + side.slice(1)]]));
            const trim = { x: frame.trimX, y: frame.trimY, width: frame.width, height: frame.height, mode: frame.trimType, threshold: frame.trimThreshold };
            const raw = { width: frame.rawWidth, height: frame.rawHeight };
            Object.assign(report.frame, { border, trim, raw });
            const bytes = await readBounded(file, 16 * 1024 * 1024);
            const size = encodedSize(bytes, "png");
            if (!size?.width || !size.height) throw new Error("无效 PNG 尺寸");
            report.sourceSize = size;
            if (size.width !== raw.width || size.height !== raw.height) issue("RAW_SIZE_MISMATCH");
            const trimValid = [trim.x, trim.y, trim.width, trim.height].every(Number.isSafeInteger)
                && trim.x >= 0 && trim.y >= 0 && trim.width > 0 && trim.height > 0
                && trim.x + trim.width <= size.width && trim.y + trim.height <= size.height;
            if (!trimValid) issue("INVALID_TRIM_RECT");
            if (!sides.every(side => Number.isFinite(border[side]) && border[side] >= 0)
                || border.left + border.right > trim.width || border.top + border.bottom > trim.height) issue("INVALID_NINE_SLICE");
            if (expected.border && sides.some(side => border[side] !== expected.border[side])) issue("NINE_SLICE_MISMATCH");
            const pixelCount = size.width * size.height;
            if (pixelCount > pixelsRemaining) { issue("ALPHA_PIXEL_BUDGET_EXCEEDED"); continue; }
            pixelsRemaining -= pixelCount;
            const threshold = trim.threshold ?? 1;
            if (!Number.isInteger(threshold) || threshold < 0 || threshold > 255) { issue("INVALID_TRIM_THRESHOLD"); continue; }
            const image = nativeImage.createFromBuffer(bytes, { scaleFactor: 1 });
            const decoded = image.getSize();
            if (decoded.width !== size.width || decoded.height !== size.height) throw new Error("PNG 解码尺寸不一致");
            const bitmap = image.getBitmap();
            if (bitmap.length !== pixelCount * 4) throw new Error("PNG 解码像素格式无法确认");
            const padding = alphaBounds(bitmap, size.width, size.height, threshold);
            report.alpha = { threshold, padding };
            if (!padding) { issue("NO_VISIBLE_PIXELS"); continue; }
            if (expected.padding && sides.some(side => padding[side] !== expected.padding[side])) issue("TRANSPARENT_PADDING_MISMATCH");
            if (trimValid && trim.mode === "auto" && !frame.rotated
                && (padding.left !== trim.x || padding.top !== trim.y
                    || size.width - padding.left - padding.right !== trim.width
                    || size.height - padding.top - padding.bottom !== trim.height)) {
                report.notes.push({ code: "AUTO_TRIM_DIFFERS_FROM_ALPHA" });
            }
        } catch (err) {
            issue("ASSET_UNAVAILABLE", String(err.message || err));
        }
    }
    const failed = entries.filter(entry => entry.issues.length > 0).length;
    return { ok: failed === 0, failed, entries };
}
