export const feedbackTypes = ["产品建议", "功能需求", "问题反馈", "其他"] as const;
export const feedbackStatuses = ["待处理", "处理中", "已解决", "已关闭"] as const;
export const screenshotTypes = ["image/png", "image/jpeg", "image/webp"] as const;
export const feedbackLimits = {
    title: 80, description: 2000, contact: 200, images: 6,
    imageBytes: 5 * 1024 ** 2, totalImageBytes: 15 * 1024 ** 2, logBytes: 2 * 1024 ** 2,
    retentionDays: 30, diagnosticDays: 7,
};
export type FeedbackType = typeof feedbackTypes[number];
export type FeedbackStatus = typeof feedbackStatuses[number];
export type DiagnosticSummary = { count: number; truncated: boolean; incomplete: boolean };
export type FeedbackDiagnostics = DiagnosticSummary & { text: string };
export type FeedbackSubmission = {
    submissionId: string; type: FeedbackType; title: string; description: string; contact: string;
    version: string; platform: string; arch: string;
    images: { mime: string; data: string }[];
    diagnostics?: DiagnosticSummary & { data: string };
};
