import type { CreativeProject, ProjectMember, ProjectMemberKey } from "@infinite-canvas/shared/creative-project";
import { folderDescendantIds } from "@workbench/lib/asset-folders";
import type { Asset, AssetFolder } from "@workbench/stores/use-asset-store";

export function projectAssets(project: CreativeProject, folders: AssetFolder[], assets: Asset[], members: Partial<Record<ProjectMemberKey, ProjectMember>>) {
    const ids = new Set([project.defaultFolder, ...project.folders]);
    for (const root of [...ids]) for (const id of folderDescendantIds(folders, root)) ids.add(id);
    return assets.filter(asset => (asset.folderId && ids.has(asset.folderId)) || members[`asset:${project.id}:${asset.id}`]?.creativeProjectId === project.id);
}
