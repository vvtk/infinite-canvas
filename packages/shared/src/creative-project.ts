import { z } from "zod";

export const creativeProjectSchema = z.object({
    id: z.string().min(1), name: z.string().trim().min(1), description: z.string(),
    defaultFolder: z.string().min(1), folders: z.array(z.string()),
    pinned: z.boolean(), archived: z.boolean(), memory: z.boolean(), autoRecord: z.boolean(), searchHistory: z.boolean(),
    updatedAt: z.number(),
});
export type CreativeProject = z.infer<typeof creativeProjectSchema>;
export type ProjectMemberKey = `canvas:${string}` | `session:${string}` | `asset:${string}:${string}`;
export const projectMemberSchema = z.object({ creativeProjectId: z.string().min(1), updatedAt: z.number() });
export type ProjectMember = z.infer<typeof projectMemberSchema>;
