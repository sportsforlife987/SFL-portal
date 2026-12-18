import {createServer as httpsServer} from 'node:https';

import {readFileSync} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {createHash} from 'node:crypto';
import {api} from './routes/api.js';

// The laptop portal stays on loopback. Only the phone protocol and one APK
// download are reachable on the selected private interface.
export function serveLocalPhone(store, mail) {
  const privateFile = name => readFileSync(new URL('../data/android-private/'+name,import.meta.url));
  const artifact = privateFile;
  let config;
  try { config = JSON.parse(privateFile('local.json')); }
  catch (err) { if (err.code === 'ENOENT') return; throw err; }
  const {ip,hash} = config;
  if (!/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
      !Object.values(networkInterfaces()).flat().some(n=>n.address===ip)) {
    console.warn('Local phone pairing disabled. Rebuild for the current Wi-Fi address.');
    return;
  }
  const apk = artifact('SFL-Shift-Local.apk');
  if (createHash('sha256').update(apk).digest('hex') !== hash) throw Error('Local APK checksum mismatch');
  const download = '/' + privateFile('download.path').toString().trim() + '/SFL-Shift-Local.apk';
  const tls = {pfx:privateFile(ip+'.p12'),passphrase:privateFile('tls.password').toString().trim(),
    minVersion:'TLSv1.2'};
  const phone = httpsServer(tls,async (req,res)=>{
    if(req.method!=='POST' || req.url!=='/api/phone-distance' || req.headers.origin ||
       req.headers.host!==ip+':3443') return res.writeHead(404).end();
    res.setHeader('Cache-Control','no-store');
    try { await api(req,res,new URL(req.url,'https://'+ip+':3443'),store,mail); }
    catch(err) { res.writeHead(err.status || 500,{'Content-Type':'application/json'}).end(JSON.stringify({
      error:err.status ? err.message : 'Phone request failed'
    })); }
  });
  const page = readFileSync(new URL('./phone-install.html',import.meta.url),'utf8')
    .replace('{{version}}',config.version).replace('{{hash}}',hash);
  const installer = httpsServer(tls,(req,res)=>{
    if (req.method==='GET' && req.headers.host===ip+':3080' && req.url===download.slice(0,download.lastIndexOf('/')+1)) {
      return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
        'Referrer-Policy':'no-referrer'}).end(page);
    }
    if(req.method!=='GET' || req.url!==download || req.headers.host!==ip+':3080') return res.writeHead(404).end();
    res.writeHead(200,{'Content-Type':'application/vnd.android.package-archive',
      'Content-Disposition':'attachment; filename="SFL-Shift-Local.apk"','Cache-Control':'no-store',
      'Content-Length':apk.length}).end(apk);
  });
  for (const [listener,port] of [[phone,3443],[installer,3080]]) {
    listener.on('error',err=>console.error('Local phone port',port,err.code));
    listener.listen(port,ip,()=>console.log('Local phone service ready',ip,port));
  }
  return {phone,installer};
}
