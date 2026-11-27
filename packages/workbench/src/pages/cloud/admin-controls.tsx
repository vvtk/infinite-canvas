import {useState,type ComponentProps,type ReactNode} from "react";
import {AlertDialog,AlertDialogCancel,AlertDialogContent,AlertDialogDescription,AlertDialogFooter,AlertDialogHeader,AlertDialogTitle} from "@infinite-canvas/plugin-sdk/ui/alert-dialog";
import {Table,TableBody,TableCell,TableHead,TableHeader,TableRow} from "@infinite-canvas/plugin-sdk/ui/table";
import {ListPagination} from "../../components/ui/list-pagination";
import {Sheet,SheetContent,SheetHeader,SheetTitle} from "../../components/ui/sheet";
import {Button} from "./ui";

export function AdminTable<T>({items,columns,rowKey,minWidth,unit="条",pagination,onRow}:{
    items:T[];
    columns:{title:string;key?:string;render:(value:undefined,row:T,index:number)=>ReactNode}[];
    rowKey:(row:T)=>string;
    minWidth?:string;
    unit?:string;
    pagination?:false|{current:number;pageSize:number;total:number;onChange:(page:number,size:number)=>void};
    onRow?:(row:T)=>ComponentProps<typeof TableRow>;
}){
    const [page,setPage]=useState(1),[size,setSize]=useState(10);
    const current=Math.min(page,Math.max(1,Math.ceil(items.length/size)));
    const visible=pagination===undefined?items.slice((current-1)*size,current*size):items;
    const pager=pagination??{current,pageSize:size,total:items.length,onChange:(next:number,nextSize:number)=>{setPage(nextSize===size?next:1);setSize(nextSize);}};
    return <>
        <Table className={minWidth}>
            <TableHeader><TableRow>{columns.map(column=><TableHead key={column.key??column.title}>{column.title}</TableHead>)}</TableRow></TableHeader>
            <TableBody>{visible.map((row,index)=><TableRow key={rowKey(row)} {...onRow?.(row)}>{columns.map(column=><TableCell key={column.key??column.title}>{column.render(undefined,row,index)}</TableCell>)}</TableRow>)}</TableBody>
        </Table>
        {pager&&<div className="mt-4 flex flex-wrap items-center justify-end gap-3 text-sm">
            <span>共 {pager.total} {unit}</span>
            <ListPagination {...pager}/>
        </div>}
    </>;
}

export function AdminDrawer({title,open,onClose,wide,children}:{title:string;open:boolean;onClose:()=>void;wide?:boolean;children:ReactNode}){
    return <Sheet open={open} onOpenChange={next=>{if(!next)onClose();}}>
        <SheetContent className={wide?"w-full overflow-y-auto sm:max-w-2xl":"w-full overflow-y-auto"} aria-describedby={undefined}>
            <SheetHeader className="pr-12"><SheetTitle>{title}</SheetTitle></SheetHeader>
            <div className="min-w-0 px-4 pb-4">{children}</div>
        </SheetContent>
    </Sheet>;
}

export function AdminConfirm({title,description,open,busy,onClose,onConfirm}:{title:string;description:string;open:boolean;busy?:boolean;onClose:()=>void;onConfirm:()=>void|Promise<void>}){
    return <AlertDialog open={open} onOpenChange={next=>{if(!next&&!busy)onClose();}}>
        <AlertDialogContent>
            <AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle><AlertDialogDescription>{description}</AlertDialogDescription></AlertDialogHeader>
            <AlertDialogFooter><AlertDialogCancel disabled={busy}>取消</AlertDialogCancel><Button disabled={busy} onClick={()=>void onConfirm()}>确认</Button></AlertDialogFooter>
        </AlertDialogContent>
    </AlertDialog>;
}
