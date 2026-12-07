import type { RuntimeLevel, Vec3 } from './types';

export type BoxPosition = readonly [x:number, z:number];
export const BOX_HOME:BoxPosition=[-75,125];
const EPS=.001;
// level14 Box 207 has a 32.6 × 35 × 35.9 collider, uniformly scaled by .753416.
// Player 118 turns toward movement: its forward half-depth is 8.75, half-width 12.5.
const halfX=32.6*.753416/2, halfZ=35.9*.753416/2, offsetZ=.753416;
const playerDepth=8.75, playerWidth=12.5, playerSideOffset=3.139;
const dock:BoxPosition=[-125,125];
export function isDocked(box:BoxPosition|null|undefined):boolean {
  // The trigger is at (-125,20,125), the box pivot rests at Y=22.
  return !!box&&Math.hypot(box[0]-dock[0],box[1]-dock[1],2)<25;
}
function supported(level:RuntimeLevel,b:BoxPosition):boolean {
  // The eleven level14 LandLawnTex box colliders lie under these eleven high road nodes.
  // Their static size is 50×50. A rotation-locked rigidbody can rest on any footprint overlap.
  for(const n of level.nodes.values()){
    const [x,y,z]=n.position;
    if(y>20&&Math.abs(b[0]-x)<25+halfX-EPS&&Math.abs(b[1]+offsetZ-z)<25+halfZ-EPS)return true;
  }
  return false;
}
function overlaps(b:BoxPosition,p:Vec3):boolean{
  // Most conservative player extent among the four headings, including its asymmetric center.
  return Math.abs(b[0]-p[0])<halfX+playerWidth+playerSideOffset-EPS&&Math.abs(b[1]+offsetZ-p[2])<halfZ+playerWidth+playerSideOffset-EPS;
}
export function recoverBox(level:RuntimeLevel,where:unknown,player:Vec3):BoxPosition|null{
  // A missing value is an old save. A null value represents a submerged box waiting
  // for its home to clear. Neither should place the prop inside the player on load.
  if(where===undefined||where===null)return overlaps(BOX_HOME,player)?null:BOX_HOME;
  if(!Array.isArray(where)||where.length!==2||!where.every(Number.isFinite))return overlaps(BOX_HOME,player)?null:BOX_HOME;
  const b:BoxPosition=[where[0],where[1]];
  return supported(level,b)?b:overlaps(BOX_HOME,player)?null:BOX_HOME;
}
export interface BoxMotion {
  start:BoxPosition|null; end:BoxPosition|null;
  contact:number; pushed:BoxPosition|null; fall:boolean;
}
export function moveBox(level:RuntimeLevel,box:BoxPosition|null,from:Vec3,to:Vec3):BoxMotion {
  const staticBox:BoxMotion={start:box,end:box,contact:1,pushed:null,fall:false};
  if(!box)return {...staticBox,end:overlaps(BOX_HOME,to)?null:BOX_HOME};
  const dx=to[0]-from[0], dz=to[2]-from[2], alongX=Math.abs(dx)>Math.abs(dz),distance=Math.abs(alongX?dx:dz);
  if(distance<EPS||from[1]<19)return staticBox;
  const sign=Math.sign(alongX?dx:dz), across=alongX?box[1]+offsetZ-from[2]:box[0]-from[0];
  const sideOffset=playerSideOffset*(alongX?-sign:sign);
  if(Math.abs(across-sideOffset)>playerWidth+(alongX?halfZ:halfX)-EPS)return staticBox;
  const ahead=((alongX?box[0]:box[1]+offsetZ)-(alongX?from[0]:from[2]))*sign;
  if(ahead<=0)return staticBox;
  const contact=Math.max(0,(ahead-playerDepth-(alongX?halfX:halfZ))/distance);
  if(contact>=1)return staticBox;
  const at=(t:number):BoxPosition=>[box[0]+dx*Math.max(0,t-contact),box[1]+dz*Math.max(0,t-contact)];
  const pushed=at(1);
  // The original rigidbody keeps moving when the kinematic player stops. On an
  // exposed edge its continuation can carry its last supported corner off the grass.
  // At the ferry trigger the original script takes possession before that happens.
  const coast:BoxPosition=[pushed[0]+(alongX?sign*26:0),pushed[1]+(alongX?0:sign*26)];
  if(supported(level,pushed)&&(isDocked(pushed)||supported(level,coast)))return {...staticBox,end:pushed,contact,pushed};
  return {...staticBox,end:overlaps(BOX_HOME,to)?null:BOX_HOME,contact,pushed,fall:true};
}
export function boxAlong(motion:BoxMotion,t:number):BoxPosition|null{
  if(!motion.start||!motion.pushed||t<=motion.contact)return motion.start;
  const u=Math.min(1,(t-motion.contact)/(1-motion.contact));
  return [motion.start[0]+(motion.pushed[0]-motion.start[0])*u,motion.start[1]+(motion.pushed[1]-motion.start[1])*u];
}
