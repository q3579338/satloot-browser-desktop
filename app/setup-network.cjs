'use strict';
const http=require('node:http');
// Extension preparation may restore session URLs. Deny those transient
// requests locally before Chrome starts; never inherit an unconfigured route.
async function startSetupNetworkBlock(){
 const sockets=new Set();
 const server=http.createServer((_req,res)=>{res.writeHead(503,{'Connection':'close','Cache-Control':'no-store'});res.end('SATLOOT local extension preparation');});
 server.on('connection',socket=>{
  sockets.add(socket);socket.on('close',()=>sockets.delete(socket));
  // Chrome can reset a deliberately rejected CONNECT socket during restart.
  // This is a connection failure, not an uncaught application exception.
  socket.on('error',()=>socket.destroy());
 });
 server.on('connect',(_req,socket)=>socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
 server.on('clientError',(_error,socket)=>socket.destroy());
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
 let closed=false;
 return {proxy:{server:'http://127.0.0.1:'+server.address().port,bypass:'<-loopback>'},close:async()=>{
  if(closed)return;closed=true;for(const socket of sockets)socket.destroy();await new Promise(resolve=>server.close(resolve));
 }};
}
module.exports={startSetupNetworkBlock};
