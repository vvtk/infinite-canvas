export const accountUsageDays = 365;
export const accountUsagePeriods = ["24h", "365d"] as const;
export type AccountUsagePeriod = (typeof accountUsagePeriods)[number];
export type AccountUsageBucket = { timestamp: number; tokens: number | null; requests: number };
export type AccountUsage = { buckets: AccountUsageBucket[]; totalRequests: number; totalTokens: number | null };
