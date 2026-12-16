$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$origin = (Read-Host 'R2 自定义下载域名 (https://...)').Trim().TrimEnd('/')
$access = Read-Host 'Access Key ID' -AsSecureString
$secret = Read-Host 'Secret Access Key' -AsSecureString
if (-not $access.Length -or -not $secret.Length -or -not $origin) { throw '请完整填写 R2 配置' }
$config = @{
    origin = $origin
    accessKeyId = [Net.NetworkCredential]::new('', $access).Password.Trim()
    secretAccessKey = [Net.NetworkCredential]::new('', $secret).Password.Trim()
} | ConvertTo-Json -Compress
$encrypted = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($config), $null, 'CurrentUser')
$directory = Join-Path $env:LOCALAPPDATA 'InfiniteCanvasRelease'
[IO.Directory]::CreateDirectory($directory) | Out-Null
[IO.File]::WriteAllBytes((Join-Path $directory 'r2.dpapi'), $encrypted)
Write-Host '已加密保存 R2 配置。运行 pnpm release:desktop:r2 补传并校验当前安装包。'
