import * as fs from "fs";
import * as path from "path";

/** 同时检查字面路径及最近已存在祖先，拒绝通过 junction/symlink 写到工程外。 */
export function assertInsideDirectory(directory: string, target: string): string {
    const root = path.resolve(directory), file = path.resolve(target);
    const inside = (base, value) => {
        const relative = path.relative(base, value);
        return !relative || relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
    };
    if (file === root || !inside(root, file)) throw new Error("资源路径必须位于绑定工程的 assets 内");
    let existing = file;
    while (!fs.existsSync(existing) && existing !== path.dirname(existing)) existing = path.dirname(existing);
    if (!inside(fs.realpathSync(root), fs.realpathSync(existing))) throw new Error("资源路径通过目录链接指向工程外，未执行写入");
    return file;
}
