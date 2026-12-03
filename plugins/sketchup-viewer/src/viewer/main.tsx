import { createRoot } from "react-dom/client";
import { viewerHandshake, type HostMessage, type ViewerAction } from "../session";
import { Viewer } from "./viewer";
import "./viewer.css";

function connect(event: MessageEvent) {
    if (event.source !== parent || event.data !== viewerHandshake || !event.ports[0]) return;
    window.removeEventListener("message", connect);
    const port = event.ports[0];
    let index = 0;
    const pending = new Map<number, (message: Extract<HostMessage, { type: "response" }>) => void>();
    port.onmessage = ({ data }: MessageEvent<HostMessage>) => {
        if (data.type === "theme") {
            const root = document.documentElement;
            root.dataset.theme = data.dark ? "dark" : "light";
            for (const [key, value] of Object.entries(data.variables)) {
                if (value) root.style.setProperty(key, value);
                else root.style.removeProperty(key);
            }
            window.dispatchEvent(new Event("viewer-theme"));
        } else {
            pending.get(data.id)?.(data);
            pending.delete(data.id);
        }
    };
    const request = (action: ViewerAction) => new Promise<unknown>((resolve, reject) => {
        const id = ++index;
        pending.set(id, message => message.ok ? resolve(message.value) : reject(new Error(message.error)));
        port.postMessage({ ...action, id });
    });
    createRoot(document.getElementById("root")!).render(<Viewer request={request} />);
}
window.addEventListener("message", connect);
