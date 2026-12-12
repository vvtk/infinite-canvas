import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { encoder } from "@infinite-canvas/video-runtime/plan";
import { timelineArgs } from "@infinite-canvas/video-runtime/timeline-plan";
import { timelineDuration, type TimelineAsset } from "@infinite-canvas/video-runtime/timeline";
import { addText, appendAsset, emptyTimeline } from "./timeline.ts";

const available = spawnSync("ffmpeg", ["-version"], { windowsHide: true }).status === 0 && spawnSync("ffprobe", ["-version"], { windowsHide: true }).status === 0;
test("真实 FFmpeg 编码混合轨道、纯文字与纯音频，输出音视频及正确时长", { skip: !available && "本机没有 FFmpeg；浏览器 WASM 编码仍需人工验收" }, () => {
    const directory = mkdtempSync(join(tmpdir(), "canvas-timeline-render-"));
    const run = (args: string[]) => {
        const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "info", "-y", ...args], { windowsHide: true, encoding: "utf8" });
        assert.equal(result.status, 0, result.stderr);
        return result.stderr;
    };
    try {
        const videoPath = join(directory, "video.mp4");
        const imagePath = join(directory, "image.png");
        const audioPath = join(directory, "audio.wav");
        const overlayPath = join(directory, "overlay.png");
        run(["-f", "lavfi", "-i", "color=c=blue:s=320x180:r=30:d=0.4", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=0.4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", videoPath]);
        run(["-f", "lavfi", "-i", "color=c=green:s=80x120", "-frames:v", "1", imagePath]);
        run(["-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=0.6", audioPath]);
        run(["-f", "lavfi", "-i", "color=c=red@0.5:s=320x180,format=rgba", "-frames:v", "1", overlayPath]);
        const video: TimelineAsset = { id: "video", slot: "video", name: "视频", kind: "video", duration: 0.4, width: 320, height: 180, mimeType: "video/mp4" };
        const image: TimelineAsset = { ...video, id: "image", slot: "image", kind: "image" };
        const audio: TimelineAsset = { ...video, id: "audio", slot: "audio", kind: "audio", duration: 0.6 };
        let mixed = appendAsset(appendAsset(appendAsset(emptyTimeline(), video, 0), image, 0), video, 0);
        mixed.visual[1].out = 0.4;
        mixed = appendAsset(mixed, audio, 0.8);
        mixed = addText(mixed, 0.2);
        mixed.text[0].duration = 0.3;
        const text = addText(emptyTimeline(), 0);
        text.text[0].duration = 0.2;
        text.resolution = "720";
        const sound = appendAsset(emptyTimeline(), audio, 0);
        sound.resolution = "720";
        for (const [index, timeline] of [{ ...mixed, text: [] }, mixed, text, sound].entries()) {
            const output = join(directory, `result-${index}.mp4`);
            const media = new Map([["video", { path: videoPath, video: 0, audio: 1 }], ["image", { path: imagePath, video: 0 }], ["audio", { path: audioPath, audio: 0 }]]);
            const overlays = new Map(timeline.text.map(clip => [clip.id, overlayPath]));
            const renderArgs = [...timelineArgs(timeline, media, overlays), ...encoder, output];
            const log = run(renderArgs);
            const metadata = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", output], { windowsHide: true, encoding: "utf8" }));
            assert.equal(metadata.streams.find((stream: { codec_type: string }) => stream.codec_type === "video").codec_name, "h264");
            assert.equal(metadata.streams.find((stream: { codec_type: string }) => stream.codec_type === "audio").codec_name, "aac");
            assert.ok(Number(metadata.format.duration) > 0 && Number(metadata.format.duration) <= timelineDuration(timeline) + 0.1, `case ${index}: actual ${metadata.format.duration}, expected <= ${timelineDuration(timeline)}\n${renderArgs.join(" ")}\n${log}`);
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});
