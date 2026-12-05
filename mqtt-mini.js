// Minimal MQTT 3.1.1 over WebSocket: QoS 0 publish/subscribe only.
(function(){
  function enc(str){return new TextEncoder().encode(str);}
  function u16(n){return [n>>8&255,n&255];}
  function lenBytes(n){const out=[];do{let b=n%128;n=Math.floor(n/128);if(n>0)b|=128;out.push(b);}while(n>0);return out;}
  function str(s){const b=enc(s);return [...u16(b.length),...b];}
  function packet(type,flags,body){const head=[(type<<4)|flags,...lenBytes(body.length)];const out=new Uint8Array(head.length+body.length);out.set(head,0);out.set(body,head.length);return out;}
  class MiniMqtt{
    constructor(url,clientId){this.url=url;this.clientId=clientId;this.handlers={};this.onmessage=null;this.onclose=null;this.pid=1;this.buf=new Uint8Array(0);}
    connect(timeoutMs=6000){return new Promise((resolve,reject)=>{
      const ws=new WebSocket(this.url,'mqtt');ws.binaryType='arraybuffer';this.ws=ws;
      const timer=setTimeout(()=>{reject(new Error('mqtt timeout'));try{ws.close()}catch(e){}},timeoutMs);
      ws.onopen=()=>{const body=[...str('MQTT'),4,2,...u16(30),...str(this.clientId)];ws.send(packet(1,0,new Uint8Array(body)));};
      ws.onmessage=e=>{const d=new Uint8Array(e.data);const m=new Uint8Array(this.buf.length+d.length);m.set(this.buf);m.set(d,this.buf.length);this.buf=m;this._drain(resolve,timer);};
      ws.onerror=()=>{clearTimeout(timer);reject(new Error('mqtt error'));};
      ws.onclose=()=>{clearTimeout(this.ping);if(this.onclose)this.onclose();};
    });}
    _drain(resolve,timer){
      for(;;){const b=this.buf;if(b.length<2)return;let mult=1,len=0,i=1,byte;do{if(i>=b.length)return;byte=b[i++];len+=(byte&127)*mult;mult*=128;}while(byte&128);
        if(b.length<i+len)return;const type=b[0]>>4;const body=b.subarray(i,i+len);this.buf=b.slice(i+len);
        if(type===2){clearTimeout(timer);if(body[1]!==0){throw new Error('mqtt refused '+body[1]);}this.ping=setInterval(()=>{try{this.ws.send(new Uint8Array([0xC0,0]))}catch(e){}},20000);resolve();}
        else if(type===3){const tl=(body[0]<<8)|body[1];const topic=new TextDecoder().decode(body.subarray(2,2+tl));const qos=(b[0]>>1)&3;const off=2+tl+(qos?2:0);const payload=body.slice(off);if(this.onmessage)this.onmessage(topic,payload);}
      }
    }
    subscribe(topic){const body=[...u16(this.pid++),...str(topic),0];this.ws.send(packet(8,2,new Uint8Array(body)));}
    publish(topic,payload){if(typeof payload==='string')payload=enc(payload);const t=str(topic);const body=new Uint8Array(t.length+payload.length);body.set(t,0);body.set(payload,t.length);this.ws.send(packet(3,0,body));}
    close(){try{this.ws.send(new Uint8Array([0xE0,0]));this.ws.close();}catch(e){}}
  }
  window.MiniMqtt=MiniMqtt;
})();
