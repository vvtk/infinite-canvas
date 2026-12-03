export const accountUsagePeriods = ["24h", "365d"] as const;
export type AccountUsagePeriod = (typeof accountUsagePeriods)[number];
export type AccountUsageBucket = { timestamp: number; points: number; requests: number };
export type AccountUsage = { days: number; buckets: AccountUsageBucket[] };
