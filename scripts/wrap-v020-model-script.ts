const entry = 'async function main({ prompt, images, videos, audios, messages, options: params, model, baseUrl, apiKey, systemPrompt, reasoningEffort, signal, utils }) {';

/** Add the v1 entry point to a v0.20 script body exported from the source snapshot. */
export function wrapV020ModelScript(source: string): string {
    if (source.startsWith(entry + '\n')) return source;
    return `${entry}
    const { http, request, poll, sleep, onDelta } = utils;
${source}
}
`;
}
