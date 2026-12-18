const semver=require('../companion/node_modules/semver'),docs=require('../backend/data/osv-relevant.json')
for(const base of ['.','companion','output/qr-tools']){
 const pkgs=JSON.parse(require('fs').readFileSync(base+'/package-lock.json')).packages
 const findings=new Set()
 for(const [path,p] of Object.entries(pkgs)){
 if(!path) continue
 const name=p.name??path.split('node_modules/').at(-1)
 for(const [id,n,versions,ranges,severity] of docs){
 if(n!==name)continue
 let hit=versions.includes(p.version)
 for(const range of ranges){
 if(range.type==='GIT')continue
 let affected=false
 for(const {introduced,fixed,last_affected,limit} of range.events){
 if(introduced && (introduced==='0'||semver.gte(p.version,introduced)))affected=true
 if((fixed&&semver.gte(p.version,fixed))||(last_affected&&semver.gt(p.version,last_affected))||(limit&&semver.gte(p.version,limit)))affected=false
 }
 hit ||=affected
 }
 if(hit)findings.add([name,p.version,id,severity].join(' '))
 }
 }
 if(findings.size)process.exitCode=1
 console.log(base,Object.keys(pkgs).length-1,findings.size,[...findings].slice(0,20))
}
