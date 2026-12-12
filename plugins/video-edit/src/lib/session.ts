import { timelineDuration, type Timeline } from "@infinite-canvas/video-runtime/timeline";

type Save = (timeline: Timeline, files: ReadonlyMap<string, Blob>) => Promise<void>;
export type SessionSnapshot = { timeline: Timeline; saving: boolean; dirty: boolean; error: string; canUndo: boolean; canRedo: boolean };
export type Transport = { time: number; playing: boolean; owner: string; selected: string | null; muted: boolean; volume: number; zoom: number; snap: boolean; busy: boolean; libraryRequested: boolean; exportOpen: boolean; phase: string };

// One ordered save queue for both node and editor; failed drafts remain editable and retryable.
export class TimelineSession {
    private listeners = new Set<() => void>();
    private past: Timeline[] = [];
    private future: Timeline[] = [];
    private queue: Promise<void> = Promise.resolve();
    private revision = 0;
    private persisted = 0;
    readonly files = new Map<string, Blob>();
    exportJob: AbortController | null = null;
    private snapshot: SessionSnapshot;
    private transport: Transport = { time: 0, playing: false, owner: "", selected: null, muted: false, volume: 1, zoom: 46, snap: true, busy: false, libraryRequested: false, exportOpen: false, phase: "" };
    private transportListeners = new Set<() => void>();
    private save: Save;
    readonly signal: AbortSignal;

    constructor(timeline: Timeline, save: Save, signal: AbortSignal, error = "") {
        this.save = save;
        this.signal = signal;
        this.snapshot = { timeline, saving: false, dirty: false, error, canUndo: false, canRedo: false };
        signal.addEventListener("abort", () => { this.exportJob?.abort(); this.files.clear(); this.listeners.clear(); this.transportListeners.clear(); }, { once: true });
    }

    getSnapshot = () => this.snapshot;
    subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
    getTransport = () => this.transport;
    subscribeTransport = (listener: () => void) => { this.transportListeners.add(listener); return () => { this.transportListeners.delete(listener); }; };
    setTransport(patch: Partial<Transport>) {
        this.transport = { ...this.transport, ...patch };
        this.transportListeners.forEach(listener => listener());
    }
    private publish(patch: Partial<SessionSnapshot>) {
        this.snapshot = { ...this.snapshot, ...patch, canUndo: this.past.length > 0, canRedo: this.future.length > 0 };
        this.listeners.forEach(listener => listener());
    }

    reportError(error: unknown) {
        if (!this.signal.aborted) this.publish({ error: error instanceof Error ? error.message : String(error) });
    }

    commit(timeline: Timeline) {
        this.signal.throwIfAborted();
        if (timeline === this.snapshot.timeline) return;
        this.past.push(this.snapshot.timeline);
        this.future = [];
        this.replace(timeline);
    }

    private replace(timeline: Timeline) {
        this.revision++;
        this.setTransport({ playing: false, time: Math.min(this.transport.time, timelineDuration(timeline)) });
        this.publish({ timeline, dirty: true, error: "" });
        void this.flush().catch(() => {});
    }

    restore(timeline: Timeline) {
        if (this.snapshot.dirty || JSON.stringify(timeline) === JSON.stringify(this.snapshot.timeline)) return;
        this.past = [];
        this.future = [];
        this.setTransport({ playing: false, selected: null, time: Math.min(this.transport.time, timelineDuration(timeline)) });
        this.publish({ timeline });
    }

    undo() {
        const previous = this.past.pop();
        if (!previous) return;
        this.future.push(this.snapshot.timeline);
        this.replace(previous);
    }

    redo() {
        const next = this.future.pop();
        if (!next) return;
        this.past.push(this.snapshot.timeline);
        this.replace(next);
    }

    flush() {
        const revision = this.revision;
        const timeline = this.snapshot.timeline;
        const run = this.queue.catch(() => {}).then(async () => {
            this.signal.throwIfAborted();
            if (revision <= this.persisted) return;
            this.publish({ saving: true, error: "" });
            try {
                await this.save(timeline, new Map(timeline.assets.flatMap(({ slot }) => {
                    const file = this.files.get(slot);
                    return file ? [[slot, file] as const] : [];
                })));
                this.signal.throwIfAborted();
                this.persisted = revision;
                this.publish({ dirty: this.revision !== revision });
            } catch (error) {
                if (!this.signal.aborted) this.publish({ error: error instanceof Error ? error.message : "时间线保存失败", dirty: true });
                throw error;
            } finally {
                this.publish({ saving: false });
            }
        });
        this.queue = run;
        return run;
    }
}
