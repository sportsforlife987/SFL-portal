import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomBytes,createHash} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import {createRequire} from 'node:module';
const requireQA=createRequire(path.resolve('output/qr-tools/package.json'));
const qr=requireQA('qrcode'), decode=requireQA('jsqr'), {PNG}=requireQA('pngjs');
const root=path.resolve('backend/data/build-tools');
const files=fs.readdirSync(root,{recursive:true});
const find=name=>files.find(f=>f.endsWith(path.sep+name));
const tool=name=>path.resolve(root,find(name));
const java=tool('java.exe'),keytool=tool('keytool.exe');
const ip=process.argv[2];
if(!/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
 !Object.values(networkInterfaces()).flat().some(n=>n.address===ip)) throw Error('Specify this laptop’s private IPv4 address');
const dir=p=>{fs.mkdirSync(p,{recursive:true});return path.resolve(p)};
const version = fs.readFileSync('companion/shift-android/AndroidManifest.xml','utf8').match(/android:versionName="([0-9.]+)"/)[1];
const keys=dir('backend/data/android-private'),out=dir('output/Shift-v'+version.replace(/\.0$/,''));
function persist(name){
 const file=path.join(keys,name);
 if(!fs.existsSync(file))fs.writeFileSync(file,randomBytes(24).toString('hex'),{flag:'wx',mode:0o600});
 return fs.readFileSync(file,'utf8').trim();
}
const run=(exe,...args)=>execFileSync(exe,args,{stdio:'inherit',windowsHide:true});
if (!process.env.SFL_SIGN_PASS) throw Error('Run build.ps1 under the signing Windows account');
const signing=path.join(keys,'shift.p12'),tls=path.join(keys,ip+'.p12');
function key(file,alias,days,env,...extra){
 if(!fs.existsSync(file))run(keytool,'-genkeypair','-alias',alias,'-keyalg','RSA','-keysize','3072','-validity',days,'-storetype','PKCS12','-keystore',file,'-storepass:env',env,'-dname','CN=SFL Shift '+alias,...extra);
}
if (!fs.existsSync(signing)) throw Error('Existing release signing key required');
process.env.SFL_TLS_PASS=persist('tls.password');
key(tls,'local','365','SFL_TLS_PASS','-ext','SAN=ip:'+ip,'-ext','EKU=serverAuth');
const route=persist('download.path');
const cert=path.join(keys,ip+'.cer');
if(!fs.existsSync(cert))run(keytool,'-exportcert','-alias','local','-keystore',tls,'-storepass:env','SFL_TLS_PASS','-file',cert);
if(process.argv.includes('--keys'))process.exit(0);
const android=tool('android.jar'),aapt=tool('aapt2.exe'),lib=path.join(path.dirname(aapt),'lib');
const source=path.resolve('companion/shift-android');
for(const local of [false,true]){
 const tmp=fs.mkdtempSync(path.join(root,'work-'));
 const file=f=>path.join(tmp,f);
 const name=local?'SFL-Shift-Local':'SFL-Shift';
 const target=path.join(out,name+'.apk');
 const read=f=>fs.readFileSync(path.join(source,f),'utf8');
 let manifest=read('AndroidManifest.xml'),code=read('Shift.java');
 fs.cpSync(path.join(source,'res'),file('res'),{recursive:true});
 if(local){
  manifest=manifest.replace('package="in.sportsforlife.attendance.shift"','package="in.sportsforlife.attendance.shift.local"')
    .replace('android:label="SFL Shift"','android:networkSecurityConfig="@xml/network" android:label="SFL Shift Local"');
  code=code.replace('package in.sportsforlife.attendance.shift;', 'package in.sportsforlife.attendance.shift.local;')
    .replace('https://sfl-portal.vercel.app','https://'+ip+':3443').replace('"sfl-portal.vercel.app"','"127.0.0.1:3000 on the laptop"')
    .replace('SFL Shift 1.4','LOCAL TEST 1.4');
  dir(file('res/xml'));dir(file('res/raw'));
  fs.copyFileSync(cert,file('res/raw/laptop.cer'));
  fs.writeFileSync(file('res/xml/network.xml'),'<network-security-config><base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="@raw/laptop"/></trust-anchors></base-config></network-security-config>');
 }
 fs.writeFileSync(file('Shift.java'),code);
 fs.writeFileSync(file('AndroidManifest.xml'),manifest);
 run(aapt,'compile','--dir',file('res'),'-o',file('resources.zip'));
 run(aapt,'link','-I',android,'--manifest',file('AndroidManifest.xml'),'-o',file('base.apk'),file('resources.zip'));
 run(tool('javac.exe'),'-encoding','UTF-8','--release','8','-classpath',android,'-d',dir(file('classes')),file('Shift.java'));
 run(tool('jar.exe'),'cf',file('classes.jar'),'-C',file('classes'),'.');
 run(java,'-cp',path.join(lib,'d8.jar'),'com.android.tools.r8.D8','--lib',android,'--min-api','29','--output',tmp,file('classes.jar'));
 run(tool('jar.exe'),'uf',file('base.apk'),'-C',tmp,'classes.dex');
 run(tool('zipalign.exe'),'-f','4',file('base.apk'),file('aligned.apk'));
 const signer=path.join(lib,'apksigner.jar');
 run(java,'-jar',signer,'sign','--v4-signing-enabled','false','--ks',signing,'--ks-pass','env:SFL_SIGN_PASS','--out',target,file('aligned.apk'));
 run(java,'-jar',signer,'verify','--verbose','--print-certs',target);
 run(tool('zipalign.exe'),'-c','4',target);
 console.log(execFileSync(aapt,['dump','badging',target],{encoding:'utf8'}).split('\n')[0]);
 const url=local?'https://'+ip+':3080/'+route+'/':'https://sfl-portal.vercel.app/get-shift.html';
 const img=path.join(out,name+'-QR.png');
 await qr.toFile(img,url,{width:700,margin:4,errorCorrectionLevel:'M'});
 const png=PNG.sync.read(fs.readFileSync(img));
 if(decode(new Uint8ClampedArray(png.data),png.width,png.height)?.data!==url)throw Error('QR mismatch');
 const hash=createHash('sha256').update(fs.readFileSync(target)).digest('hex');
 console.log(name,'QR verified, SHA256',hash);
 fs.writeFileSync(target+'.sha256',hash+'  '+name+'.apk\n');
 if(!local){
  const landing = fs.readFileSync('backend/src/phone-install.html','utf8')
    .replace(/<p>Use SFL Shift Local.*?<\/p>/,'<p>Use SFL Shift on Android to pair with your laptop. Open the website below to sign in on any device.</p>')
    .replaceAll('SFL Shift Local','SFL Shift').replaceAll('SFL-Shift-Local.apk','SFL-Shift.apk')
    .replace('{{version}}',version).replace('{{hash}}',hash);
  fs.writeFileSync('frontend/get-shift.html',landing);
  fs.copyFileSync(target,'frontend/SFL-Shift.apk');
  fs.copyFileSync(img,'frontend/SFL-Shift-QR.png');
  fs.copyFileSync(img,'frontend/SFL-Portal-QR.png');
  fs.copyFileSync(img,'output/SFL-Portal-QR.png');
 }else{
  for(const suffix of ['.apk','-QR.png']) fs.copyFileSync(path.join(out,name+suffix),path.join(keys,name+suffix));
  fs.writeFileSync(path.join(keys,'local.json'),JSON.stringify({ip,hash,version}));
 }
}
