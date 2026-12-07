/** Losslessly meshopt-compress geometry without changing any scene/material/node index.
 * Run after export_scene_assets.py. PNG images remain lossless; every geometry
 * buffer is decoded and compared byte-for-byte before the compressed GLB is saved.
 * Static .presentation.json indices are valid for both original and .meshopt.glb.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { MeshoptEncoder, MeshoptDecoder } from 'meshoptimizer';
import validator from 'gltf-validator';
const [art, ...requested] = process.argv.slice(2);
if (!art || requested.some(level => !/^[1-5]$/.test(level))) {
  throw new Error('Usage: node compress_scene_assets.mjs ART_DIRECTORY [1 2 3 4 5]');
}
const directory = path.resolve(art);
const levels = requested.length ? requested.map(Number) : [1, 2, 3, 4, 5];
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);
const sha=(await import('node:crypto')).createHash;
const reports=[];
for(const level of levels){
  const source=await fs.readFile(path.join(directory,`level${level}.glb`));
  const jl=source.readUInt32LE(12);
  const json=JSON.parse(source.subarray(20,20+jl).toString());
  const binary=source.subarray(28+jl);
  const chunks=[]; let offset=0,fallback=0,compressed=0;
  function append(data){const padding=(4-offset%4)%4;if(padding){chunks.push(Buffer.alloc(padding));offset+=padding;}const at=offset;chunks.push(Buffer.from(data));offset+=data.length;return at;}
  const widths={SCALAR:1,VEC2:2,VEC3:3,VEC4:4};
  for(let index=0;index<json.bufferViews.length;index++){
    const view=json.bufferViews[index];
    const raw=binary.subarray(view.byteOffset??0,(view.byteOffset??0)+view.byteLength);
    const acc=json.accessors.find(a=>a.bufferView===index);
    if(!acc||!view.target){view.buffer=0;view.byteOffset=append(raw);continue;}
    const element={5121:1,5123:2,5125:4,5126:4}[acc.componentType];
    const stride=element*widths[acc.type];
    // INDICES preserves exact index order. TRIANGLES may cyclically rotate
    // vertices within each triangle, which is visually equivalent but not a
    // byte-identical archival roundtrip.
    const mode=view.target===34963?'INDICES':'ATTRIBUTES';
    if(stride%4&&mode==='ATTRIBUTES')throw new Error(`Unexpected packed attribute ${index}`);
    const encoded=MeshoptEncoder.encodeGltfBuffer(new Uint8Array(raw),acc.count,stride,mode);
    const decoded=new Uint8Array(raw.length);
    MeshoptDecoder.decodeGltfBuffer(decoded,acc.count,stride,encoded,mode);
    if(!Buffer.from(decoded).equals(raw))throw new Error(`Lossless roundtrip failed: level${level} view${index}`);
    const encodedOffset=append(encoded);
    view.buffer=1;view.byteOffset=fallback;
    if(mode==='ATTRIBUTES')view.byteStride=stride;
    view.extensions={...view.extensions,EXT_meshopt_compression:{buffer:0,byteOffset:encodedOffset,byteLength:encoded.length,
      byteStride:stride,count:acc.count,mode}};
    fallback+=raw.length+(4-raw.length%4)%4;compressed++;
  }
  json.buffers=[{byteLength:offset},{byteLength:fallback,extensions:{EXT_meshopt_compression:{fallback:true}}}];
  json.extensionsUsed=[...new Set([...(json.extensionsUsed??[]),'EXT_meshopt_compression'])];
  json.extensionsRequired=[...new Set([...(json.extensionsRequired??[]),'EXT_meshopt_compression'])];
  json.asset.extras={...json.asset.extras,losslessMeshopt:true};
  const j0=Buffer.from(JSON.stringify(json));const j=Buffer.concat([j0,Buffer.alloc((4-j0.length%4)%4,32)]);
  const b0=Buffer.concat(chunks);const b=Buffer.concat([b0,Buffer.alloc((4-b0.length%4)%4)]);
  const header=Buffer.alloc(20);header.writeUInt32LE(0x46546c67);header.writeUInt32LE(2,4);header.writeUInt32LE(28+j.length+b.length,8);header.writeUInt32LE(j.length,12);header.writeUInt32LE(0x4e4f534a,16);
  const bh=Buffer.alloc(8);bh.writeUInt32LE(b.length);bh.writeUInt32LE(0x004e4942,4);
  const output=Buffer.concat([header,j,bh,b]);
  const validation=await validator.validateBytes(new Uint8Array(output),{maxIssues:100});
  if(validation.issues.numErrors)throw new Error(`Level ${level} validation errors: ${JSON.stringify(validation.issues)}`);
  const name=`level${level}.meshopt.glb`;
  await fs.writeFile(path.join(directory,name),output);
  const report={level,file:name,sourceBytes:source.length,bytes:output.length,sha256:sha('sha256').update(output).digest('hex'),
    ratio:output.length/source.length,compressedBufferViews:compressed,losslessByteComparison:true,indicesUnchanged:true,validation:validation.issues};
  reports.push(report);
  console.log(JSON.stringify({level,bytes:output.length,sourceBytes:source.length,errors:validation.issues.numErrors,warnings:validation.issues.numWarnings}));
}
await fs.writeFile(path.join(directory,'compression-report.json'),JSON.stringify(reports,null,2)+'\n');
