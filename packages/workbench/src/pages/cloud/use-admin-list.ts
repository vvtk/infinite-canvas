import {useState} from "react";
import {queryPath} from "../../services/cloud/admin";
import {useAction,useCloudQuery} from "./ui";

export function useAdminList<T>(path:string){
    const [keyword,setKeyword]=useState("");
    const [search,setSearch]=useState("");
    const query=useCloudQuery<{items:T[]}>(queryPath(`/admin${path}`,{keyword:search}));
    const {refresh}=query;
    const {busy,run:mutate}=useAction(refresh);
    return {busy,keyword,setKeyword,search:setSearch,query,refresh,mutate};
}
