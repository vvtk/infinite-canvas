import { useLayoutEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { createViewport } from "./viewport";

export type Viewport = ReturnType<typeof createViewport>;

export function ViewportScene({ connect, onCameraChange, onSelection }: {
    connect(viewport: Viewport | null): void;
    onCameraChange(): void;
    onSelection(name: string | null): void;
}) {
    const scene = useThree(state => state.scene);
    const canvas = useThree(state => state.gl.domElement);
    const set = useThree(state => state.set);
    const viewport = useRef<Viewport>(null);
    useLayoutEffect(() => {
        const mounted = createViewport(canvas, scene, camera => set({ camera }), onCameraChange, onSelection);
        viewport.current = mounted;
        connect(mounted);
        return () => {
            viewport.current = null;
            connect(null);
            mounted.dispose();
        };
    }, [canvas, connect, onCameraChange, onSelection, scene, set]);
    useFrame(() => viewport.current?.beforeFrame(), -1);
    useFrame(() => viewport.current?.afterFrame(), 2);
    return null;
}
