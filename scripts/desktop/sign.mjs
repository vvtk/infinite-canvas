import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const publicFile = new URL('../../apps/desktop/update/public.pem', import.meta.url);
export function protect(action, bytes) {
    const command = `Add-Type -AssemblyName System.Security
    $bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
    [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${action}($bytes, $null, 'CurrentUser'))`;
    return Buffer.from(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        input: bytes.toString('base64'), encoding: 'utf8', windowsHide: true,
    }), 'base64');
}
function keyFile() {
    return join(process.env.LOCALAPPDATA, 'InfiniteCanvasRelease', 'signing.dpapi');
}
export function loadSigner() {
    const key = createPrivateKey({ key: protect('Unprotect', readFileSync(keyFile())), format: 'der', type: 'pkcs8' });
    if (!createPublicKey(key).equals(createPublicKey(readFileSync(publicFile)))) throw Error('发布私钥与应用公钥不匹配');
    return data => ({ ...data, signature: sign(null, Buffer.from(JSON.stringify(data)), key).toString('base64') });
}
if (import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === 'init') {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    mkdirSync(join(process.env.LOCALAPPDATA, 'InfiniteCanvasRelease'), { recursive: true });
    writeFileSync(keyFile(), protect('Protect', privateKey.export({ type: 'pkcs8', format: 'der' })), { flag: 'wx' });
    writeFileSync(publicFile, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx' });
    loadSigner();
}
