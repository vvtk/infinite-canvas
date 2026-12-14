import { assignProject, loadProjects, markProjectActive, ownerOf, useCreativeProjects } from "@workbench/stores/use-creative-project-store";
import { registerMediaAsset, useAssetStore, type MediaAssetInput } from "@workbench/stores/use-asset-store";
import type { CreativeProject, ProjectMember, ProjectMemberKey } from "@infinite-canvas/shared/creative-project";
import { folderDescendantIds } from "@workbench/lib/asset-folders";
import type { Asset, AssetFolder } from "@workbench/stores/use-asset-store";

export function projectAssets(project: CreativeProject, folders: AssetFolder[], assets: Asset[], members: Partial<Record<ProjectMemberKey, ProjectMember>>) {
    const ids = new Set([project.defaultFolder, ...project.folders]);
    for (const root of [...ids]) for (const id of folderDescendantIds(folders, root)) ids.add(id);
    return assets.filter(asset => (asset.folderId && ids.has(asset.folderId)) || members[`asset:${project.id}:${asset.id}`]?.creativeProjectId === project.id);
}

export function assetsFor(project?: CreativeProject) {
    const { folders, assets } = useAssetStore.getState();
    return project ? projectAssets(project, folders, assets, useCreativeProjects.getState().members) : assets;
}

export async function linkExisting(project: CreativeProject, assetId: string) {
    if (!assetsFor(project).some(a => a.id === assetId)) await assignProject(`asset:${project.id}:${assetId}`, project.id);
    else markProjectActive(project.id);
}

export async function registerProjectAsset(input: MediaAssetInput, target: { canvasId?: string; sessionId?: string; creativeProjectId?: string }) {
    await loadProjects();
    const project = target.canvasId ? ownerOf(`canvas:${target.canvasId}`) : target.sessionId ? ownerOf(`session:${target.sessionId}`)
        : useCreativeProjects.getState().projects.find(p => p.id === target.creativeProjectId);
    if (target.creativeProjectId && !project) throw new Error("项目已删除");
    const id = await registerMediaAsset({ ...input, folderId: project?.defaultFolder });
    if (id && project) await linkExisting(project, id);
    return id;
}
