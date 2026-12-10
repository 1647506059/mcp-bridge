/** Creator 可能通过资源条目报告失败，回调的顶层错误为空。 */
export function assetImportError(url: string, error: any, results: any): Error | undefined {
    if (error) return error instanceof Error ? error : new Error(String(error.message || error));
    const failed = Array.isArray(results) && results.find(result => result?.error);
    if (failed) return new Error(`${failed.url || url}: ${failed.error.message || failed.error}`);
}
