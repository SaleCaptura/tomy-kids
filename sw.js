const C='tomy-v11',FILES=['./','index.html','tomy.jpg','manifest.json','icon-192.png','icon-512.png','icon-maskable-512.png','apple-touch-icon.png','reglas/reglas.js'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(FILES)).catch(()=>{}));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener('fetch',e=>{const q=e.request,u=new URL(q.url);if(q.method!=='GET'||u.origin!==location.origin||q.headers.has('range'))return;
 e.respondWith(fetch(q).then(r=>{if(r.status===200&&r.type==='basic'){const cp=r.clone();caches.open(C).then(c=>c.put(q,cp))}return r})
  .catch(()=>caches.match(q,{ignoreSearch:true}).then(r=>r||(q.mode==='navigate'?caches.match('index.html'):Response.error()))))});
