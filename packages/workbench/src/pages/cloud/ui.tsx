import {useEffect, useRef, useState, type ReactNode} from "react";
import {toast} from "sonner";
import {cloudRequest, cloudSessionKey, useCloudSession} from "../../services/cloud/runtime";
export {Button} from "@infinite-canvas/plugin-sdk/ui/button";
export {Input} from "@infinite-canvas/plugin-sdk/ui/input";
export const fieldClass = "w-full rounded-md border border-input bg-background p-2 text-sm";
export function Field({label,children}:{label:string;children:ReactNode}) {return <label className="block space-y-1 text-sm"><span>{label}</span>{children}</label>;}
export function Json({value}:{value:unknown}) {return <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{JSON.stringify(value,null,2)}</pre>;}
export function useCloudQuery<T>(path:string,admin=true) {
    const session=useCloudSession(), key=cloudSessionKey();
    const [epoch,reload]=useState(0);
    const [state,setState]=useState<{identity:string;data?:T;error?:string;loading:boolean}>({identity:"",loading:true});
    const identity=JSON.stringify([key,path]);
    useEffect(()=>{
        const controller=new AbortController();
        setState(current=>current.identity===identity?{...current,loading:true,error:undefined}:{identity,loading:true});
        cloudRequest<T>(path,undefined,"GET",controller.signal,admin).then(data=>{
            if(!controller.signal.aborted)setState({identity,data,loading:false});
        }).catch(error=>{if(!controller.signal.aborted)setState({identity,error:error instanceof Error?error.message:"加载失败",loading:false});});
        return ()=>controller.abort();
    },[identity,epoch,admin,path]);
    return {...(state.identity===identity?state:{loading:true,data:undefined,error:undefined}),session,refresh:()=>reload(value=>value+1)};
}
export function useAction(refresh:()=>void) {
    const [busy,setBusy]=useState(false);const active=useRef(false);
    const run=async(action:()=>Promise<unknown>,refreshAfter=true)=>{
        if(active.current)return false;
        active.current=true;setBusy(true);
        try {await action();if(refreshAfter)refresh();toast.success("操作已完成");return true;}
        catch(error){toast.error(error instanceof Error?error.message:"操作失败");if(refreshAfter)refresh();return false;}
        finally{active.current=false;setBusy(false);}
    };
    return {busy,run};
}
export function Status({loading,error}:{loading:boolean;error?:string}) {return <div aria-live="polite">{loading?<p>加载中…</p>:null}{error?<p role="alert" className="text-destructive">{error}</p>:null}</div>;}
