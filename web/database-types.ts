// The database renderer supplies a mounted block and view. A record's own
// property list can edit its columns without a mounted database on the page.
import type {Block,Column,Database,Page,View} from './types.js'
import type {RectLike} from './ui.js'
import type {filterState} from './view-filters.js'
export type {FilterRule as Rule,SortRule as Sort,TeamPerson as Person} from './types.js'

export type FilterState=ReturnType<typeof filterState>
export type Anchor=Element|Range|DOMRectReadOnly|RectLike|MouseEvent|Touch
export type DatabaseView=View&Required<Pick<View,'filters'|'sorts'|'widths'|'wrap'|'calc'|'hidden'>>
export type DatabaseBlock=Omit<Block,'views'>&{views:DatabaseView[]}

type BaseContext={p:Page;db:Database;locked:boolean;configLocked:boolean;access?:number}
type AddRecord={group?:string;day?:string;template?:string|null;props?:Record<string,unknown>;title?:string;silent?:boolean}
export type DatabaseContext=BaseContext&{
  detail?:false;b:DatabaseBlock;v:DatabaseView;root:HTMLElement;expanded?:boolean;orderLocked?:boolean
  releaseDetached?:()=>boolean
  filterUser?:string;personalFilters?:FilterState|null;rows:Page[];cols:Column[];drawn:Page[];drawnIndex:Map<string,number>
  open:(record:Page,options?:{focus?:boolean})=>void;add:(options?:AddRecord)=>Page|undefined;select:(record:Page)=>void
  menu:(record:Page,at:Anchor)=>void;move:(record:Page,key:string,column?:Column)=>void
  drag:(record:Page,node:HTMLElement)=>void;rowTools:(record:Page,node:HTMLElement,key:string)=>Node
}
export type RecordContext=BaseContext&{
  detail:true;b?:undefined;v?:undefined;root?:undefined;filterUser?:undefined
}
export type PropertyContext=DatabaseContext|RecordContext
// Configuring a calculated column only needs the view's identity and access state.
export type ViewConfig=Pick<DatabaseContext,'b'|'p'|'db'|'v'|'detail'|'filterUser'|'configLocked'>
