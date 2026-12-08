declare module "sketchup:worker" {
    const script: string;
    export default script;
}

declare module "*.jpg" {
    const base64: string;
    export default base64;
}
