/* C-LINK 0.2.0-clink.12 时间位图样式合成的精确子集。
   证据：desktop/watchface/engine/watchfaceStudio.ts
   - buildTimeStyleOverrides: 8403–8518
   - buildTimeSpriteReplacements: 8581–8725
   - timeSpriteCanvasSize/timeStyleScale: 4695–4740, 7380–7388
   当前只接受原模板 PNG + scale=1、无桌面字体/旋转/字距。其它情况必须显式报错，
   不能用缩放近似或静默丢色。PNG 使用产品共享 RGBA 解码器，最终比较像素而非编码器字节。 */
import { describeTemplate, templateAssets } from '../archiveTemplate.mjs';
import { decodePng, encodePng } from '../png.mjs';
import { canvasPngChannel } from './canvasUnpremulTable.mjs';

const PARTS=[
  {ids:['hour','hours'],digits:[
    {slot:'high',posKey:'time_hour_high_pos',fontKey:'time_hour_high_font',folder:'cl_hh'},
    {slot:'low',posKey:'time_hour_low_pos',fontKey:'time_hour_low_font',folder:'cl_hl'}]},
  {ids:['minute','minutes'],digits:[
    {slot:'high',posKey:'time_minute_high_pos',fontKey:'time_minute_high_font',folder:'cl_mh'},
    {slot:'low',posKey:'time_minute_low_pos',fontKey:'time_minute_low_font',folder:'cl_ml'}]},
  {ids:['second','seconds'],digits:[
    {slot:'high',posKey:'time_second_high_pos',fontKey:'time_second_high_font',folder:'cl_sh'},
    {slot:'low',posKey:'time_second_low_pos',fontKey:'time_second_low_font',folder:'cl_sl'}]},
];

function unsupported(part,feature){
  const error=new Error(`STUDIO_TIME_STYLE_UNSUPPORTED: ${part} 的 ${feature} 尚未接入真实字模合成`);
  error.code='STUDIO_TIME_STYLE_UNSUPPORTED';
  throw error;
}

function assertSimpleStyle(style,part,globalFontFamily){
  if(globalFontFamily||style?.fontFamily)unsupported(part,'fontFamily');
  if(style?.fontSize!==undefined||style?.size!==undefined)unsupported(part,'fontSize');
  if(style?.rasterFont)unsupported(part,'rasterFont');
  if(style?.scale!==undefined&&Number(style.scale)!==1)unsupported(part,'scale != 1');
  if(Math.abs(Number(style?.letterSpacing)||0)>=0.001)unsupported(part,'letterSpacing');
  if(Math.abs(Number(style?.rotation)||0)>=0.0001)unsupported(part,'rotation');
}

function parsePos(value){
  const m=String(value||'').match(/^\{\s*(-?\d+)\s*,\s*(-?\d+)\s*\}$/);
  return m?{x:Number(m[1]),y:Number(m[2])}:null;
}

function findFolder(resolution,name){
  const normalized=String(name||'').replace(/\\/g,'/');
  return resolution.spriteFolders.find(folder=>folder.folder===normalized)||null;
}

function tintPng(dataUrl,color){
  const base64=String(dataUrl||'').replace(/^data:image\/png;base64,/i,'');
  const image=decodePng(Buffer.from(base64,'base64'));
  const rgb=color?color.slice(1).match(/.{2}/g).map(x=>Number.parseInt(x,16)):null;
  for(let i=0;i<image.data.length;i+=4){
    const alpha=image.data[i+3];
    if(alpha===0){image.data[i]=0;image.data[i+1]=0;image.data[i+2]=0;continue;}
    const source=rgb||[image.data[i],image.data[i+1],image.data[i+2]];
    image.data[i]=canvasPngChannel(source[0],alpha);
    image.data[i+1]=canvasPngChannel(source[1],alpha);
    image.data[i+2]=canvasPngChannel(source[2],alpha);
  }
  return `data:image/png;base64,${encodePng(image).toString('base64')}`;
}

function styleForPart(styles,part){
  return part.ids.map(id=>styles?.[id]).find(Boolean)||null;
}

function normalizedAsset(value){return String(value||'').trim().replace(/\\/g,'/').replace(/^\.\//,'');}
function stableFolderSuffix(value){
  let hash=2166136261;
  for(let index=0;index<value.length;index+=1){hash^=value.charCodeAt(index);hash=Math.imul(hash,16777619);}
  return (hash>>>0).toString(36).slice(0,6);
}
function mergeOverrides(groups){
  const map=new Map();
  for(const override of groups.flat())map.set(override.path,{...(map.get(override.path)||{}),...(override.values||{})});
  return [...map].map(([path,values])=>({path,values}));
}

/* watchfaceStudio.ts:555–682。Current/AOD 共存的模板必须克隆到
   studio/current_*，否则当前屏改色会连同 AOD 的共享原图一起改掉。 */
function retargetCurrent(details,configOverrides,assetReplacements){
  if(!details.resolutions.some(r=>Object.keys(r.aodConfig||{}).length))return {configOverrides,assetReplacements};
  const effective=new Map(details.resolutions.map(r=>[r.directory,{...r.config}]));
  for(const override of configOverrides){
    const directory=override.path.split('/')[0];
    if(effective.has(directory)&&/\/config\.txt$/i.test(override.path))Object.assign(effective.get(directory),override.values);
  }
  const pathOverrides=[],replacements=[],folderNames=new Map();
  for(const replacement of assetReplacements){
    const separator=replacement.path.indexOf('/');if(separator<0)continue;
    const directory=replacement.path.slice(0,separator),relativePath=replacement.path.slice(separator+1);
    const config=effective.get(directory);if(!config)continue;
    const slash=relativePath.lastIndexOf('/');
    const sourceFolder=slash>=0?relativePath.slice(0,slash):'';
    const sourceFile=slash>=0?relativePath.slice(slash+1):relativePath;
    const matchedKeys=Object.entries(config).flatMap(([key,value])=>{
      const normalized=normalizedAsset(value);if(!normalized||['background_icon','watchface_thmb_icon'].includes(key))return [];
      return (sourceFolder&&normalized===sourceFolder)||normalized===relativePath?[{key,direct:normalized===relativePath}]:[];
    });
    if(!matchedKeys.length)continue;
    const directOnly=matchedKeys.every(x=>x.direct);
    const folderKey=`${directory}/${directOnly?relativePath:sourceFolder||relativePath}`;
    let targetFolder=folderNames.get(folderKey);
    if(!targetFolder){
      const basename=((directOnly?sourceFile.replace(/\.png$/i,''):sourceFolder.split('/').at(-1))||'asset').toLowerCase().replace(/[^a-z0-9_-]/g,'_').slice(0,42);
      targetFolder=`studio/current_${basename}_${stableFolderSuffix(folderKey)}`;folderNames.set(folderKey,targetFolder);
    }
    const targetFile=/^\d{2}\.png$/i.test(sourceFile)?sourceFile.toLowerCase():'00.png';
    replacements.push({...replacement,path:`${directory}/${targetFolder}/${targetFile}`,create:true,allowDimensionOverride:true});
    pathOverrides.push({path:`${directory}/config.txt`,values:Object.fromEntries(matchedKeys.map(({key,direct})=>[key,(direct?`${targetFolder}/${targetFile}`:targetFolder).replace(/\//g,'\\')]))});
  }
  return {configOverrides:mergeOverrides([configOverrides,pathOverrides]),assetReplacements:replacements};
}

/** 返回 archiveBuild 的直接输入；坐标、目录、资源命名与冻结 C-LINK 对齐。 */
export function composeStudioTimeStyles(archive,styles={},options={}){
  const details=describeTemplate(archive,'studio');
  const configOverrides=[];
  const jobs=[];
  for(const resolution of details.resolutions){
    for(const part of PARTS){
      const style=styleForPart(styles,part);
      if(!style)continue;
      const label=part.ids[0];
      assertSimpleStyle(style,label,options.fontFamily||'');
      const declared=part.digits.filter(d=>String(resolution.config[d.posKey]||'').trim()&&String(resolution.config[d.fontKey]||'').trim());
      const planned=declared.flatMap(digit=>{
        const pos=parsePos(resolution.config[digit.posKey]);
        const source=findFolder(resolution,resolution.config[digit.fontKey]);
        const sample=source?.files?.[0];
        return pos&&source&&sample?[{digit,pos,source,sample}]:[];
      });
      if(planned.length&&planned.length===declared.length){
        const x0=Math.min(...planned.map(x=>x.pos.x));
        const y0=Math.min(...planned.map(x=>x.pos.y));
        const x1=Math.max(...planned.map(x=>x.pos.x+x.sample.width));
        const y1=Math.max(...planned.map(x=>x.pos.y+x.sample.height));
        const centerX=(x0+x1)/2,centerY=(y0+y1)/2;
        const baseGap=planned[1]?planned[1].pos.x-(planned[0].pos.x+planned[0].sample.width):0;
        const targetWidth=planned.reduce((sum,x)=>sum+x.sample.width,0)+baseGap*(planned.length-1);
        let targetX=centerX-targetWidth/2;
        const values={};
        for(const item of planned){
          values[item.digit.posKey]=`{${Math.round(targetX)},${Math.round(centerY+(item.pos.y+item.sample.height/2-centerY)-item.sample.height/2)}}`;
          values[item.digit.fontKey]=item.digit.folder;
          targetX+=item.sample.width+baseGap;
        }
        configOverrides.push({path:`${resolution.directory}/config.txt`,values});
      }
      for(const digit of part.digits){
        const source=findFolder(resolution,resolution.config[digit.fontKey]);
        if(!source)continue;
        source.files.slice(0,10).forEach((file,value)=>jobs.push({
          source:file,path:`${resolution.directory}/${digit.folder}/${String(value).padStart(2,'0')}.png`,color:style.color,
        }));
      }
    }
  }
  const assets=jobs.length?templateAssets(archive,[...new Set(jobs.map(job=>job.source.path))],true):[];
  const byPath=new Map(assets.map(asset=>[asset.path,asset]));
  const assetReplacements=jobs.flatMap(job=>{
    const source=byPath.get(job.source.path);
    return source?[{path:job.path,dataUrl:tintPng(source.dataUrl,job.color),create:true}]:[];
  });
  return retargetCurrent(details,configOverrides,assetReplacements);
}
