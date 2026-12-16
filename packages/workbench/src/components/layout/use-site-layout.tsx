import { useEffect } from "react";
import { Link } from "react-router-dom";
import { useCloudSession } from "@workbench/services/cloud/runtime";
import { privateChannelsRestricted, useSiteSettings } from "@workbench/services/site-settings";
import type { UserLayoutSiteProps } from "@workbench/layouts/user-layout";

export function useSiteLayout() {
    const session = useCloudSession();
    const settings = useSiteSettings((state) => state.settings);
    const hidePrivateChannels = useSiteSettings((state) => privateChannelsRestricted(state, session?.admin));
    const siteName = settings?.siteName?.trim() || "无限画布";
    useEffect(() => { if (session) document.title = window.canvasDesktop ? `${siteName} · 本地工作台` : siteName; }, [siteName, session]);
    const logo = settings?.logoUrl;
    const brand = settings && <Link to="/" className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-base font-medium tracking-tight">
        {logo && (/^https?:\/\//i.test(logo) || /^\/api\/library\/media\/[\w-]+$/.test(logo)) ? <img src={logo} alt="" className="size-5 object-contain" /> : <span className="size-5 bg-current" style={{ mask: "url(/logo.svg) center / contain no-repeat" }} />}{siteName}
    </Link>;
    const options: UserLayoutSiteProps = {
        brand, notice: settings?.announcement,
        hidePrivateChannels,
    };
    return { settings, options };
}
