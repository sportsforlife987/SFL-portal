// The legacy Expo prototype is separate from the native Shift Android build.
// Refuse cloud builds until its dependency tree is updated and reviewed.
const {packages}=require('./package-lock.json');
const minimum={glob:[14,0,6],minimatch:[11,0,8],zod:[4,6,6]};
for(const [path,item] of Object.entries(packages)){
  const name=item.name??path.split('node_modules/').at(-1);
  if(!Object.hasOwn(minimum,name)) continue;
  const parsed=item.version.split('.').map(Number);
  if(name==='minimatch' && parsed[0]<7)continue;
  const floor=minimum[name];
  const i=floor.findIndex((n,k)=>n!==parsed[k]);
  if(!/^\d+\.\d+\.\d+$/.test(item.version) || (i>=0 && parsed[i]<floor[i]))
    throw Error('Expo release blocked by the local advisory check. Update the Expo dependency tree and rerun the offline scan.');
}
