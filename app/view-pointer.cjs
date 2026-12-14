// Local display feedback only. Does not click, navigate, read fields, or return
// any data through the AI tool channel.
async function readPointer(page,x,y){
  try{return await page.evaluate(({x,y})=>{
    let element=document.elementFromPoint(x,y);
    while(element?.shadowRoot?.elementFromPoint){const inner=element.shadowRoot.elementFromPoint(x,y);if(!inner||inner===element)break;element=inner;}
    const cursor=element?getComputedStyle(element).cursor:'default';
    const supported=/^(auto|default|pointer|text|vertical-text|wait|progress|help|not-allowed|no-drop|crosshair|move|grab|grabbing|[nesw]{1,2}-resize|[ns]s?-resize|ew-resize|ns-resize|nesw-resize|nwse-resize|col-resize|row-resize|zoom-in|zoom-out)$/;
    let href=element?.closest?.('a[href]')?.href||'';
    try{const url=new URL(href);if(!['http:','https:','mailto:','tel:'].includes(url.protocol))href='';else{url.username='';url.password='';href=url.href.slice(0,2000);}}catch{href='';}
    return {cursor:supported.test(cursor)?cursor:'default',href};
  },{x,y});}catch{return {cursor:'default',href:''};}
}
module.exports={readPointer};
