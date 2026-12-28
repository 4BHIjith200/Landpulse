// Change the revision whenever the app files change.
const prefix='landpulse:'+self.registration.scope+':';
const name=prefix+'3';
const files=['./index.html','./app.js','./precision.js','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
const url=path=>new URL(path,self.registration.scope).href;
self.addEventListener('install',event=>event.waitUntil(
  caches.open(name).then(cache=>cache.addAll(files.map(path=>new Request(url(path),{cache:'reload'}))))
));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys()) if(key.startsWith(prefix)&&key!==name) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.method!=='GET') return;
  const key=req.url===url('./') ? url('./index.html') : req.url;
  if(!files.some(path=>url(path)===key)) return;
  event.respondWith(caches.open(name).then(async cache=>(await cache.match(key))||fetch(req)));
});
