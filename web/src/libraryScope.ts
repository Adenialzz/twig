import type {LibraryData} from './types';

// Set before restoring routes or mounting editors. The legacy library keeps
// existing desktop tabs and reading positions after the initial import.
let prefix='';
let id='';
export function bindLibrary(data:LibraryData){
  id=data.library_id??'';
  prefix=id&&!data.default_library?'library.'+id+'.':'';
}
export const storageKey=(name:string)=>prefix+name;
export function libraryHeaders():Record<string,string>{
  return id?{'X-Wiki-Library':id}:{};
}
