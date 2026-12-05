#!/usr/bin/env bash
set -euo pipefail

revision=8c0f7658a3cadea9c9b303bd1cc80b5108328bc6
curl -fsSL --retry 3 "https://codeload.github.com/storytold/cadcraft/tar.gz/$revision" -o /tmp/cadcraft.tar.gz
printf '%s\n' 'af7e5c7e707d0437290a49985b7309eef45420b9456c8af18e53d3e1dc91b16e  /tmp/cadcraft.tar.gz' | sha256sum -c
mkdir -p /work /out
cd /work
tar xzf /tmp/cadcraft.tar.gz --strip-components=1
patch -p1 < /register-cjk.patch
rustup target add wasm32-unknown-unknown

bindgen=0.2.129
case "$(uname -m)" in
    x86_64) bindgen_sha=82d12bb940e2d4e72e0d5605387fc1b8ca179044e012b620f0ce4e7440e8320e ;;
    aarch64) bindgen_sha=2ed4351c35dd9440308bbb02767d47ea278efe851a52465300f3c94f5b6c2a87 ;;
    *) exit 1 ;;
esac
archive="wasm-bindgen-$bindgen-$(uname -m)-unknown-linux-musl.tar.gz"
curl -fsSL --retry 3 "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$bindgen/$archive" -o "/tmp/$archive"
printf '%s  %s\n' "$bindgen_sha" "/tmp/$archive" | sha256sum -c
tar xzf "/tmp/$archive" --strip-components=1 -C /usr/local/bin "${archive%.tar.gz}/wasm-bindgen"

CARGO_NET_GIT_FETCH_WITH_CLI=true CARGO_PROFILE_RELEASE_LTO=false cargo build --locked -p cadcraft-web --release --target wasm32-unknown-unknown
wasm-bindgen --target web --weak-refs --remove-name-section --remove-producers-section --out-dir /out --out-name cadcraft-web target/wasm32-unknown-unknown/release/cadcraft-web.wasm
cp LICENSE-APACHE LICENSE-MIT ATTRIBUTION.md NOTICE /out/
