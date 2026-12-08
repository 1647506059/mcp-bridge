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
exports.assertInsideDirectory = assertInsideDirectory;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
/** 同时检查字面路径及最近已存在祖先，拒绝通过 junction/symlink 写到工程外。 */
function assertInsideDirectory(directory, target) {
    const root = path.resolve(directory), file = path.resolve(target);
    const inside = (base, value) => {
        const relative = path.relative(base, value);
        return !relative || relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
    };
    if (file === root || !inside(root, file))
        throw new Error("资源路径必须位于绑定工程的 assets 内");
    let existing = file;
    while (!fs.existsSync(existing) && existing !== path.dirname(existing))
        existing = path.dirname(existing);
    if (!inside(fs.realpathSync(root), fs.realpathSync(existing)))
        throw new Error("资源路径通过目录链接指向工程外，未执行写入");
    return file;
}
