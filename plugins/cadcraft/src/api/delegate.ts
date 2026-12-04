import { z } from "zod";
import { defineCommand } from "@infinite-canvas/plugin-sdk";

export const cadDelegate = defineCommand({
    id: "cadcraft:delegate", scope: "project",
    input: z.object({ nodeId: z.string().min(1), prompt: z.string().trim().min(1) }).strict(),
    output: z.object({ summary: z.string(), status: z.enum(["answered", "applied", "rejected"]), completed: z.number().int().nonnegative() }).strict(),
});
