export function resolveSrvUrl(url: string): Promise<string>;
export function buildPlainUrl(srvUrl: string, srvRecords: { name: string; port: number }[], txtRecords: string[][]): string;
