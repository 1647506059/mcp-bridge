"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.assetImportError = assetImportError;
/** Creator 可能通过资源条目报告失败，回调的顶层错误为空。 */
function assetImportError(url, error, results) {
    if (error)
        return error instanceof Error ? error : new Error(String(error.message || error));
    const failed = Array.isArray(results) && results.find(result => result === null || result === void 0 ? void 0 : result.error);
    if (failed)
        return new Error(`${failed.url || url}: ${failed.error.message || failed.error}`);
}
