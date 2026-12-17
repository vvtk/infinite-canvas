export const version = "0.178.0";
export const packages: Record<string, string> = {
    "win32-x64": "f46df8a75169eb560dc97aad9d1d70dd25a485a92327d876e22920607ea4f440",
    "linux-x64": "8e5bdc15a331b143e1c35863af855f29c1d420d97d5548906aa412a0ba3058ef",
    "linux-arm64": "634b235ced4f217344ba3a3a3d6ed21decdf41c87e9a0f59477ae87c9335950d",
    "darwin-arm64": "e373d2a57b44c972dc8083d9d722e53a0276528c7e0291f3b44de6ca019dbcf9",
    "darwin-x64": "ca38a599cc6c7b6543ad9c606ec01e4e10318279e84499e842ec1e1bdc7ff45c",
};
export function distribution(platform: string) {
    const file = `codex-${version}-${platform}.tgz`;
    return { file, sha256: packages[platform], official: `https://registry.npmjs.org/@openai/codex/-/${file}`, cdn: `https://cnd.llmroam.com/codex/${version}/${file}` };
}
